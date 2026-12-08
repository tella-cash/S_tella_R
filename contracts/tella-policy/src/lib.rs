#![no_std]

//! Tella On-Chain Spend Policy & Panic-Freeze Contract (Stellar Protocol 27).
//!
//! Brings Tella's core consumer-safety guarantees on-chain over Stellar Asset
//! Contract (SAC) USDC:
//! - Per-transfer ceiling (`max_single`)
//! - Rolling 24-hour cumulative spend cap (`daily_limit`)
//! - Timelocked large-send escrow (`hold_threshold` + `hold_duration_secs`)
//! - Asymmetric panic freeze: a registered `guardian` (or the `owner`) can
//!   freeze outbound transfers and block pending hold releases, while ONLY
//!   `owner` can unfreeze or cancel holds.
//! - Admin emergency circuit breaker (`pause` / `unpause`) with safe-exit
//!   `cancel_hold` refunds preserved during pause, plus SEP-49 gated WASM
//!   `upgrade`.
//!
//! 2026 Stellar smart-contract compliance notes:
//! - Atomic `__constructor` (CAP-0058) — no front-runnable `initialize()`.
//! - Structured `#[contractevent]` structs (CAP-0067).
//! - 3-tier storage hygiene: `instance()` holds only global config (`Admin`,
//!   `Token`, `NextHoldId`, `Paused`); per-user and per-hold state live in
//!   fine-grained `persistent()` keys so parallel transactions do not contend.
//! - Outer-layer `owner.require_auth()` precedes every nested `token.transfer`
//!   call to prevent middleware auth-tree replay.
//! - Timelocks rely on `env.ledger().timestamp()`, never on storage TTL expiry.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Vec,
};

const LEDGERS_PER_DAY: u32 = 17_280;
const INSTANCE_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const INSTANCE_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = LEDGERS_PER_DAY * 30;
const PERSISTENT_BUMP_AMOUNT: u32 = LEDGERS_PER_DAY * 120;

const DAILY_WINDOW_SECS: u64 = 86_400;
const MAX_HOLD_DURATION_SECS: u64 = 7 * 86_400;
const MAX_BATCH_RECIPIENTS: u32 = 10;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Contract admin (instance storage).
    Admin,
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
pub struct BatchRecipient {
    pub to: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchDryRunResult {
    pub allowed: bool,
    pub total_amount: i128,
    pub remaining_daily_after: i128,
    pub error_code: u32,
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
    InvalidBatchSize = 13,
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
pub struct BatchTransferExecuted {
    #[topic]
    pub owner: Address,
    pub count: u32,
    pub total_amount: i128,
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
    env.storage().persistent().extend_ttl(
        key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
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
            .update_current_contract_wasm(new_wasm_hash.clone());

        ContractUpgradedEvent {
            admin,
            new_wasm_hash,
        }
        .publish(&env);
        Ok(())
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

    /// Freezes outbound transfers and pending hold releases for `owner`.
    /// Callable by `owner` OR `owner`'s registered panic-freeze `guardian`.
    pub fn freeze(env: Env, owner: Address, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        if caller != owner {
            let policy: SpendPolicy = env
                .storage()
                .persistent()
                .get(&DataKey::Policy(owner.clone()))
                .unwrap_or_else(default_policy);
            match policy.guardian {
                Some(ref g) if *g == caller => {}
                _ => return Err(Error::Unauthorized),
            }
        }

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &true);
        bump_instance(&env);

        AccountFrozenEvent { owner, caller }.publish(&env);
        Ok(())
    }

    /// Lifts a freeze on `owner`. Strictly owner-only — a guardian can never unfreeze.
    pub fn unfreeze(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();

        set_persistent(&env, &DataKey::Frozen(owner.clone()), &false);
        bump_instance(&env);

        AccountUnfrozenEvent { owner }.publish(&env);
        Ok(())
    }

    /// Executes a policy-checked USDC transfer, or escrows it in a timelocked hold when
    /// `amount >= policy.hold_threshold`.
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
        let mut window: DailySpendWindow =
            env.storage()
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

        if policy.hold_threshold > 0 && amount >= policy.hold_threshold {
            let hold_id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextHoldId)
                .unwrap_or(1u64);
            let next_id = hold_id.checked_add(1).ok_or(Error::Overflow)?;
            env.storage().instance().set(&DataKey::NextHoldId, &next_id);

            let release_at = now
                .checked_add(policy.hold_duration_secs)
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
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        token_client.transfer(&env.current_contract_address(), &hold.to, &hold.amount);

        HoldReleased {
            owner: hold.owner,
            to: hold.to,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Cancels an active escrowed hold and refunds the USDC back to `owner`.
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

        if hold.owner != owner {
            return Err(Error::Unauthorized);
        }
        if hold.status != HoldStatus::Holding {
            return Err(Error::HoldNotActive);
        }

        let token_id = read_token(&env)?;

        // Mark cancelled before refunding.
        hold.status = HoldStatus::Cancelled;
        set_persistent(&env, &hold_key, &hold);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        token_client.transfer(&env.current_contract_address(), &owner, &hold.amount);

        HoldCancelled {
            owner,
            hold_id,
            amount: hold.amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Executes an atomic bounded multi-recipient transfer (1..=10 recipients) while enforcing
    /// freeze state, single-tx cap, and rolling 24h daily cap.
    pub fn batch_send(
        env: Env,
        owner: Address,
        recipients: Vec<BatchRecipient>,
    ) -> Result<i128, Error> {
        owner.require_auth();
        require_not_paused(&env)?;

        let count = recipients.len();
        if count == 0 || count > MAX_BATCH_RECIPIENTS {
            return Err(Error::InvalidBatchSize);
        }

        if Self::is_frozen(env.clone(), owner.clone()) {
            return Err(Error::AccountFrozen);
        }

        let token_id = read_token(&env)?;
        let policy = Self::get_policy(env.clone(), owner.clone());

        let mut total: i128 = 0;
        for item in recipients.iter() {
            if item.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
            if policy.max_single > 0 && item.amount > policy.max_single {
                return Err(Error::ExceedsSingleLimit);
            }
            total = total.checked_add(item.amount).ok_or(Error::Overflow)?;
        }

        if policy.max_single > 0 && total > policy.max_single {
            return Err(Error::ExceedsSingleLimit);
        }

        let now = env.ledger().timestamp();
        let spend_key = DataKey::DailySpend(owner.clone());
        let mut window: DailySpendWindow =
            env.storage()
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

        // Effects before external token transfers.
        window.spent = next_spent;
        set_persistent(&env, &spend_key, &window);
        bump_instance(&env);

        let token_client = token::Client::new(&env, &token_id);
        for item in recipients.iter() {
            token_client.transfer(&owner, &item.to, &item.amount);
            SendExecuted {
                owner: owner.clone(),
                to: item.to,
                amount: item.amount,
            }
            .publish(&env);
        }

        BatchTransferExecuted {
            owner,
            count,
            total_amount: total,
        }
        .publish(&env);

        Ok(total)
    }

    /// Read-only dry-run simulator for `batch_send` that checks pause, freeze, batch bounds,
    /// single-tx cap, and rolling 24h daily cap without mutating state or transferring tokens.
    pub fn simulate_batch_send(
        env: Env,
        owner: Address,
        recipients: Vec<BatchRecipient>,
    ) -> BatchDryRunResult {
        let fail = |code: Error, total_amount: i128| BatchDryRunResult {
            allowed: false,
            total_amount,
            remaining_daily_after: 0,
            error_code: code as u32,
        };

        if Self::is_paused(env.clone()) {
            return fail(Error::ContractPaused, 0);
        }

        let count = recipients.len();
        if count == 0 || count > MAX_BATCH_RECIPIENTS {
            return fail(Error::InvalidBatchSize, 0);
        }

        if Self::is_frozen(env.clone(), owner.clone()) {
            return fail(Error::AccountFrozen, 0);
        }

        let policy = Self::get_policy(env.clone(), owner.clone());

        let mut total: i128 = 0;
        for item in recipients.iter() {
            if item.amount <= 0 {
                return fail(Error::InvalidAmount, total);
            }
            if policy.max_single > 0 && item.amount > policy.max_single {
                return fail(Error::ExceedsSingleLimit, total);
            }
            match total.checked_add(item.amount) {
                Some(v) => total = v,
                None => return fail(Error::Overflow, total),
            }
        }

        if policy.max_single > 0 && total > policy.max_single {
            return fail(Error::ExceedsSingleLimit, total);
        }

        let now = env.ledger().timestamp();
        let mut window = Self::get_daily_spend(env.clone(), owner);
        if window.window_start == 0 || now.saturating_sub(window.window_start) >= DAILY_WINDOW_SECS
        {
            window.spent = 0;
        }

        let next_spent = match window.spent.checked_add(total) {
            Some(v) => v,
            None => return fail(Error::Overflow, total),
        };

        if policy.daily_limit > 0 && next_spent > policy.daily_limit {
            return fail(Error::ExceedsDailyLimit, total);
        }

        let remaining_daily_after = if policy.daily_limit > 0 {
            policy.daily_limit - next_spent
        } else {
            0
        };

        BatchDryRunResult {
            allowed: true,
            total_amount: total,
            remaining_daily_after,
            error_code: 0,
        }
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
}

mod test;
