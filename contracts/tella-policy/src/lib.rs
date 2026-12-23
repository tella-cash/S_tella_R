#![no_std]

//! Tella On-Chain Spend Policy, CAP-71 Delegated Auth & Panic-Freeze Contract (Stellar Protocol 30).
//!
//! Brings Tella's core consumer-safety guarantees on-chain over Stellar Asset
//! Contract (SAC) USDC:
//! - Per-transfer ceiling (`max_single`)
//! - Rolling 24-hour cumulative spend cap (`daily_limit`)
//! - Timelocked large-send escrow (`hold_threshold` + `hold_duration_secs`)
//! - Asymmetric panic freeze: any of up to 3 registered guardians (or the
//!   `owner`) can freeze outbound transfers, delegated agents, and pending hold
//!   releases, while ONLY `owner` can unfreeze or cancel holds.
//! - Guardian recovery: 2 guardians can propose moving an owner's contract state
//!   to a new address, executable after 48h and cancellable by `owner` until
//!   then. It does not, and cannot, change the Stellar account's signing keys.
//! - Bounded delegated-signer policies (`authorize_delegate` / `revoke_delegate` /
//!   `delegated_send`) for AI agents, recurring bots, or secondary devices with
//!   hard per-tx caps, rolling 24h caps, recipient allowlists, and expiry.
//! - Per-owner beneficiary allowlist (max 25) with an optional strict mode that
//!   timelocks sends to anyone else.
//! - Admin emergency circuit breaker (`pause` / `unpause`) with safe-exit
//!   `cancel_hold` refunds preserved during pause, plus SEP-49 gated WASM
//!   `upgrade`.
//! - Per-owner index of active holds (`get_owner_holds`) and atomic batch
//!   refunds (`batch_cancel_expired_holds`), also preserved while frozen or paused.
//!
//! 2026 Stellar Protocol 30 compliance notes:
//! - `soroban-sdk` 30.0.0 targeting `wasm32v1-none` (<= 128 KB).
//! - SEP-46 / SEP-55 embedded `contractmeta!` (`source_repo`, `home_domain`).
//! - Atomic `__constructor` (CAP-0058) — no front-runnable `initialize()`.
//! - Structured `#[contractevent]` structs (CAP-0067).
//! - 3-tier storage hygiene: `instance()` holds only global config (`Admin`,
//!   `Token`, `NextHoldId`, `Paused`); per-user, per-delegate, and per-hold state
//!   live in fine-grained `persistent()` keys so parallel transactions do not contend.
//! - Outer-layer `require_auth()` precedes every nested `token.transfer` /
//!   `token.transfer_from` call to prevent middleware auth-tree replay.
//! - Timelocks and delegate expirations rely on `env.ledger().timestamp()`,
//!   never on storage TTL expiry.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype, token,
    Address, BytesN, Env, Vec,
};

contractmeta!(key = "source_repo", val = "github:tella-cash/S_tella_R");
contractmeta!(key = "home_domain", val = "s-tella-r.vercel.app");
contractmeta!(key = "protocol", val = "30");

const LEDGERS_PER_DAY: u32 = 17_280;
const INSTANCE_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const INSTANCE_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const PERSISTENT_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;

const DAILY_WINDOW_SECS: u64 = 86_400;
const MAX_HOLD_DURATION_SECS: u64 = 7 * 86_400;
const MAX_ALLOWED_RECIPIENTS: u32 = 10;
const MAX_BATCH_RECIPIENTS: u32 = 10;
const MAX_BATCH_CANCEL_HOLDS: u32 = 10;
/// Bounds the `OwnerHolds` entry so it can never outgrow ledger entry limits.
const MAX_ACTIVE_HOLDS_PER_OWNER: u32 = 100;
const MAX_BENEFICIARIES: u32 = 25;
/// Floor for the strict-allowlist delay, whatever `hold_duration_secs` says.
const MIN_STRICT_DELAY_SECS: u64 = 86_400;
const MAX_GUARDIANS: u32 = 3;
const RECOVERY_THRESHOLD: u32 = 2;
const RECOVERY_DELAY_SECS: u64 = 2 * 86_400;
/// An armed recovery that is not executed within this long after its timelock
/// lapses, so a target that can never sign does not block a new proposal.
const RECOVERY_EXPIRY_SECS: u64 = 7 * 86_400;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Contract admin (instance storage).
    Admin,
    /// Pending admin during two-step admin transfer (instance storage).
    PendingAdmin,
    /// Allowed SEP-41 / SAC token contract address, e.g. Circle USDC SAC (instance storage).
    Token,
    /// Monotonic hold identifier counter (instance storage).
    NextHoldId,
    /// Emergency circuit-breaker pause flag (instance storage).
    Paused,
    /// Per-owner spend policy (persistent storage).
    Policy(Address),
    /// Per-owner rolling 24h spend window (persistent storage).
    DailySpend(Address),
    /// Per-owner freeze status (persistent storage).
    Frozen(Address),
    /// Escrowed delayed transfer by hold id (persistent storage).
    Hold(u64),
    /// Per-(owner, delegate) bounded spending policy (persistent storage).
    Delegate(Address, Address),
    /// Per-(owner, delegate) rolling 24h spend window (persistent storage).
    DelegateDailySpend(Address, Address),
    /// Per-owner ids of holds still in `Holding` status (persistent storage).
    OwnerHolds(Address),
    /// Per-owner beneficiary allowlist, capped at 25 (persistent storage).
    Beneficiaries(Address),
    /// Present while strict allowlist mode is on. Holds the timestamp at which
    /// a requested disable takes effect, or 0 if none (persistent storage).
    StrictAllowlist(Address),
    /// Per-owner guardian set, max 3. Absent for owners who only ever used the
    /// single `SpendPolicy::guardian` field (persistent storage).
    Guardians(Address),
    /// Per-owner recovery votes and timelock (persistent storage).
    Recovery(Address),
    /// Set once an owner has been recovered to a new address (persistent storage).
    RecoveredTo(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatePolicy {
    /// Maximum single delegated transfer in token stroops (0 = inherits owner cap).
    pub max_single: i128,
    /// Rolling 24h cumulative delegated cap in token stroops (0 = inherits owner cap).
    pub daily_limit: i128,
    /// Unix timestamp after which delegation expires (0 = no expiry).
    pub expires_at: u64,
    /// Optional recipient allowlist (empty = any recipient; max 10 entries).
    pub allowed_recipients: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendPolicy {
    /// Maximum single transfer in token stroops (0 = unlimited).
    pub max_single: i128,
    /// Rolling 24-hour cumulative cap in token stroops (0 = unlimited).
    pub daily_limit: i128,
    /// Transfers >= this amount are escrowed for `hold_duration_secs` (0 = disabled).
    pub hold_threshold: i128,
    /// Delay window in seconds before a held transfer can be released.
    pub hold_duration_secs: u64,
    /// Optional panic-freeze guardian (can freeze, can never spend or unfreeze).
    pub guardian: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DailySpendWindow {
    pub window_start: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum HoldStatus {
    Holding,
    Released,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HeldTransfer {
    pub id: u64,
    pub owner: Address,
    pub to: Address,
    pub amount: i128,
    pub created_at: u64,
    pub release_at: u64,
    pub status: HoldStatus,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum SendResult {
    Executed,
    Held(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchTransferItem {
    pub to: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Beneficiary {
    pub address: Address,
    /// Ledger timestamp from which this entry counts as trusted.
    pub active_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryVote {
    pub guardian: Address,
    pub new_owner: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryProposal {
    /// At most one current vote per guardian.
    pub votes: Vec<RecoveryVote>,
    /// Set once `RECOVERY_THRESHOLD` guardians agree.
    pub new_owner: Option<Address>,
    /// Earliest execution time; 0 until the threshold is reached.
    pub execute_after: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    InvalidAmount = 2,
    InvalidPolicy = 3,
    AccountFrozen = 4,
    ExceedsSingleLimit = 5,
    ExceedsDailyLimit = 6,
    Unauthorized = 7,
    HoldNotFound = 8,
    HoldNotActive = 9,
    HoldStillLocked = 10,
    Overflow = 11,
    ContractPaused = 12,
    DelegateNotAuthorized = 13,
    DelegateExpired = 14,
    RecipientNotAllowed = 15,
    TooManyAllowedRecipients = 16,
    InvalidBatch = 17,
    TooManyBeneficiaries = 18,
    InvalidGuardians = 19,
    NoRecoveryPending = 20,
    RecoveryPending = 21,
    RecoveryStillLocked = 22,
    AlreadyRecovered = 23,
    InvalidRecoveryTarget = 24,
    TooManyActiveHolds = 25,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    #[topic]
    pub owner: Address,
    pub max_single: i128,
    pub daily_limit: i128,
    pub hold_threshold: i128,
    pub hold_duration_secs: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianUpdated {
    #[topic]
    pub owner: Address,
    pub guardian: Option<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountFrozenEvent {
    #[topic]
    pub owner: Address,
    pub caller: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountUnfrozenEvent {
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SendExecuted {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SendHeld {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub hold_id: u64,
    pub amount: i128,
    pub release_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HoldReleased {
    #[topic]
    pub owner: Address,
    #[topic]
    pub to: Address,
    pub hold_id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HoldCancelled {
    #[topic]
    pub owner: Address,
    pub hold_id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractPausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUnpausedEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUpgradedEvent {
    #[topic]
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    #[topic]
    pub current_admin: Address,
    #[topic]
    pub pending_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub old_admin: Address,
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegateAuthorized {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
    pub max_single: i128,
    pub daily_limit: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegateRevoked {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatedSendExecuted {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

/// A delegate-initiated transfer at or above the owner's `hold_threshold` was
/// escrowed instead of sent. The owner can cancel it with `cancel_hold`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatedSendHeld {
    #[topic]
    pub owner: Address,
    #[topic]
    pub delegate: Address,
    #[topic]
    pub to: Address,
    pub hold_id: u64,
    pub amount: i128,
    pub release_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeneficiaryAdded {
    #[topic]
    pub owner: Address,
    #[topic]
    pub beneficiary: Address,
    pub active_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeneficiaryRemoved {
    #[topic]
    pub owner: Address,
    #[topic]
    pub beneficiary: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StrictAllowlistUpdated {
    #[topic]
    pub owner: Address,
    pub enabled: bool,
    /// When the change takes effect.
    pub effective_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianSetUpdated {
    #[topic]
    pub owner: Address,
    pub guardians: Vec<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryProposed {
    #[topic]
    pub owner: Address,
    #[topic]
    pub guardian: Address,
    pub new_owner: Address,
    /// 0 while still short of the threshold.
    pub execute_after: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryCancelled {
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerRecovered {
    #[topic]
    pub owner: Address,
    #[topic]
    pub new_owner: Address,
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
    val: &V,
) {
    env.storage().persistent().set(key, val);
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_LIFETIME_THRESHOLD, PERSISTENT_BUMP_AMOUNT);
}

fn read_owner_holds(env: &Env, owner: &Address) -> Vec<u64> {
    env.storage()
        .persistent()
        .get(&DataKey::OwnerHolds(owner.clone()))
        .unwrap_or_else(|| Vec::new(env))
}

fn write_owner_holds(env: &Env, owner: &Address, holds: &Vec<u64>) {
    let key = DataKey::OwnerHolds(owner.clone());
    if holds.is_empty() {
        env.storage().persistent().remove(&key);
    } else {
        set_persistent(env, &key, holds);
    }
}

/// Drops `hold_id` if indexed. Holds created before the index existed are not,
/// and must stay cancellable and releasable.
fn remove_from_index(holds: &mut Vec<u64>, hold_id: u64) {
    if let Some(i) = holds.first_index_of(hold_id) {
        holds.remove(i);
    }
}

fn default_policy() -> SpendPolicy {
    SpendPolicy {
        max_single: 0,
        daily_limit: 0,
        hold_threshold: 0,
        hold_duration_secs: DAILY_WINDOW_SECS,
        guardian: None,
    }
}

fn read_admin(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(Error::NotInitialized)
}

fn read_token(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .ok_or(Error::NotInitialized)
}

fn require_not_paused(env: &Env) -> Result<(), Error> {
    let paused: bool = env
        .storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false);
    if paused {
        return Err(Error::ContractPaused);
    }
    Ok(())
}

fn read_beneficiaries(env: &Env, owner: &Address) -> Vec<Beneficiary> {
    env.storage()
        .persistent()
        .get(&DataKey::Beneficiaries(owner.clone()))
        .unwrap_or_else(|| Vec::new(env))
}

fn is_strict(env: &Env, owner: &Address) -> bool {
    let disable_at: Option<u64> = env
        .storage()
        .persistent()
        .get(&DataKey::StrictAllowlist(owner.clone()));
    match disable_at {
        Some(at) => at == 0 || env.ledger().timestamp() < at,
        None => false,
    }
}

/// How long strict mode delays anything that would widen where funds can go.
fn strict_delay(policy: &SpendPolicy) -> u64 {
    policy.hold_duration_secs.max(MIN_STRICT_DELAY_SECS)
}

fn is_trusted(env: &Env, owner: &Address, to: &Address) -> bool {
    let now = env.ledger().timestamp();
    read_beneficiaries(env, owner)
        .iter()
        .any(|b| b.address == *to && b.active_at <= now)
}

/// Whether strict mode applies to a send from `owner` to `to`.
fn is_blocked_by_allowlist(env: &Env, owner: &Address, to: &Address) -> bool {
    is_strict(env, owner) && !is_trusted(env, owner, to)
}

fn read_guardians(env: &Env, owner: &Address) -> Vec<Address> {
    if let Some(set) = env
        .storage()
        .persistent()
        .get(&DataKey::Guardians(owner.clone()))
    {
        return set;
    }
    let legacy: Option<SpendPolicy> = env
        .storage()
        .persistent()
        .get(&DataKey::Policy(owner.clone()));
    let mut set = Vec::new(env);
    if let Some(guardian) = legacy.and_then(|p| p.guardian) {
        set.push_back(guardian);
    }
    set
}

fn has_key(env: &Env, key: DataKey) -> bool {
    env.storage().persistent().has(&key)
}

/// Replaces the guardian set and discards any recovery in progress, so a
/// removed guardian's vote can never count.
fn write_guardians(env: &Env, owner: &Address, guardians: &Vec<Address>) {
    set_persistent(env, &DataKey::Guardians(owner.clone()), guardians);
    env.storage()
        .persistent()
        .remove(&DataKey::Recovery(owner.clone()));
    GuardianSetUpdated {
        owner: owner.clone(),
        guardians: guardians.clone(),
    }
    .publish(env);
}

/// A recovery target must be an address this contract knows nothing about, so
/// recovery never overwrites somebody else's state.
fn require_fresh_target(env: &Env, new_owner: &Address) -> Result<(), Error> {
    if *new_owner == env.current_contract_address()
        || has_key(env, DataKey::Policy(new_owner.clone()))
        || has_key(env, DataKey::Guardians(new_owner.clone()))
        || has_key(env, DataKey::Beneficiaries(new_owner.clone()))
        || has_key(env, DataKey::StrictAllowlist(new_owner.clone()))
        || has_key(env, DataKey::Frozen(new_owner.clone()))
        || has_key(env, DataKey::RecoveredTo(new_owner.clone()))
    {
        return Err(Error::InvalidRecoveryTarget);
    }
    Ok(())
}

/// Moves one persistent entry to the recovered owner's key, if it exists.
fn copy_entry(env: &Env, from: DataKey, to: DataKey) {
    let value: Option<soroban_sdk::Val> = env.storage().persistent().get(&from);
    if let Some(value) = value {
        set_persistent(env, &to, &value);
    }
}

/// Whether `caller` is the current successor of `owner` through recovery.
fn is_successor(env: &Env, owner: &Address, caller: &Address) -> bool {
    let mut current = owner.clone();
    // Targets are always fresh addresses, so the chain cannot loop.
    while let Some(next) = env
        .storage()
        .persistent()
        .get::<_, Address>(&DataKey::RecoveredTo(current))
    {
        if next == *caller {
            return true;
        }
        current = next;
    }
    false
}

#[contract]
pub struct TellaPolicyContract;

#[contractimpl]
impl TellaPolicyContract {
    /// Atomic constructor (CAP-0058). Pins the admin and USDC SAC token address once at deploy.
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::NextHoldId, &1u64);
        env.storage().instance().set(&DataKey::Paused, &false);
        bump_instance(&env);
    }

    /// Emergency circuit breaker — halts `send_or_hold` and `release_hold`.
    /// Storage-loaded admin auth required; `cancel_hold` remains enabled for safe exit.
    pub fn pause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Paused, &true);
        bump_instance(&env);

        ContractPausedEvent { admin }.publish(&env);
        Ok(())
    }

    /// Resumes normal contract operation. Strictly admin-authorized.
    pub fn unpause(env: Env) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Paused, &false);
        bump_instance(&env);

        ContractUnpausedEvent { admin }.publish(&env);
        Ok(())
    }

    /// Gated contract WASM upgrade (SEP-49 pattern). Strictly admin-authorized.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        let admin = read_admin(&env)?;
        admin.require_auth();

        bump_instance(&env);
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(
                new_wasm_hash.clone(),
            ));

        ContractUpgradedEvent {
            admin,
            new_wasm_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 1 of two-step admin transfer: current admin proposes `new_admin`.
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        let current_admin = read_admin(&env)?;
        current_admin.require_auth();

        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        bump_instance(&env);

        AdminProposed {
            current_admin,
            pending_admin: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 2 of two-step admin transfer: pending admin accepts and becomes `Admin`.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let old_admin = read_admin(&env)?;
        let pending_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(Error::Unauthorized)?;
        pending_admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &pending_admin);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        bump_instance(&env);

        AdminTransferred {
            old_admin,
            new_admin: pending_admin,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    /// Configures per-owner spend caps, large-send hold threshold, and optional freeze guardian.
    pub fn set_policy(
        env: Env,
        owner: Address,
        max_single: i128,
        daily_limit: i128,
        hold_threshold: i128,
        hold_duration_secs: u64,
        guardian: Option<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        if max_single < 0
            || daily_limit < 0
            || hold_threshold < 0
            || hold_duration_secs > MAX_HOLD_DURATION_SECS
        {
            return Err(Error::InvalidPolicy);
        }
        if hold_threshold > 0 && hold_duration_secs == 0 {
            return Err(Error::InvalidPolicy);
        }

        // With a multi-guardian set, naming a guardian here replaces the set and
        // `None` leaves it alone: updating caps must not silently drop guardians.
        let guardian = if has_key(&env, DataKey::Guardians(owner.clone())) {
            match guardian {
                Some(g) => {
                    write_guardians(&env, &owner, &soroban_sdk::vec![&env, g.clone()]);
                    Some(g)
                }
                None => read_guardians(&env, &owner).first(),
            }
        } else {
            guardian
        };

        let policy = SpendPolicy {
            max_single,
            daily_limit,
            hold_threshold,
            hold_duration_secs,
            guardian,
        };

        set_persistent(&env, &DataKey::Policy(owner.clone()), &policy);
        bump_instance(&env);

        PolicyUpdated {
            owner,
            max_single,
            daily_limit,
            hold_threshold,
            hold_duration_secs,
        }
        .publish(&env);

        Ok(())
    }

    /// Rotates or clears `owner`'s panic-freeze guardian without rewriting existing spend caps.
    /// If a multi-guardian set exists, this replaces the whole set.
    pub fn set_guardian(
        env: Env,
        owner: Address,
        guardian: Option<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        let mut policy: SpendPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Policy(owner.clone()))
            .unwrap_or_else(default_policy);
        policy.guardian = guardian.clone();

        if has_key(&env, DataKey::Guardians(owner.clone())) {
            let mut set = Vec::new(&env);
            if let Some(g) = guardian.clone() {
                set.push_back(g);
            }
            write_guardians(&env, &owner, &set);
        }

        set_persistent(&env, &DataKey::Policy(owner.clone()), &policy);
        bump_instance(&env);

        GuardianUpdated { owner, guardian }.publish(&env);
        Ok(())
    }

    /// Sets `owner`'s guardian set (max 3, distinct, not the owner). Any one of
    /// them can freeze; two can propose recovery. An empty set removes them all.
    pub fn set_guardians(env: Env, owner: Address, guardians: Vec<Address>) -> Result<(), Error> {
        owner.require_auth();

        if guardians.len() > MAX_GUARDIANS {
            return Err(Error::InvalidGuardians);
        }
        for (i, guardian) in guardians.iter().enumerate() {
            if guardian == owner || guardians.first_index_of(&guardian) != Some(i as u32) {
                return Err(Error::InvalidGuardians);
            }
        }
        if has_key(&env, DataKey::RecoveredTo(owner.clone())) {
            return Err(Error::AlreadyRecovered);
        }

        // `SpendPolicy::guardian` mirrors the first entry for older readers.
        let mut policy = Self::get_policy(env.clone(), owner.clone());
        policy.guardian = guardians.first();
        set_persistent(&env, &DataKey::Policy(owner.clone()), &policy);
        write_guardians(&env, &owner, &guardians);
        bump_instance(&env);
        Ok(())
    }

    pub fn get_guardians(env: Env, owner: Address) -> Vec<Address> {
        read_guardians(&env, &owner)
    }

    /// Records `guardian`'s vote to recover `owner` to `new_owner`. When two
    /// guardians name the same address, the 48h timelock starts. Each guardian
    /// has one vote, so a single guardian cannot override or block the others.
    pub fn propose_recovery(
        env: Env,
        owner: Address,
        guardian: Address,
        new_owner: Address,
    ) -> Result<(), Error> {
        guardian.require_auth();
        require_not_paused(&env)?;

        if has_key(&env, DataKey::RecoveredTo(owner.clone())) {
            return Err(Error::AlreadyRecovered);
        }
        let guardians = read_guardians(&env, &owner);
        if !guardians.contains(&guardian) {
            return Err(Error::Unauthorized);
        }
        if guardians.len() < RECOVERY_THRESHOLD {
            return Err(Error::InvalidGuardians);
        }
        if new_owner == owner || guardians.contains(&new_owner) {
            return Err(Error::InvalidRecoveryTarget);
        }
        require_fresh_target(&env, &new_owner)?;

        let now = env.ledger().timestamp();
        let empty = RecoveryProposal {
            votes: Vec::new(&env),
            new_owner: None,
            execute_after: 0,
        };
        let mut proposal = Self::get_recovery(env.clone(), owner.clone()).unwrap_or(empty.clone());
        if proposal.new_owner.is_some() {
            if now <= proposal.execute_after.saturating_add(RECOVERY_EXPIRY_SECS) {
                return Err(Error::RecoveryPending);
            }
            proposal = empty;
        }

        if let Some(i) = proposal.votes.iter().position(|v| v.guardian == guardian) {
            proposal.votes.remove(i as u32);
        }
        proposal.votes.push_back(RecoveryVote {
            guardian: guardian.clone(),
            new_owner: new_owner.clone(),
        });
        let agreeing = proposal
            .votes
            .iter()
            .filter(|v| v.new_owner == new_owner)
            .count();
        if agreeing >= RECOVERY_THRESHOLD as usize {
            proposal.new_owner = Some(new_owner.clone());
            proposal.execute_after = now
                .checked_add(RECOVERY_DELAY_SECS)
                .ok_or(Error::Overflow)?;
        }

        set_persistent(&env, &DataKey::Recovery(owner.clone()), &proposal);
        bump_instance(&env);

        RecoveryProposed {
            owner,
            guardian,
            new_owner,
            execute_after: proposal.execute_after,
        }
        .publish(&env);
        Ok(())
    }

    /// Discards the recovery votes and timelock. Owner only, and available while
    /// frozen or paused.
    pub fn cancel_recovery(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();

        let key = DataKey::Recovery(owner.clone());
        if !env.storage().persistent().has(&key) {
            return Err(Error::NoRecoveryPending);
        }
        env.storage().persistent().remove(&key);
        bump_instance(&env);

        RecoveryCancelled { owner }.publish(&env);
        Ok(())
    }

    /// Completes a matured recovery. The new address must sign, proving it
    /// exists. It inherits the policy, guardians, allowlist, daily spend and
    /// control of escrowed holds; the old address is frozen for good.
    /// Delegations are not carried over.
    pub fn execute_recovery(env: Env, owner: Address) -> Result<(), Error> {
        require_not_paused(&env)?;

        let proposal =
            Self::get_recovery(env.clone(), owner.clone()).ok_or(Error::NoRecoveryPending)?;
        let new_owner = proposal.new_owner.ok_or(Error::NoRecoveryPending)?;
        new_owner.require_auth();

        let now = env.ledger().timestamp();
        if now < proposal.execute_after {
            return Err(Error::RecoveryStillLocked);
        }
        if now > proposal.execute_after.saturating_add(RECOVERY_EXPIRY_SECS) {
            return Err(Error::NoRecoveryPending);
        }
        require_fresh_target(&env, &new_owner)?;

        let (old, new) = (owner.clone(), new_owner.clone());
        copy_entry(&env, DataKey::Policy(old.clone()), DataKey::Policy(new.clone()));
        copy_entry(&env, DataKey::Guardians(old.clone()), DataKey::Guardians(new.clone()));
        copy_entry(
            &env,
            DataKey::Beneficiaries(old.clone()),
            DataKey::Beneficiaries(new.clone()),
        );
        copy_entry(
            &env,
            DataKey::StrictAllowlist(old.clone()),
            DataKey::StrictAllowlist(new.clone()),
        );
        copy_entry(&env, DataKey::DailySpend(old.clone()), DataKey::DailySpend(new.clone()));

        set_persistent(&env, &DataKey::Frozen(old.clone()), &true);
        set_persistent(&env, &DataKey::RecoveredTo(old.clone()), &new);
        env.storage().persistent().remove(&DataKey::Recovery(old));
        bump_instance(&env);

        OwnerRecovered { owner, new_owner }.publish(&env);
        Ok(())
    }

    pub fn get_recovery(env: Env, owner: Address) -> Option<RecoveryProposal> {
        env.storage().persistent().get(&DataKey::Recovery(owner))
    }

    pub fn get_recovered_to(env: Env, owner: Address) -> Option<Address> {
        env.storage().persistent().get(&DataKey::RecoveredTo(owner))
    }

    /// Freezes outbound transfers and pending hold releases for `owner`.
    /// Callable by `owner` OR any of `owner`'s panic-freeze guardians.
    pub fn freeze(env: Env, owner: Address, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        if caller != owner && !read_guardians(&env, &owner).contains(&caller) {
            return Err(Error::Unauthorized);
        }

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &true);
        bump_instance(&env);

        AccountFrozenEvent { owner, caller }.publish(&env);
        Ok(())
    }

    /// Lifts a freeze on `owner`. Strictly owner-only — a guardian can never unfreeze.
    pub fn unfreeze(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();
        if has_key(&env, DataKey::RecoveredTo(owner.clone())) {
            return Err(Error::AlreadyRecovered);
        }

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &false);
        bump_instance(&env);

        AccountUnfrozenEvent { owner }.publish(&env);
        Ok(())
    }

    /// Adds `beneficiary` to `owner`'s allowlist. While strict mode is on the
    /// entry only counts after the timelock, so a stolen signing session cannot
    /// trust its own address and drain to it at once. Re-adding is a no-op.
    pub fn add_beneficiary(env: Env, owner: Address, beneficiary: Address) -> Result<(), Error> {
        owner.require_auth();

        let mut list = read_beneficiaries(&env, &owner);
        if list.iter().any(|b| b.address == beneficiary) {
            return Ok(());
        }
        if list.len() >= MAX_BENEFICIARIES {
            return Err(Error::TooManyBeneficiaries);
        }

        let now = env.ledger().timestamp();
        let active_at = if is_strict(&env, &owner) {
            let delay = strict_delay(&Self::get_policy(env.clone(), owner.clone()));
            now.checked_add(delay).ok_or(Error::Overflow)?
        } else {
            now
        };
        list.push_back(Beneficiary {
            address: beneficiary.clone(),
            active_at,
        });
        set_persistent(&env, &DataKey::Beneficiaries(owner.clone()), &list);
        bump_instance(&env);

        BeneficiaryAdded {
            owner,
            beneficiary,
            active_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Removes `beneficiary` immediately, including one still waiting out its
    /// timelock. Removing an unknown address is a no-op.
    pub fn remove_beneficiary(
        env: Env,
        owner: Address,
        beneficiary: Address,
    ) -> Result<(), Error> {
        owner.require_auth();

        let mut list = read_beneficiaries(&env, &owner);
        let Some(index) = list.iter().position(|b| b.address == beneficiary) else {
            return Ok(());
        };
        list.remove(index as u32);
        set_persistent(&env, &DataKey::Beneficiaries(owner.clone()), &list);
        bump_instance(&env);

        BeneficiaryRemoved { owner, beneficiary }.publish(&env);
        Ok(())
    }

    /// Whether `beneficiary` is allowlisted and past any timelock.
    pub fn is_beneficiary(env: Env, owner: Address, beneficiary: Address) -> bool {
        is_trusted(&env, &owner, &beneficiary)
    }

    /// Every entry, including those still waiting out their timelock.
    pub fn get_beneficiaries(env: Env, owner: Address) -> Vec<Beneficiary> {
        read_beneficiaries(&env, &owner)
    }

    /// Turns strict allowlist mode on (immediately) or off (after the timelock).
    /// Enabling again cancels a pending disable.
    pub fn set_strict_allowlist(env: Env, owner: Address, enabled: bool) -> Result<(), Error> {
        owner.require_auth();

        let key = DataKey::StrictAllowlist(owner.clone());
        let now = env.ledger().timestamp();
        let effective_at = if enabled {
            set_persistent(&env, &key, &0u64);
            now
        } else if is_strict(&env, &owner) {
            let pending: u64 = env.storage().persistent().get(&key).unwrap_or(0);
            // A second request must not push the date back.
            let disable_at = if pending > 0 {
                pending
            } else {
                let delay = strict_delay(&Self::get_policy(env.clone(), owner.clone()));
                now.checked_add(delay).ok_or(Error::Overflow)?
            };
            set_persistent(&env, &key, &disable_at);
            disable_at
        } else {
            env.storage().persistent().remove(&key);
            now
        };
        bump_instance(&env);

        StrictAllowlistUpdated {
            owner,
            enabled,
            effective_at,
        }
        .publish(&env);
        Ok(())
    }

    pub fn is_strict_allowlist(env: Env, owner: Address) -> bool {
        is_strict(&env, &owner)
    }

    /// Executes a policy-checked USDC transfer, or escrows it in a timelocked hold when
    /// `amount >= policy.hold_threshold`, or when strict allowlist mode is on and
    /// `to` is not a trusted beneficiary.
    pub fn send_or_hold(
        env: Env,
        owner: Address,
        to: Address,
        amount: i128,
    ) -> Result<SendResult, Error> {
        // Outer-layer auth is mandatory before consuming `owner`'s authority in `token.transfer`.
        owner.require_auth();
        require_not_paused(&env)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let token_id = read_token(&env)?;
        let policy = Self::get_policy(env.clone(), owner.clone());

        if policy.max_single > 0 && amount > policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }

        let now = env.ledger().timestamp();
        let spend_key = DataKey::DailySpend(owner.clone());
        let mut window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });

        if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            window.window_start = now;
            window.spent = 0;
        }

        let next_spent = window.spent.checked_add(amount).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        window.spent = next_spent;
        set_persistent(&env, &spend_key, &window);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);

        let unlisted = is_blocked_by_allowlist(&env, &owner, &to);
        if unlisted || (policy.hold_threshold > 0 && amount >= policy.hold_threshold) {
            let hold_id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextHoldId)
                .unwrap_or(1u64);
            let next_id = hold_id.checked_add(1).ok_or(Error::Overflow)?;
            env.storage().instance().set(&DataKey::NextHoldId, &next_id);

            let duration = if unlisted {
                strict_delay(&policy)
            } else {
                policy.hold_duration_secs
            };
            let release_at = now.checked_add(duration).ok_or(Error::Overflow)?;

            let hold = HeldTransfer {
                id: hold_id,
                owner: owner.clone(),
                to: to.clone(),
                amount,
                created_at: now,
                release_at,
                status: HoldStatus::Holding,
            };

            // Refusing here reverts the daily-spend update above as well.
            let mut owner_holds = read_owner_holds(&env, &owner);
            if owner_holds.len() >= MAX_ACTIVE_HOLDS_PER_OWNER {
                return Err(Error::TooManyActiveHolds);
            }
            owner_holds.push_back(hold_id);

            // Effects before external interaction.
            set_persistent(&env, &DataKey::Hold(hold_id), &hold);
            write_owner_holds(&env, &owner, &owner_holds);
            let contract_address = env.current_contract_address();
            token_client.transfer(&owner, &contract_address, &amount);

            SendHeld {
                owner,
                to,
                hold_id,
                amount,
                release_at,
            }
            .publish(&env);

            return Ok(SendResult::Held(hold_id));
        }

        token_client.transfer(&owner, &to, &amount);

        SendExecuted { owner, to, amount }.publish(&env);
        Ok(SendResult::Executed)
    }

    /// Bounded multi-recipient batch USDC transfer (max 10 recipients) enforcing
    /// outer-layer `owner.require_auth()`, freeze state, per-transfer cap, and
    /// atomic rolling 24h daily cap.
    pub fn batch_send(
        env: Env,
        owner: Address,
        items: Vec<BatchTransferItem>,
    ) -> Result<i128, Error> {
        owner.require_auth();
        require_not_paused(&env)?;

        if items.is_empty() || items.len() > MAX_BATCH_RECIPIENTS {
            return Err(Error::InvalidBatch);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let token_id = read_token(&env)?;
        let policy = Self::get_policy(env.clone(), owner.clone());

        let mut total: i128 = 0;
        for item in items.iter() {
            if item.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
            if policy.max_single > 0 && item.amount > policy.max_single {
                return Err(Error::ExceedsSingleLimit);
            }
            // A batch has no hold path, so strict mode refuses instead.
            if is_blocked_by_allowlist(&env, &owner, &item.to) {
                return Err(Error::RecipientNotAllowed);
            }
            total = total.checked_add(item.amount).ok_or(Error::Overflow)?;
        }

        let now = env.ledger().timestamp();
        let spend_key = DataKey::DailySpend(owner.clone());
        let mut window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            window.window_start = now;
            window.spent = 0;
        }
        let next_spent = window.spent.checked_add(total).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Effects before external interactions.
        window.spent = next_spent;
        set_persistent(&env, &spend_key, &window);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        for item in items.iter() {
            token_client.transfer(&owner, &item.to, &item.amount);
            SendExecuted {
                owner: owner.clone(),
                to: item.to,
                amount: item.amount,
            }
            .publish(&env);
        }

        Ok(total)
    }

    /// Read-only dry-run simulator predicting whether `amount` would execute
    /// immediately, trigger a timelocked hold, or be rejected by policy/freeze.
    /// It takes no recipient, so it cannot predict a strict-allowlist hold.
    pub fn simulate_send(env: Env, owner: Address, amount: i128) -> Result<SendResult, Error> {
        require_not_paused(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }
        let policy = Self::get_policy(env.clone(), owner.clone());
        if policy.max_single > 0 && amount > policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }
        let now = env.ledger().timestamp();
        let window = Self::get_daily_spend(env.clone(), owner.clone());
        let current_spent = if now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS {
            0
        } else {
            window.spent
        };
        let next_spent = current_spent.checked_add(amount).ok_or(Error::Overflow)?;
        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }
        if policy.hold_threshold > 0 && amount >= policy.hold_threshold {
            if read_owner_holds(&env, &owner).len() >= MAX_ACTIVE_HOLDS_PER_OWNER {
                return Err(Error::TooManyActiveHolds);
            }
            return Ok(SendResult::Held(0));
        }
        Ok(SendResult::Executed)
    }

    /// Permissionlessly releases an escrowed hold once `release_at` has elapsed,
    /// unless the contract is paused or the owner's account is currently frozen.
    pub fn release_hold(env: Env, hold_id: u64) -> Result<(), Error> {
        require_not_paused(&env)?;

        let hold_key = DataKey::Hold(hold_id);
        let mut hold: HeldTransfer = env
            .storage()
            .persistent()
            .get(&hold_key)
            .ok_or(Error::HoldNotFound)?;

        if hold.status != HoldStatus::Holding {
            return Err(Error::HoldNotActive);
        }
        if Self::is_frozen(env.clone(), hold.owner.clone()) {
            return Err(Error::AccountFrozen);
        }
        if env.ledger().timestamp() < hold.release_at {
            return Err(Error::HoldStillLocked);
        }

        let token_id = read_token(&env)?;

        // Mark released before external token transfer.
        hold.status = HoldStatus::Released;
        set_persistent(&env, &hold_key, &hold);
        let mut owner_holds = read_owner_holds(&env, &hold.owner);
        remove_from_index(&mut owner_holds, hold_id);
        write_owner_holds(&env, &hold.owner, &owner_holds);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &hold.to, &hold.amount);

        HoldReleased {
            owner: hold.owner,
            to: hold.to,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Cancels an active escrowed hold and refunds the USDC back to `owner`,
    /// which after a recovery is the new address rather than the old one.
    /// Intentionally permitted even while frozen or paused so owners can always
    /// reclaim escrowed funds safely.
    pub fn cancel_hold(env: Env, owner: Address, hold_id: u64) -> Result<(), Error> {
        owner.require_auth();

        let hold_key = DataKey::Hold(hold_id);
        let mut hold: HeldTransfer = env
            .storage()
            .persistent()
            .get(&hold_key)
            .ok_or(Error::HoldNotFound)?;

        if has_key(&env, DataKey::RecoveredTo(owner.clone())) {
            return Err(Error::AlreadyRecovered);
        }
        if hold.owner != owner && !is_successor(&env, &hold.owner, &owner) {
            return Err(Error::Unauthorized);
        }
        if hold.status != HoldStatus::Holding {
            return Err(Error::HoldNotActive);
        }

        let token_id = read_token(&env)?;

        // Mark cancelled before refunding.
        hold.status = HoldStatus::Cancelled;
        set_persistent(&env, &hold_key, &hold);
        let mut owner_holds = read_owner_holds(&env, &owner);
        remove_from_index(&mut owner_holds, hold_id);
        write_owner_holds(&env, &owner, &owner_holds);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &owner, &hold.amount);

        HoldCancelled {
            owner,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Cancels up to 10 of `owner`'s active holds and refunds them in one
    /// transfer, returning the total refunded. All-or-nothing: an unknown,
    /// foreign, settled or repeated id fails the whole call.
    ///
    /// Despite the name, a hold does not need to have passed `release_at`: any
    /// hold still in `Holding` status qualifies, so an owner can pull back
    /// pending sends during an emergency. Like `cancel_hold`, it stays callable
    /// while frozen or paused.
    pub fn batch_cancel_expired_holds(
        env: Env,
        owner: Address,
        hold_ids: Vec<u64>,
    ) -> Result<i128, Error> {
        owner.require_auth();

        if hold_ids.is_empty() || hold_ids.len() > MAX_BATCH_CANCEL_HOLDS {
            return Err(Error::InvalidBatch);
        }

        let token_id = read_token(&env)?;
        let mut owner_holds = read_owner_holds(&env, &owner);
        let mut total: i128 = 0;

        // Every hold is marked cancelled before the refund leaves the contract.
        for hold_id in hold_ids.iter() {
            let hold_key = DataKey::Hold(hold_id);
            let mut hold: HeldTransfer = env
                .storage()
                .persistent()
                .get(&hold_key)
                .ok_or(Error::HoldNotFound)?;

            if hold.owner != owner {
                return Err(Error::Unauthorized);
            }
            if hold.status != HoldStatus::Holding {
                return Err(Error::HoldNotActive);
            }

            hold.status = HoldStatus::Cancelled;
            set_persistent(&env, &hold_key, &hold);
            remove_from_index(&mut owner_holds, hold_id);
            total = total.checked_add(hold.amount).ok_or(Error::Overflow)?;

            HoldCancelled {
                owner: owner.clone(),
                hold_id,
                amount: hold.amount,
            }
            .publish(&env);
        }

        write_owner_holds(&env, &owner, &owner_holds);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &owner, &total);

        Ok(total)
    }

    /// Ids of `owner`'s holds still awaiting release or cancellation, oldest
    /// first. Holds created before this index was added are not listed.
    pub fn get_owner_holds(env: Env, owner: Address) -> Vec<u64> {
        read_owner_holds(&env, &owner)
    }

    /// Authorizes a bounded delegated signer (e.g. an AI agent or recurring bot)
    /// to execute capped USDC transfers on `owner`'s behalf via SAC allowance.
    pub fn authorize_delegate(
        env: Env,
        owner: Address,
        delegate: Address,
        max_single: i128,
        daily_limit: i128,
        expires_at: u64,
        allowed_recipients: Vec<Address>,
    ) -> Result<(), Error> {
        owner.require_auth();

        if max_single < 0 || daily_limit < 0 {
            return Err(Error::InvalidPolicy);
        }
        if allowed_recipients.len() > MAX_ALLOWED_RECIPIENTS {
            return Err(Error::TooManyAllowedRecipients);
        }
        if expires_at > 0 && expires_at <= env.ledger().timestamp() {
            return Err(Error::InvalidPolicy);
        }

        let policy = DelegatePolicy {
            max_single,
            daily_limit,
            expires_at,
            allowed_recipients,
        };

        set_persistent(
            &env,
            &DataKey::Delegate(owner.clone(), delegate.clone()),
            &policy,
        );
        bump_instance(&env);

        DelegateAuthorized {
            owner,
            delegate,
            max_single,
            daily_limit,
            expires_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Revokes a delegated signer immediately. Strictly owner-authorized.
    pub fn revoke_delegate(env: Env, owner: Address, delegate: Address) -> Result<(), Error> {
        owner.require_auth();

        env.storage()
            .persistent()
            .remove(&DataKey::Delegate(owner.clone(), delegate.clone()));
        bump_instance(&env);

        DelegateRevoked { owner, delegate }.publish(&env);
        Ok(())
    }

    /// Executes a policy-checked USDC transfer signed by an authorized `delegate`
    /// using the owner's SAC token allowance granted to this contract.
    ///
    /// Enforces:
    /// - Outer-layer `delegate.require_auth()`
    /// - Contract not paused & `owner` not panic-frozen
    /// - Active non-expired `DelegatePolicy` & recipient allowlist
    /// - Both delegate caps AND owner global `SpendPolicy` caps
    pub fn delegated_send(
        env: Env,
        owner: Address,
        delegate: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), Error> {
        Self::check_and_record_delegated_spend(&env, &owner, &delegate, &to, amount)?;

        let token_id = read_token(&env)?;
        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();
        token_client.transfer_from(&contract_address, &owner, &to, &amount);

        DelegatedSendExecuted {
            owner,
            delegate,
            to,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Like `delegated_send`, but a transfer with
    /// `amount >= owner_policy.hold_threshold` (when the threshold is set) is
    /// escrowed in this contract via `transfer_from` as a timelocked hold owned
    /// by `owner`, instead of going straight to `to`. The owner can cancel it at
    /// any time with `cancel_hold` (funds return to the owner); otherwise anyone
    /// can `release_hold` it after `hold_duration_secs`.
    ///
    /// Enforces exactly the same checks as `delegated_send`: outer-layer
    /// `delegate.require_auth()`, pause and freeze status, delegate expiry and
    /// recipient allowlist, and both the delegate's and the owner's single and
    /// rolling 24h caps. A held amount counts against both daily windows.
    pub fn delegated_send_or_hold(
        env: Env,
        owner: Address,
        delegate: Address,
        to: Address,
        amount: i128,
    ) -> Result<SendResult, Error> {
        let (owner_policy, now) =
            Self::check_and_record_delegated_spend(&env, &owner, &delegate, &to, amount)?;

        let token_id = read_token(&env)?;
        let token_client = token::Client::new(&env, &token_id);
        let contract_address = env.current_contract_address();

        if owner_policy.hold_threshold > 0 && amount >= owner_policy.hold_threshold {
            let hold_id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextHoldId)
                .unwrap_or(1u64);
            let next_id = hold_id.checked_add(1).ok_or(Error::Overflow)?;
            env.storage().instance().set(&DataKey::NextHoldId, &next_id);

            let release_at = now
                .checked_add(owner_policy.hold_duration_secs)
                .ok_or(Error::Overflow)?;

            let hold = HeldTransfer {
                id: hold_id,
                owner: owner.clone(),
                to: to.clone(),
                amount,
                created_at: now,
                release_at,
                status: HoldStatus::Holding,
            };

            // Effects before external interaction.
            set_persistent(&env, &DataKey::Hold(hold_id), &hold);
            token_client.transfer_from(&contract_address, &owner, &contract_address, &amount);

            DelegatedSendHeld {
                owner,
                delegate,
                to,
                hold_id,
                amount,
                release_at,
            }
            .publish(&env);

            return Ok(SendResult::Held(hold_id));
        }

        token_client.transfer_from(&contract_address, &owner, &to, &amount);

        DelegatedSendExecuted {
            owner,
            delegate,
            to,
            amount,
        }
        .publish(&env);
        Ok(SendResult::Executed)
    }

    pub fn get_admin(env: Env) -> Result<Address, Error> {
        read_admin(&env)
    }

    pub fn get_token(env: Env) -> Result<Address, Error> {
        read_token(&env)
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    pub fn get_policy(env: Env, owner: Address) -> SpendPolicy {
        env.storage()
            .persistent()
            .get(&DataKey::Policy(owner))
            .unwrap_or_else(default_policy)
    }

    pub fn get_daily_spend(env: Env, owner: Address) -> DailySpendWindow {
        env.storage()
            .persistent()
            .get(&DataKey::DailySpend(owner))
            .unwrap_or(DailySpendWindow {
                window_start: 0,
                spent: 0,
            })
    }

    pub fn is_frozen(env: Env, owner: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Frozen(owner))
            .unwrap_or(false)
    }

    pub fn get_hold(env: Env, hold_id: u64) -> Result<HeldTransfer, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Hold(hold_id))
            .ok_or(Error::HoldNotFound)
    }

    pub fn get_delegate_policy(
        env: Env,
        owner: Address,
        delegate: Address,
    ) -> Option<DelegatePolicy> {
        env.storage()
            .persistent()
            .get(&DataKey::Delegate(owner, delegate))
    }

    pub fn get_delegate_daily_spend(
        env: Env,
        owner: Address,
        delegate: Address,
    ) -> DailySpendWindow {
        env.storage()
            .persistent()
            .get(&DataKey::DelegateDailySpend(owner, delegate))
            .unwrap_or(DailySpendWindow {
                window_start: 0,
                spent: 0,
            })
    }

    /// Returns the total number of timelocked holds issued by this contract.
    pub fn get_hold_count(env: Env) -> u64 {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextHoldId)
            .unwrap_or(1u64);
        next_id.saturating_sub(1)
    }

    /// Returns the contract protocol version (Protocol 30 v1 = 30).
    pub fn get_version(_env: Env) -> u32 {
        30
    }
}


impl TellaPolicyContract {
    /// Shared checks for delegated transfers: delegate auth, pause/freeze,
    /// delegate expiry and allowlist, delegate and owner single caps, and both
    /// rolling 24h windows. Records the spend in both windows and returns the
    /// owner's policy and the current ledger timestamp.
    fn check_and_record_delegated_spend(
        env: &Env,
        owner: &Address,
        delegate: &Address,
        to: &Address,
        amount: i128,
    ) -> Result<(SpendPolicy, u64), Error> {
        let env = env.clone();
        let owner = owner.clone();
        let delegate = delegate.clone();
        let to = to.clone();
        delegate.require_auth();
        require_not_paused(&env)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let delegate_policy: DelegatePolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Delegate(owner.clone(), delegate.clone()))
            .ok_or(Error::DelegateNotAuthorized)?;

        let now = env.ledger().timestamp();
        if delegate_policy.expires_at > 0 && now >= delegate_policy.expires_at {
            return Err(Error::DelegateExpired);
        }

        if !delegate_policy.allowed_recipients.is_empty()
            && !delegate_policy.allowed_recipients.contains(&to)
        {
            return Err(Error::RecipientNotAllowed);
        }

        // A delegate never gets around the owner's strict allowlist.
        if is_blocked_by_allowlist(&env, &owner, &to) {
            return Err(Error::RecipientNotAllowed);
        }

        let owner_policy = Self::get_policy(env.clone(), owner.clone());
        if delegate_policy.max_single > 0 && amount > delegate_policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }
        if owner_policy.max_single > 0 && amount > owner_policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }

        // Check and update delegate rolling 24h spend window.
        let del_spend_key = DataKey::DelegateDailySpend(owner.clone(), delegate.clone());
        let mut del_window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&del_spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(del_window.window_start) >= DAILY_WINDOW_SECS {
            del_window.window_start = now;
            del_window.spent = 0;
        }
        let next_del_spent = del_window.spent.checked_add(amount).ok_or(Error::Overflow)?;
        if delegate_policy.daily_limit > 0 && next_del_spent > delegate_policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Check and update owner global rolling 24h spend window.
        let owner_spend_key = DataKey::DailySpend(owner.clone());
        let mut owner_window: DailySpendWindow = env
            .storage()
            .persistent()
            .get(&owner_spend_key)
            .unwrap_or(DailySpendWindow {
                window_start: now,
                spent: 0,
            });
        if now.saturating_sub(owner_window.window_start) >= DAILY_WINDOW_SECS {
            owner_window.window_start = now;
            owner_window.spent = 0;
        }
        let next_owner_spent = owner_window
            .spent
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        if owner_policy.daily_limit > 0 && next_owner_spent > owner_policy.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }

        // Effects before external SAC transfer_from.
        del_window.spent = next_del_spent;
        owner_window.spent = next_owner_spent;
        set_persistent(&env, &del_spend_key, &del_window);
        set_persistent(&env, &owner_spend_key, &owner_window);
        bump_instance(&env);

        Ok((owner_policy, now))
    }
}

mod test;
