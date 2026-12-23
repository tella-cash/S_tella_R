#![cfg(test)]

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation,
        Events as _, Ledger as _,
    },
    token::{Client as TokenClient, StellarAssetClient},
    Address, Env, Event as _, IntoVal, Symbol,
};

fn setup_env() -> (
    Env,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let recipient = Address::generate(&env);
    let guardian = Address::generate(&env);
    let stranger = Address::generate(&env);

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = sac.address();
    StellarAssetClient::new(&env, &token_id).mint(&owner, &100_000_000_000i128);

    let contract_id = env.register(TellaPolicyContract, (&admin, &token_id));
    (
        env,
        admin,
        owner,
        recipient,
        guardian,
        stranger,
        token_id,
        contract_id,
    )
}

#[test]
fn beneficiary_list_is_bounded_and_idempotent() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert!(!client.is_beneficiary(&owner, &recipient));
    client.add_beneficiary(&owner, &recipient);
    client.add_beneficiary(&owner, &recipient);
    assert_eq!(env.auths()[0].0, owner);
    assert!(client.is_beneficiary(&owner, &recipient));
    assert_eq!(client.get_beneficiaries(&owner).len(), 1);

    for _ in 1..25 {
        client.add_beneficiary(&owner, &Address::generate(&env));
    }
    assert_eq!(
        client.try_add_beneficiary(&owner, &Address::generate(&env)),
        Err(Ok(Error::TooManyBeneficiaries))
    );

    client.remove_beneficiary(&owner, &recipient);
    client.remove_beneficiary(&owner, &recipient);
    assert_eq!(env.auths()[0].0, owner);
    assert!(!client.is_beneficiary(&owner, &recipient));
    assert_eq!(client.get_beneficiaries(&owner).len(), 24);
}

#[test]
fn strict_allowlist_sends_to_trusted_and_holds_everyone_else() {
    let (env, _, owner, recipient, _, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.add_beneficiary(&owner, &recipient);
    client.set_strict_allowlist(&owner, &true);
    assert!(client.is_strict_allowlist(&owner));

    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10),
        SendResult::Executed
    );
    let SendResult::Held(hold_id) = client.send_or_hold(&owner, &stranger, &10) else {
        panic!("an unlisted recipient must be held");
    };
    assert_eq!(token.balance(&stranger), 0);
    assert_eq!(
        client.try_release_hold(&hold_id),
        Err(Ok(Error::HoldStillLocked))
    );

    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&hold_id);
    assert_eq!(token.balance(&stranger), 10);
}

#[test]
fn strict_allowlist_delays_new_entries_and_disabling() {
    let (env, _, owner, recipient, _, stranger, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let start = 1_700_000_000;

    // A short hold duration does not shorten the strict delay.
    client.set_policy(&owner, &0, &0, &1_000_000, &1, &None);
    client.set_strict_allowlist(&owner, &true);
    client.add_beneficiary(&owner, &stranger);
    assert!(!client.is_beneficiary(&owner, &stranger));
    assert!(matches!(
        client.send_or_hold(&owner, &stranger, &10),
        SendResult::Held(_)
    ));

    client.set_strict_allowlist(&owner, &false);
    env.ledger().set_timestamp(start + 100);
    client.set_strict_allowlist(&owner, &false);
    env.ledger().set_timestamp(start + 86_399);
    assert!(client.is_strict_allowlist(&owner));
    assert!(!client.is_beneficiary(&owner, &stranger));

    env.ledger().set_timestamp(start + 86_400);
    assert!(client.is_beneficiary(&owner, &stranger));
    assert!(!client.is_strict_allowlist(&owner));
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10),
        SendResult::Executed
    );
}

#[test]
fn strict_allowlist_covers_batch_and_delegated_sends() {
    let (env, _, owner, recipient, _, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let delegate = Address::generate(&env);
    TokenClient::new(&env, &token_id).approve(&owner, &contract_id, &1_000, &10_000);
    client.authorize_delegate(&owner, &delegate, &0, &0, &0, &soroban_sdk::vec![&env]);
    client.add_beneficiary(&owner, &recipient);
    client.set_strict_allowlist(&owner, &true);

    let items = soroban_sdk::vec![
        &env,
        BatchTransferItem {
            to: recipient.clone(),
            amount: 10
        },
        BatchTransferItem {
            to: stranger.clone(),
            amount: 10
        }
    ];
    assert_eq!(
        client.try_batch_send(&owner, &items),
        Err(Ok(Error::RecipientNotAllowed))
    );
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &stranger, &10),
        Err(Ok(Error::RecipientNotAllowed))
    );
    client.delegated_send(&owner, &delegate, &recipient, &10);
}

const RECOVERY_DELAY: u64 = 2 * 86_400;

/// Sets three guardians for `owner` and returns them.
fn three_guardians(
    env: &Env,
    client: &TellaPolicyContractClient,
    owner: &Address,
) -> [Address; 3] {
    let set = [
        Address::generate(env),
        Address::generate(env),
        Address::generate(env),
    ];
    client.set_guardians(
        owner,
        &soroban_sdk::vec![env, set[0].clone(), set[1].clone(), set[2].clone()],
    );
    set
}

#[test]
fn guardian_set_is_bounded_and_distinct() {
    let (env, _, owner, _, guardian, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    let mut four = soroban_sdk::Vec::new(&env);
    for _ in 0..4 {
        four.push_back(Address::generate(&env));
    }
    let duplicate = soroban_sdk::vec![&env, guardian.clone(), guardian.clone()];
    let with_owner = soroban_sdk::vec![&env, owner.clone()];
    for bad in [four, duplicate, with_owner] {
        assert_eq!(
            client.try_set_guardians(&owner, &bad),
            Err(Ok(Error::InvalidGuardians))
        );
    }
    assert_eq!(client.get_guardians(&owner).len(), 0);
}

#[test]
fn any_guardian_can_freeze_and_updating_caps_keeps_the_set() {
    let (env, _, owner, _, _, stranger, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let guardians = three_guardians(&env, &client, &owner);

    client.set_policy(&owner, &100, &0, &0, &86_400, &None);
    assert_eq!(client.get_guardians(&owner).len(), 3);
    assert_eq!(
        client.get_policy(&owner).guardian,
        Some(guardians[0].clone())
    );

    for guardian in guardians.iter() {
        client.freeze(&owner, guardian);
        assert!(client.is_frozen(&owner));
        client.unfreeze(&owner);
    }
    assert_eq!(
        client.try_freeze(&owner, &stranger),
        Err(Ok(Error::Unauthorized))
    );

    // The single-guardian entrypoint replaces the whole set.
    client.set_guardian(&owner, &Some(stranger.clone()));
    assert_eq!(client.get_guardians(&owner).len(), 1);
    assert_eq!(
        client.try_freeze(&owner, &guardians[1]),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn recovery_needs_two_guardians_and_a_48h_timelock() {
    let (env, _, owner, recipient, _, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let [g1, g2, g3] = three_guardians(&env, &client, &owner);
    let new_owner = Address::generate(&env);
    client.set_policy(&owner, &0, &1_000, &50, &86_400, &None);
    let SendResult::Held(hold_id) = client.send_or_hold(&owner, &recipient, &60) else {
        panic!("expected a hold");
    };

    assert_eq!(
        client.try_propose_recovery(&owner, &stranger, &new_owner),
        Err(Ok(Error::Unauthorized))
    );
    client.propose_recovery(&owner, &g1, &new_owner);
    // The same guardian again, or a different target, does not arm it.
    client.propose_recovery(&owner, &g1, &new_owner);
    client.propose_recovery(&owner, &g3, &stranger);
    assert_eq!(
        client.try_execute_recovery(&owner),
        Err(Ok(Error::NoRecoveryPending))
    );

    client.propose_recovery(&owner, &g2, &new_owner);
    env.ledger()
        .set_timestamp(1_700_000_000 + RECOVERY_DELAY - 1);
    assert_eq!(
        client.try_execute_recovery(&owner),
        Err(Ok(Error::RecoveryStillLocked))
    );

    env.ledger().set_timestamp(1_700_000_000 + RECOVERY_DELAY);
    client.execute_recovery(&owner);
    assert_eq!(env.auths()[0].0, new_owner);
    assert_eq!(client.get_recovered_to(&owner), Some(new_owner.clone()));
    assert_eq!(client.get_policy(&new_owner).daily_limit, 1_000);
    assert_eq!(client.get_guardians(&new_owner).len(), 3);
    assert_eq!(client.get_daily_spend(&new_owner).spent, 60);
    assert!(client.is_frozen(&owner));
    assert_eq!(
        client.try_unfreeze(&owner),
        Err(Ok(Error::AlreadyRecovered))
    );
    assert_eq!(
        client.try_cancel_hold(&owner, &hold_id),
        Err(Ok(Error::AlreadyRecovered))
    );
    assert_eq!(
        client.try_cancel_hold(&stranger, &hold_id),
        Err(Ok(Error::Unauthorized))
    );

    client.cancel_hold(&new_owner, &hold_id);
    assert_eq!(token.balance(&new_owner), 60);
}

#[test]
fn owner_can_cancel_recovery_until_it_executes() {
    let (env, _, owner, _, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let [g1, g2, _] = three_guardians(&env, &client, &owner);
    let new_owner = Address::generate(&env);

    client.propose_recovery(&owner, &g1, &new_owner);
    client.propose_recovery(&owner, &g2, &new_owner);
    assert_eq!(
        client.try_propose_recovery(&owner, &g1, &new_owner),
        Err(Ok(Error::RecoveryPending))
    );

    env.ledger()
        .set_timestamp(1_700_000_000 + RECOVERY_DELAY + 1);
    client.cancel_recovery(&owner);
    assert_eq!(env.auths()[0].0, owner);
    assert_eq!(
        client.try_execute_recovery(&owner),
        Err(Ok(Error::NoRecoveryPending))
    );

    // Changing guardians discards a proposal too.
    client.propose_recovery(&owner, &g1, &new_owner);
    client.set_guardians(&owner, &soroban_sdk::vec![&env, g1, g2]);
    assert_eq!(client.get_recovery(&owner), None);
}

#[test]
fn recovery_rejects_used_targets_and_expires() {
    let (env, _, owner, _, _, stranger, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let [g1, g2, _] = three_guardians(&env, &client, &owner);
    let new_owner = Address::generate(&env);

    client.set_policy(&stranger, &1, &0, &0, &86_400, &None);
    for bad in [owner.clone(), g2.clone(), stranger] {
        assert_eq!(
            client.try_propose_recovery(&owner, &g1, &bad),
            Err(Ok(Error::InvalidRecoveryTarget))
        );
    }

    client.propose_recovery(&owner, &g1, &new_owner);
    client.propose_recovery(&owner, &g2, &new_owner);
    env.ledger()
        .set_timestamp(1_700_000_000 + RECOVERY_DELAY + 7 * 86_400 + 1);
    assert_eq!(
        client.try_execute_recovery(&owner),
        Err(Ok(Error::NoRecoveryPending))
    );
    client.propose_recovery(&owner, &g1, &new_owner);
}

#[test]
fn constructor_pins_admin_and_token() {
    let (env, admin, _, _, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_token(), token_id);
}

#[test]
fn immediate_send_verifies_outer_auth_event_and_ttl() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    // 50 USDC single cap, 100 USDC daily cap, 25 USDC hold threshold
    client.set_policy(
        &owner,
        &500_000_000,
        &1_000_000_000,
        &250_000_000,
        &86_400,
        &Some(guardian),
    );

    // Send 10 USDC (< 25 USDC hold threshold) -> immediate execution
    let amount = 100_000_000i128;
    let res = client.send_or_hold(&owner, &recipient, &amount);
    assert_eq!(res, SendResult::Executed);

    // Verify exact outer-layer + nested SAC transfer auth tree for `owner`
    assert_eq!(
        env.auths(),
        std::vec![(
            owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "send_or_hold"),
                    (&owner, &recipient, amount).into_val(&env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        token_id.clone(),
                        Symbol::new(&env, "transfer"),
                        (&owner, &recipient, amount).into_val(&env),
                    )),
                    sub_invocations: std::vec![],
                }],
            },
        )]
    );

    // Verify structured #[contractevent] XDR emission
    let expected_event = SendExecuted {
        owner: owner.clone(),
        to: recipient.clone(),
        amount,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_event.to_xdr(&env, &contract_id)],
    );

    // Verify persistent TTL was proactively extended
    let ttl = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::DailySpend(owner.clone()))
    });
    assert!(ttl > 0);

    assert_eq!(token.balance(&recipient), amount);
}

#[test]
fn single_limit_and_rolling_daily_cap_reset_after_24h() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    client.set_policy(&owner, &60_000_000, &100_000_000, &0, &86_400, &None);

    // Rejects > max_single
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &61_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );

    // 60 + 40 = 100 fits daily cap
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &60_000_000),
        SendResult::Executed
    );
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &40_000_000),
        SendResult::Executed
    );

    // 1 stroop more exceeds daily cap
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // Advance ledger timestamp past 24 hours -> window resets
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &50_000_000),
        SendResult::Executed
    );
}

#[test]
fn large_send_hold_escrow_timelock_and_release() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    // Hold anything >= 200 USDC for 24h
    client.set_policy(&owner, &0, &0, &2_000_000_000, &86_400, &None);

    let before_owner = token.balance(&owner);
    let amount = 3_000_000_000i128; // 300 USDC
    let outcome = client.send_or_hold(&owner, &recipient, &amount);
    assert_eq!(outcome, SendResult::Held(1));

    // Escrowed in contract, not yet delivered to recipient
    assert_eq!(token.balance(&owner), before_owner - amount);
    assert_eq!(token.balance(&contract_id), amount);
    assert_eq!(token.balance(&recipient), 0);

    // Early release fails with HoldStillLocked
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::HoldStillLocked))
    );

    // Advance 24h -> permissionless release succeeds
    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&1);

    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&recipient), amount);
    assert_eq!(client.get_hold(&1).status, HoldStatus::Released);

    // Re-releasing fails
    assert_eq!(client.try_release_hold(&1), Err(Ok(Error::HoldNotActive)));
}

#[test]
fn asymmetric_guardian_freeze_blocks_sends_and_hold_release_and_owner_can_cancel() {
    let (env, _, owner, recipient, guardian, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.set_policy(
        &owner,
        &0,
        &0,
        &1_000_000_000,
        &86_400,
        &Some(guardian.clone()),
    );

    let start_balance = token.balance(&owner);
    let hold_amount = 1_500_000_000i128;
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &hold_amount),
        SendResult::Held(1)
    );

    // Stranger cannot freeze
    assert_eq!(
        client.try_freeze(&owner, &stranger),
        Err(Ok(Error::Unauthorized))
    );

    // Guardian CAN freeze
    client.freeze(&owner, &guardian);
    assert!(client.is_frozen(&owner));

    // Frozen account blocks new sends
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &10_000_000),
        Err(Ok(Error::AccountFrozen))
    );

    // Even after 24h elapses, frozen account blocks pending hold release!
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::AccountFrozen))
    );

    // Non-owner cannot cancel hold
    assert_eq!(
        client.try_cancel_hold(&guardian, &1),
        Err(Ok(Error::Unauthorized))
    );

    // Owner CAN cancel hold while frozen and reclaim escrowed USDC
    client.cancel_hold(&owner, &1);
    assert_eq!(client.get_hold(&1).status, HoldStatus::Cancelled);
    assert_eq!(token.balance(&owner), start_balance);
    assert_eq!(token.balance(&recipient), 0);

    // Owner unfreezes and can transact again
    client.unfreeze(&owner);
    assert!(!client.is_frozen(&owner));
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10_000_000),
        SendResult::Executed
    );
}

#[test]
fn rejects_invalid_amounts_and_policies() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &-5),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_set_policy(&owner, &-1, &0, &0, &86_400, &None),
        Err(Ok(Error::InvalidPolicy))
    );
    assert_eq!(
        client.try_set_policy(&owner, &0, &0, &100, &0, &None),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn admin_pause_blocks_sends_and_releases_while_preserving_safe_exit_cancel() {
    let (env, admin, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.set_policy(&owner, &0, &0, &100_000_000, &86_400, &None);
    let before = token.balance(&owner);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &200_000_000),
        SendResult::Held(1)
    );

    // Admin pauses contract and verifies exact storage-loaded admin auth
    client.pause();
    assert_eq!(
        env.auths(),
        std::vec![(
            admin.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "pause"),
                    ().into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    assert!(client.is_paused());

    // Sends and releases are halted while paused
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &10_000_000),
        Err(Ok(Error::ContractPaused))
    );
    env.ledger().set_timestamp(1_700_000_000 + 86_401);
    assert_eq!(
        client.try_release_hold(&1),
        Err(Ok(Error::ContractPaused))
    );

    // Safe exit: owner can still cancel their escrowed hold while paused
    client.cancel_hold(&owner, &1);
    assert_eq!(token.balance(&owner), before);

    // Unpause restores normal transfers
    client.unpause();
    assert!(!client.is_paused());
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &10_000_000),
        SendResult::Executed
    );
}

#[test]
fn delegated_send_enforces_caps_allowlist_expiry_freeze_and_revocation() {
    let (env, _, owner, recipient, guardian, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate = Address::generate(&env);

    // Owner approves the policy contract to spend up to 200 USDC via SAC transfer_from.
    token.approve(&owner, &contract_id, &2_000_000_000, &100_000);
    client.set_policy(
        &owner,
        &500_000_000,
        &1_000_000_000,
        &0,
        &86_400,
        &Some(guardian.clone()),
    );

    // Authorize delegate: 25 USDC max single, 40 USDC daily, expires in 3600s, only `recipient`.
    let expires_at = 1_700_000_000 + 3_600;
    let allowlist = soroban_sdk::vec![&env, recipient.clone()];
    client.authorize_delegate(
        &owner,
        &delegate,
        &250_000_000,
        &400_000_000,
        &expires_at,
        &allowlist,
    );

    let saved = client.get_delegate_policy(&owner, &delegate).unwrap();
    assert_eq!(saved.max_single, 250_000_000);
    assert_eq!(saved.daily_limit, 400_000_000);

    // Rejects recipient outside allowlist.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &stranger, &100_000_000),
        Err(Ok(Error::RecipientNotAllowed))
    );

    // Rejects > delegate max_single.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &260_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );

    // Succeeds within caps and verifies outer auth is strictly `delegate` (not `owner`).
    client.delegated_send(&owner, &delegate, &recipient, &200_000_000);
    assert_eq!(
        env.auths(),
        std::vec![(
            delegate.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "delegated_send"),
                    (&owner, &delegate, &recipient, 200_000_000i128).into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    assert_eq!(token.balance(&recipient), 200_000_000);
    assert_eq!(
        client.get_delegate_daily_spend(&owner, &delegate).spent,
        200_000_000
    );

    // Another 250_000_000 exceeds 400_000_000 daily cap.
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &250_000_000),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // Guardian panic-freeze immediately halts delegated agent sends too.
    client.freeze(&owner, &guardian);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::AccountFrozen))
    );
    client.unfreeze(&owner);

    // Expiry blocks delegate once timestamp reaches `expires_at`.
    env.ledger().set_timestamp(expires_at);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::DelegateExpired))
    );

    // Re-authorize with no expiry, then revoke.
    client.authorize_delegate(&owner, &delegate, &250_000_000, &400_000_000, &0, &allowlist);
    client.revoke_delegate(&owner, &delegate);
    assert_eq!(client.get_delegate_policy(&owner, &delegate), None);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &50_000_000),
        Err(Ok(Error::DelegateNotAuthorized))
    );
}

/// Owner policy: 50 USDC single, 100 USDC daily, 25 USDC hold threshold, 24h hold.
/// Delegate: 40 USDC single, 60 USDC daily, no expiry, allowlist = [recipient].
fn setup_delegate_with_hold(
    env: &Env,
    client: &TellaPolicyContractClient,
    token: &TokenClient,
    contract_id: &Address,
    owner: &Address,
    recipient: &Address,
    guardian: &Address,
) -> Address {
    let delegate = Address::generate(env);
    token.approve(owner, contract_id, &2_000_000_000, &100_000);
    client.set_policy(
        owner,
        &500_000_000,
        &1_000_000_000,
        &250_000_000,
        &86_400,
        &Some(guardian.clone()),
    );
    client.authorize_delegate(
        owner,
        &delegate,
        &400_000_000,
        &600_000_000,
        &0,
        &soroban_sdk::vec![env, recipient.clone()],
    );
    delegate
}

#[test]
fn delegated_send_or_hold_executes_below_threshold() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate =
        setup_delegate_with_hold(&env, &client, &token, &contract_id, &owner, &recipient, &guardian);

    let res = client.delegated_send_or_hold(&owner, &delegate, &recipient, &100_000_000);
    assert_eq!(res, SendResult::Executed);

    // Outer auth is strictly the delegate, never the owner.
    assert_eq!(
        env.auths(),
        std::vec![(
            delegate.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "delegated_send_or_hold"),
                    (&owner, &delegate, &recipient, 100_000_000i128).into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    assert_eq!(token.balance(&recipient), 100_000_000);
    assert_eq!(client.get_hold_count(), 0);
    assert_eq!(client.get_delegate_daily_spend(&owner, &delegate).spent, 100_000_000);
    assert_eq!(client.get_daily_spend(&owner).spent, 100_000_000);
}

#[test]
fn delegated_send_or_hold_escrows_at_threshold_and_owner_can_cancel() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate =
        setup_delegate_with_hold(&env, &client, &token, &contract_id, &owner, &recipient, &guardian);
    let owner_start = token.balance(&owner);

    // Exactly the hold threshold (25 USDC) is escrowed, not sent.
    let res = client.delegated_send_or_hold(&owner, &delegate, &recipient, &250_000_000);
    let hold_id = match res {
        SendResult::Held(id) => id,
        SendResult::Executed => panic!("expected a hold"),
    };

    let event = DelegatedSendHeld {
        owner: owner.clone(),
        delegate: delegate.clone(),
        to: recipient.clone(),
        hold_id,
        amount: 250_000_000,
        release_at: 1_700_000_000 + 86_400,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![event.to_xdr(&env, &contract_id)],
    );

    let hold = client.get_hold(&hold_id);
    assert_eq!(hold.owner, owner);
    assert_eq!(hold.to, recipient);
    assert_eq!(hold.amount, 250_000_000);
    assert_eq!(hold.status, HoldStatus::Holding);
    assert_eq!(hold.release_at, 1_700_000_000 + 86_400);
    assert_eq!(token.balance(&contract_id), 250_000_000);
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&owner), owner_start - 250_000_000);
    // The escrow used the owner's allowance through transfer_from.
    assert_eq!(token.allowance(&owner, &contract_id), 2_000_000_000 - 250_000_000);
    // A held amount still counts against both rolling windows.
    assert_eq!(client.get_delegate_daily_spend(&owner, &delegate).spent, 250_000_000);
    assert_eq!(client.get_daily_spend(&owner).spent, 250_000_000);

    // The delegate cannot release early; the owner cancels any time.
    assert_eq!(client.try_release_hold(&hold_id), Err(Ok(Error::HoldStillLocked)));
    client.cancel_hold(&owner, &hold_id);
    assert_eq!(client.get_hold(&hold_id).status, HoldStatus::Cancelled);
    assert_eq!(token.balance(&owner), owner_start);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.try_release_hold(&hold_id), Err(Ok(Error::HoldNotActive)));
}

#[test]
fn delegated_send_or_hold_hold_releases_after_window_and_cancel_still_works_when_frozen() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate =
        setup_delegate_with_hold(&env, &client, &token, &contract_id, &owner, &recipient, &guardian);

    // First hold is released to the recipient after the 24h window.
    let first = match client.delegated_send_or_hold(&owner, &delegate, &recipient, &300_000_000) {
        SendResult::Held(id) => id,
        SendResult::Executed => panic!("expected a hold"),
    };
    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&first);
    assert_eq!(client.get_hold(&first).status, HoldStatus::Released);
    assert_eq!(token.balance(&recipient), 300_000_000);

    // Second hold: the guardian freezes the owner; release is blocked but the
    // owner can still cancel the delegate-created hold.
    let second = match client.delegated_send_or_hold(&owner, &delegate, &recipient, &300_000_000) {
        SendResult::Held(id) => id,
        SendResult::Executed => panic!("expected a hold"),
    };
    client.freeze(&owner, &guardian);
    env.ledger().set_timestamp(1_700_000_000 + 2 * 86_400);
    assert_eq!(client.try_release_hold(&second), Err(Ok(Error::AccountFrozen)));
    client.cancel_hold(&owner, &second);
    assert_eq!(client.get_hold(&second).status, HoldStatus::Cancelled);
    assert_eq!(token.balance(&recipient), 300_000_000);
}

#[test]
fn delegated_send_or_hold_enforces_every_delegated_send_check() {
    let (env, _, owner, recipient, guardian, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate =
        setup_delegate_with_hold(&env, &client, &token, &contract_id, &owner, &recipient, &guardian);
    let unknown = Address::generate(&env);

    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &unknown, &recipient, &100_000_000),
        Err(Ok(Error::DelegateNotAuthorized))
    );
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &stranger, &100_000_000),
        Err(Ok(Error::RecipientNotAllowed))
    );
    // Above the delegate's 40 USDC single cap (and the hold threshold): rejected, not held.
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &410_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );
    assert_eq!(client.get_hold_count(), 0);

    // Delegate daily cap (60 USDC) applies to held amounts too.
    client.delegated_send_or_hold(&owner, &delegate, &recipient, &400_000_000);
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &250_000_000),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // Freeze and pause both stop the delegate.
    client.freeze(&owner, &guardian);
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &10_000_000),
        Err(Ok(Error::AccountFrozen))
    );
    client.unfreeze(&owner);
    client.pause();
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &10_000_000),
        Err(Ok(Error::ContractPaused))
    );
    client.unpause();

    // Expiry.
    let expires_at = 1_700_000_000 + 3_600;
    client.authorize_delegate(
        &owner,
        &delegate,
        &400_000_000,
        &600_000_000,
        &expires_at,
        &soroban_sdk::vec![&env, recipient.clone()],
    );
    env.ledger().set_timestamp(expires_at);
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &10_000_000),
        Err(Ok(Error::DelegateExpired))
    );
}

#[test]
fn delegated_send_or_hold_respects_owner_daily_cap_and_disabled_threshold() {
    let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate = Address::generate(&env);
    token.approve(&owner, &contract_id, &2_000_000_000, &100_000);

    // hold_threshold = 0 disables holds: a large delegated send executes directly.
    client.set_policy(&owner, &0, &500_000_000, &0, &86_400, &Some(guardian));
    client.authorize_delegate(&owner, &delegate, &0, &0, &0, &soroban_sdk::vec![&env]);
    assert_eq!(
        client.delegated_send_or_hold(&owner, &delegate, &recipient, &400_000_000),
        SendResult::Executed
    );
    assert_eq!(client.get_hold_count(), 0);

    // The owner's 50 USDC daily cap still binds a delegate with unlimited caps.
    assert_eq!(
        client.try_delegated_send_or_hold(&owner, &delegate, &recipient, &200_000_000),
        Err(Ok(Error::ExceedsDailyLimit))
    );
}

#[test]
fn authorize_delegate_rejects_unbounded_allowlist() {
    let (env, _, owner, _, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let delegate = Address::generate(&env);

    let mut too_many = Vec::new(&env);
    for _ in 0..11 {
        too_many.push_back(Address::generate(&env));
    }

    assert_eq!(
        client.try_authorize_delegate(&owner, &delegate, &100, &500, &0, &too_many),
        Err(Ok(Error::TooManyAllowedRecipients))
    );
}

#[test]
fn policy_and_freeze_events_emit_exact_xdr_topics() {
    let (env, _, owner, _, guardian, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    let max_single = 500_000_000i128;
    let daily_limit = 1_000_000_000i128;
    let hold_threshold = 250_000_000i128;
    let hold_duration_secs = 86_400u64;

    client.set_policy(
        &owner,
        &max_single,
        &daily_limit,
        &hold_threshold,
        &hold_duration_secs,
        &Some(guardian.clone()),
    );
    let expected_policy_event = PolicyUpdated {
        owner: owner.clone(),
        max_single,
        daily_limit,
        hold_threshold,
        hold_duration_secs,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_policy_event.to_xdr(&env, &contract_id)],
    );

    client.freeze(&owner, &guardian);
    let expected_frozen_event = AccountFrozenEvent {
        owner: owner.clone(),
        caller: guardian.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_frozen_event.to_xdr(&env, &contract_id)],
    );

    client.unfreeze(&owner);
    let expected_unfrozen_event = AccountUnfrozenEvent {
        owner: owner.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_unfrozen_event.to_xdr(&env, &contract_id)],
    );
}

#[test]
fn delegate_authorized_and_revoked_emit_exact_xdr_topics() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let delegate = Address::generate(&env);

    let max_single = 250_000_000i128;
    let daily_limit = 400_000_000i128;
    let expires_at = 1_700_003_600u64;
    let allowlist = soroban_sdk::vec![&env, recipient];

    client.authorize_delegate(
        &owner,
        &delegate,
        &max_single,
        &daily_limit,
        &expires_at,
        &allowlist,
    );
    let expected_authorized = DelegateAuthorized {
        owner: owner.clone(),
        delegate: delegate.clone(),
        max_single,
        daily_limit,
        expires_at,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_authorized.to_xdr(&env, &contract_id)],
    );

    client.revoke_delegate(&owner, &delegate);
    let expected_revoked = DelegateRevoked {
        owner: owner.clone(),
        delegate: delegate.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_revoked.to_xdr(&env, &contract_id)],
    );
}

#[test]
fn set_guardian_rotates_and_clears_guardian_without_rewriting_spend_caps() {
    let (env, _, owner, _, guardian1, guardian2, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    client.set_policy(&owner, &500_000_000, &1_000_000_000, &250_000_000, &86_400, &None);

    // 1. Set initial guardian
    client.set_guardian(&owner, &Some(guardian1.clone()));
    let expected_set = GuardianUpdated {
        owner: owner.clone(),
        guardian: Some(guardian1.clone()),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_set.to_xdr(&env, &contract_id)],
    );
    let p1 = client.get_policy(&owner);
    assert_eq!(p1.guardian, Some(guardian1.clone()));
    assert_eq!(p1.max_single, 500_000_000);
    assert_eq!(p1.daily_limit, 1_000_000_000);
    assert_eq!(p1.hold_threshold, 250_000_000);
    assert_eq!(p1.hold_duration_secs, 86_400);

    // 2. Rotate to guardian2
    client.set_guardian(&owner, &Some(guardian2.clone()));
    assert_eq!(
        client.try_freeze(&owner, &guardian1),
        Err(Ok(Error::Unauthorized))
    );
    client.freeze(&owner, &guardian2);
    assert!(client.is_frozen(&owner));
    client.unfreeze(&owner);

    // 3. Clear guardian while preserving spend caps
    client.set_guardian(&owner, &None);
    let expected_clear = GuardianUpdated {
        owner: owner.clone(),
        guardian: None,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_clear.to_xdr(&env, &contract_id)],
    );
    assert_eq!(
        client.try_freeze(&owner, &guardian2),
        Err(Ok(Error::Unauthorized))
    );
    let p_final = client.get_policy(&owner);
    assert_eq!(p_final.guardian, None);
    assert_eq!(p_final.max_single, 500_000_000);
    assert_eq!(p_final.daily_limit, 1_000_000_000);
}

#[test]
fn rolling_24h_window_boundary_at_86399_vs_86400_for_owner_and_delegate() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let delegate = Address::generate(&env);
    let start = 1_700_000_000u64;

    // 1. Owner window boundary
    client.set_policy(&owner, &0, &100_000_000, &0, &86_400, &None);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &100_000_000),
        SendResult::Executed
    );

    // At t = start + 86_399 -> still inside current window -> ExceedsDailyLimit
    env.ledger().set_timestamp(start + 86_399);
    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // At t = start + 86_400 -> cleanly resets spent to new amount
    env.ledger().set_timestamp(start + 86_400);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &25_000_000),
        SendResult::Executed
    );
    assert_eq!(client.get_daily_spend(&owner).spent, 25_000_000);
    assert_eq!(client.get_daily_spend(&owner).window_start, start + 86_400);

    // 2. Delegate window boundary
    token.approve(&owner, &contract_id, &1_000_000_000, &100_000);
    client.set_policy(&owner, &0, &500_000_000, &0, &86_400, &None);
    let empty_allowlist: Vec<Address> = Vec::new(&env);
    client.authorize_delegate(&owner, &delegate, &0, &40_000_000, &0, &empty_allowlist);

    let del_start = start + 86_400;
    client.delegated_send(&owner, &delegate, &recipient, &40_000_000);

    // At t = del_start + 86_399 -> still inside delegate window -> ExceedsDailyLimit
    env.ledger().set_timestamp(del_start + 86_399);
    assert_eq!(
        client.try_delegated_send(&owner, &delegate, &recipient, &1),
        Err(Ok(Error::ExceedsDailyLimit))
    );

    // At t = del_start + 86_400 -> cleanly resets delegate spent to new amount
    env.ledger().set_timestamp(del_start + 86_400);
    client.delegated_send(&owner, &delegate, &recipient, &15_000_000);
    let del_window = client.get_delegate_daily_spend(&owner, &delegate);
    assert_eq!(del_window.spent, 15_000_000);
    assert_eq!(del_window.window_start, del_start + 86_400);
}

#[test]
fn set_policy_enforces_max_hold_duration_without_state_mutation() {
    let (env, _, owner, _, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    let max_duration = 7 * 86_400u64;

    // Accepting exactly MAX_HOLD_DURATION_SECS (7 days) succeeds
    client.set_policy(&owner, &100_000_000, &500_000_000, &50_000_000, &max_duration, &None);
    let saved = client.get_policy(&owner);
    assert_eq!(saved.hold_duration_secs, max_duration);
    assert_eq!(saved.max_single, 100_000_000);

    // Rejecting MAX_HOLD_DURATION_SECS + 1 returns InvalidPolicy with zero state mutation
    assert_eq!(
        client.try_set_policy(
            &owner,
            &999_000_000,
            &999_000_000,
            &999_000_000,
            &(max_duration + 1),
            &None,
        ),
        Err(Ok(Error::InvalidPolicy))
    );
    let after = client.get_policy(&owner);
    assert_eq!(after, saved);
}

#[test]
fn get_hold_count_and_get_version_report_accurately() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    assert_eq!(client.get_version(), 30);
    assert_eq!(client.get_hold_count(), 0);

    client.set_policy(&owner, &0, &0, &100_000_000, &86_400, &None);
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &100_000_000),
        SendResult::Held(1)
    );
    assert_eq!(client.get_hold_count(), 1);

    assert_eq!(
        client.send_or_hold(&owner, &recipient, &150_000_000),
        SendResult::Held(2)
    );
    assert_eq!(client.get_hold_count(), 2);
}

#[test]
fn two_step_admin_transfer_emits_events_and_enforces_pending_auth() {
    let (env, admin, _, _, _, new_admin, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    // Accepting with no pending admin must fail with Unauthorized
    assert_eq!(client.try_accept_admin(), Err(Ok(Error::Unauthorized)));

    // Step 1: current admin proposes new_admin
    client.propose_admin(&new_admin);
    let expected_proposed = AdminProposed {
        current_admin: admin.clone(),
        pending_admin: new_admin.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_proposed.to_xdr(&env, &contract_id)],
    );
    assert_eq!(client.get_pending_admin(), Some(new_admin.clone()));
    assert_eq!(client.get_admin(), admin);

    // Step 2: new_admin accepts and becomes Admin
    client.accept_admin();
    let expected_transferred = AdminTransferred {
        old_admin: admin,
        new_admin: new_admin.clone(),
    };
    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        std::vec![expected_transferred.to_xdr(&env, &contract_id)],
    );
    assert_eq!(client.get_admin(), new_admin);
    assert_eq!(client.get_pending_admin(), None);

    // Verify new_admin can now pause the contract
    client.pause();
    assert!(client.is_paused());
}

#[test]
fn batch_send_and_simulate_send_enforce_bounds_caps_and_auth() {
    let (env, _, owner, r1, _, r2, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    client.set_policy(&owner, &100_000_000, &150_000_000, &80_000_000, &86_400, &None);

    // Dry-run simulator predictions
    assert_eq!(client.simulate_send(&owner, &50_000_000), SendResult::Executed);
    assert_eq!(client.simulate_send(&owner, &80_000_000), SendResult::Held(0));
    assert_eq!(
        client.try_simulate_send(&owner, &101_000_000),
        Err(Ok(Error::ExceedsSingleLimit))
    );

    // Rejects empty batch and >10 recipients
    let empty: Vec<BatchTransferItem> = Vec::new(&env);
    assert_eq!(client.try_batch_send(&owner, &empty), Err(Ok(Error::InvalidBatch)));

    let mut eleven = Vec::new(&env);
    for _ in 0..11 {
        eleven.push_back(BatchTransferItem {
            to: Address::generate(&env),
            amount: 1_000_000,
        });
    }
    assert_eq!(client.try_batch_send(&owner, &eleven), Err(Ok(Error::InvalidBatch)));

    // Valid batch of 2 recipients (60 + 40 = 100 <= 150 daily cap)
    let items = soroban_sdk::vec![
        &env,
        BatchTransferItem { to: r1.clone(), amount: 60_000_000 },
        BatchTransferItem { to: r2.clone(), amount: 40_000_000 },
    ];
    let total = client.batch_send(&owner, &items);
    assert_eq!(total, 100_000_000);
    assert_eq!(token.balance(&r1), 60_000_000);
    assert_eq!(token.balance(&r2), 40_000_000);
    assert_eq!(client.get_daily_spend(&owner).spent, 100_000_000);

    // Another 60M exceeds 150M daily cap atomically
    let over = soroban_sdk::vec![
        &env,
        BatchTransferItem { to: r1.clone(), amount: 60_000_000 },
    ];
    assert_eq!(
        client.try_batch_send(&owner, &over),
        Err(Ok(Error::ExceedsDailyLimit))
    );
}

#[test]
#[ignore = "Requires a live Testnet ledger snapshot generated via `stellar snapshot create`"]
fn fork_rehearsal_from_testnet_ledger_snapshot() {
    let snapshot_path = std::env::var("TELLA_FORK_SNAPSHOT_PATH")
        .unwrap_or_else(|_| "test_snapshots/testnet_fork.json".into());
    let env = Env::from_ledger_snapshot_file(&snapshot_path);
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = sac.address();
    StellarAssetClient::new(&env, &token_id).mint(&owner, &1_000_000_000i128);

    let contract_id = env.register(TellaPolicyContract, (&admin, &token_id));
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    client.set_policy(&owner, &500_000_000, &1_000_000_000, &0, &86_400, &None);

    assert_eq!(
        client.send_or_hold(&owner, &recipient, &100_000_000),
        SendResult::Executed
    );
}

/// Sets a 10 USDC hold threshold and creates `count` 10 USDC holds.
fn create_holds(
    env: &Env,
    client: &TellaPolicyContractClient,
    owner: &Address,
    recipient: &Address,
    count: u32,
) -> Vec<u64> {
    client.set_policy(owner, &0, &0, &100_000_000, &86_400, &None);
    let mut ids = Vec::new(env);
    for _ in 0..count {
        match client.send_or_hold(owner, recipient, &100_000_000) {
            SendResult::Held(id) => ids.push_back(id),
            other => panic!("expected a hold, got {:?}", other),
        }
    }
    ids
}

#[test]
fn batch_cancel_refunds_ten_holds_while_frozen_and_paused_with_outer_auth() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);
    let start = token.balance(&owner);

    let ids = create_holds(&env, &client, &owner, &recipient, 10);
    assert_eq!(client.get_owner_holds(&owner), ids);
    client.freeze(&owner, &owner);
    client.pause();

    assert_eq!(
        client.batch_cancel_expired_holds(&owner, &ids),
        1_000_000_000
    );
    assert_eq!(
        env.auths(),
        std::vec![(
            owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    contract_id.clone(),
                    Symbol::new(&env, "batch_cancel_expired_holds"),
                    (&owner, ids.clone()).into_val(&env),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
    let events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(events.events().len(), 10);

    assert_eq!(token.balance(&owner), start);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&recipient), 0);
    assert!(client.get_owner_holds(&owner).is_empty());
    for id in ids.iter() {
        assert_eq!(client.get_hold(&id).status, HoldStatus::Cancelled);
    }
}

#[test]
fn batch_cancel_rejects_bad_batches_without_changing_state() {
    let (env, _, owner, recipient, _, stranger, token_id, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    let ids = create_holds(&env, &client, &owner, &recipient, 11);
    let first = ids.get_unchecked(0);
    let escrowed = token.balance(&contract_id);

    assert_eq!(
        client.try_batch_cancel_expired_holds(&owner, &Vec::new(&env)),
        Err(Ok(Error::InvalidBatch))
    );
    assert_eq!(
        client.try_batch_cancel_expired_holds(&owner, &ids),
        Err(Ok(Error::InvalidBatch))
    );
    assert_eq!(
        client.try_batch_cancel_expired_holds(&owner, &soroban_sdk::vec![&env, first, 999]),
        Err(Ok(Error::HoldNotFound))
    );
    assert_eq!(
        client.try_batch_cancel_expired_holds(&owner, &soroban_sdk::vec![&env, first, first]),
        Err(Ok(Error::HoldNotActive))
    );
    assert_eq!(
        client.try_batch_cancel_expired_holds(&stranger, &soroban_sdk::vec![&env, first]),
        Err(Ok(Error::Unauthorized))
    );

    // All-or-nothing: the valid first id was not cancelled by any failed call.
    assert_eq!(client.get_hold(&first).status, HoldStatus::Holding);
    assert_eq!(client.get_owner_holds(&owner), ids);
    assert_eq!(token.balance(&contract_id), escrowed);
}

#[test]
fn owner_hold_index_tracks_cancel_and_release() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    let ids = create_holds(&env, &client, &owner, &recipient, 3);
    client.cancel_hold(&owner, &ids.get_unchecked(1));
    assert_eq!(
        client.get_owner_holds(&owner),
        soroban_sdk::vec![&env, ids.get_unchecked(0), ids.get_unchecked(2)]
    );

    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&ids.get_unchecked(0));
    assert_eq!(
        client.get_owner_holds(&owner),
        soroban_sdk::vec![&env, ids.get_unchecked(2)]
    );

    // A matured but unreleased hold can still be batch cancelled.
    client.batch_cancel_expired_holds(&owner, &client.get_owner_holds(&owner));
    assert!(client.get_owner_holds(&owner).is_empty());
}

#[test]
fn holds_created_before_the_index_stay_cancellable_and_releasable() {
    let (env, _, owner, recipient, _, _, _, contract_id) = setup_env();
    let client = TellaPolicyContractClient::new(&env, &contract_id);

    let ids = create_holds(&env, &client, &owner, &recipient, 3);
    // State as left by the previous contract version after an upgrade.
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .remove(&DataKey::OwnerHolds(owner.clone()));
    });

    client.cancel_hold(&owner, &ids.get_unchecked(0));
    client.batch_cancel_expired_holds(&owner, &soroban_sdk::vec![&env, ids.get_unchecked(1)]);
    env.ledger().set_timestamp(1_700_000_000 + 86_400);
    client.release_hold(&ids.get_unchecked(2));
    assert!(client.get_owner_holds(&owner).is_empty());
}

#[test]
fn active_hold_cap_refuses_new_holds_without_consuming_daily_spend() {
    let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
    env.cost_estimate().disable_resource_limits();
    env.cost_estimate().budget().reset_unlimited();
    let client = TellaPolicyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_id);

    let ids = create_holds(&env, &client, &owner, &recipient, 100);
    let spent = client.get_daily_spend(&owner).spent;
    let balance = token.balance(&owner);

    assert_eq!(
        client.try_send_or_hold(&owner, &recipient, &100_000_000),
        Err(Ok(Error::TooManyActiveHolds))
    );
    assert_eq!(
        client.try_simulate_send(&owner, &100_000_000),
        Err(Ok(Error::TooManyActiveHolds))
    );
    assert_eq!(client.get_daily_spend(&owner).spent, spent);
    assert_eq!(token.balance(&owner), balance);

    // Immediate sends are unaffected, and cancelling frees a slot.
    assert_eq!(
        client.send_or_hold(&owner, &recipient, &1),
        SendResult::Executed
    );
    client.cancel_hold(&owner, &ids.get_unchecked(0));
    client.send_or_hold(&owner, &recipient, &100_000_000);
    assert_eq!(client.get_owner_holds(&owner).len(), 100);
}

mod prop_invariants {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(32))]

        #[test]
        fn prop_conservation_of_usdc_across_send_hold_release_and_cancel(
            threshold in 10_000_000i128..=500_000_000i128,
            amount in 1i128..=1_000_000_000i128,
            should_cancel in any::<bool>(),
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            let initial_total = token.balance(&owner) + token.balance(&recipient) + token.balance(&contract_id);
            client.set_policy(&owner, &0, &0, &threshold, &86_400, &None);

            match client.send_or_hold(&owner, &recipient, &amount) {
                SendResult::Executed => {
                    prop_assert!(amount < threshold);
                    prop_assert_eq!(token.balance(&recipient), amount);
                }
                SendResult::Held(hold_id) => {
                    prop_assert!(amount >= threshold);
                    prop_assert_eq!(token.balance(&contract_id), amount);
                    if should_cancel {
                        client.cancel_hold(&owner, &hold_id);
                        prop_assert_eq!(token.balance(&recipient), 0);
                    } else {
                        env.ledger().set_timestamp(1_700_000_000 + 86_400);
                        client.release_hold(&hold_id);
                        prop_assert_eq!(token.balance(&recipient), amount);
                    }
                }
            }

            let final_total = token.balance(&owner) + token.balance(&recipient) + token.balance(&contract_id);
            prop_assert_eq!(final_total, initial_total);
            prop_assert_eq!(token.balance(&contract_id), 0);
        }

        #[test]
        fn prop_daily_cap_never_exceeded_within_window(
            daily_cap in 100_000_000i128..=1_000_000_000i128,
            first in 1i128..=500_000_000i128,
            second in 1i128..=600_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            client.set_policy(&owner, &0, &daily_cap, &0, &86_400, &None);

            let _ = client.try_send_or_hold(&owner, &recipient, &first);
            let _ = client.try_send_or_hold(&owner, &recipient, &second);

            prop_assert!(token.balance(&recipient) <= daily_cap);
            prop_assert!(client.get_daily_spend(&owner).spent <= daily_cap);
        }

        #[test]
        fn prop_frozen_account_never_transfers_out(
            amount in 1i128..=500_000_000i128,
        ) {
            let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);

            client.set_policy(&owner, &0, &0, &0, &86_400, &Some(guardian.clone()));
            client.freeze(&owner, &guardian);

            let res = client.try_send_or_hold(&owner, &recipient, &amount);
            prop_assert_eq!(res, Err(Ok(Error::AccountFrozen)));
            prop_assert_eq!(token.balance(&recipient), 0);
        }
    }
}

mod prop_delegate_caps {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        #[test]
        fn prop_delegate_caps_enforced_alongside_owner_global_caps(
            owner_max_single in 10_000_000i128..=1_000_000_000i128,
            owner_daily_limit in 100_000_000i128..=5_000_000_000i128,
            delegate_max_single in 10_000_000i128..=500_000_000i128,
            delegate_daily_limit in 50_000_000i128..=1_000_000_000i128,
            send_amount in 1i128..=1_000_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);

            client.set_policy(
                &owner,
                &owner_max_single,
                &owner_daily_limit,
                &0,
                &86_400,
                &None,
            );

            let allowlist = soroban_sdk::vec![&env, recipient.clone()];
            client.authorize_delegate(
                &owner,
                &delegate,
                &delegate_max_single,
                &delegate_daily_limit,
                &0,
                &allowlist,
            );

            let delegate_can_send = send_amount <= delegate_max_single
                && send_amount <= owner_max_single
                && send_amount <= delegate_daily_limit
                && send_amount <= owner_daily_limit;

            let res = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);

            if delegate_can_send {
                prop_assert_eq!(res, Ok(Ok(())));
                prop_assert_eq!(token.balance(&recipient), send_amount);
                prop_assert_eq!(client.get_delegate_daily_spend(&owner, &delegate).spent, send_amount);
                prop_assert_eq!(client.get_daily_spend(&owner).spent, send_amount);
            } else {
                prop_assert!(res.is_err());
                prop_assert_eq!(token.balance(&recipient), 0);
            }
        }

        #[test]
        fn prop_delegate_daily_cap_independent_from_owner_daily_cap(
            delegate_daily_limit in 100_000_000i128..=500_000_000i128,
            owner_daily_limit in 1_000_000_000i128..=5_000_000_000i128,
            first_send in 1i128..=400_000_000i128,
            second_send in 1i128..=400_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);
            client.set_policy(&owner, &0, &owner_daily_limit, &0, &86_400, &None);

            let allowlist = soroban_sdk::vec![&env, recipient.clone()];
            client.authorize_delegate(&owner, &delegate, &0, &delegate_daily_limit, &0, &allowlist);

            let _ = client.try_delegated_send(&owner, &delegate, &recipient, &first_send);
            let _ = client.try_delegated_send(&owner, &delegate, &recipient, &second_send);

            let delegate_spent = client.get_delegate_daily_spend(&owner, &delegate).spent;
            let owner_spent = client.get_daily_spend(&owner).spent;

            prop_assert!(delegate_spent <= delegate_daily_limit);
            prop_assert!(owner_spent <= owner_daily_limit);
            prop_assert_eq!(delegate_spent, owner_spent);
        }

        #[test]
        fn prop_delegate_expiry_blocks_after_timestamp(
            delegate_max_single in 50_000_000i128..=500_000_000i128,
            delegate_daily_limit in 100_000_000i128..=1_000_000_000i128,
            expiry_offset in 1u64..=7_200u64,
            send_amount in 1i128..=300_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);
            client.set_policy(&owner, &0, &0, &0, &86_400, &None);

            let expires_at = 1_700_000_000 + expiry_offset;
            let allowlist = soroban_sdk::vec![&env, recipient.clone()];
            client.authorize_delegate(
                &owner,
                &delegate,
                &delegate_max_single,
                &delegate_daily_limit,
                &expires_at,
                &allowlist,
            );

            // Before expiry: should succeed if within caps
            env.ledger().set_timestamp(1_700_000_000 + expiry_offset / 2);
            let before_expiry = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
            let can_send_before = send_amount <= delegate_max_single && send_amount <= delegate_daily_limit;
            if can_send_before {
                prop_assert_eq!(before_expiry, Ok(Ok(())));
            }

            // At/after expiry: must fail with DelegateExpired
            env.ledger().set_timestamp(expires_at);
            let after_expiry = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
            prop_assert_eq!(after_expiry, Err(Ok(Error::DelegateExpired)));
        }

        #[test]
        fn prop_delegate_allowlist_restricts_recipients(
            send_amount in 10_000_000i128..=200_000_000i128,
            allowlist_size in 1usize..=5usize,
        ) {
            let (env, _, owner, _, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);
            client.set_policy(&owner, &0, &0, &0, &86_400, &None);

            let mut allowed = Vec::new(&env);
            let mut not_allowed = Vec::new(&env);

            for _ in 0..allowlist_size {
                allowed.push_back(Address::generate(&env));
            }
            for _ in 0..3 {
                not_allowed.push_back(Address::generate(&env));
            }

            client.authorize_delegate(&owner, &delegate, &0, &0, &0, &allowed);

            // Allowed recipients should succeed
            for recipient in allowed.iter() {
                let res = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
                prop_assert_eq!(res, Ok(Ok(())));
            }

            // Not-allowed recipients should fail
            for recipient in not_allowed.iter() {
                let res = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
                prop_assert_eq!(res, Err(Ok(Error::RecipientNotAllowed)));
            }
        }

        #[test]
        fn prop_owner_freeze_blocks_all_delegate_sends(
            send_amount in 10_000_000i128..=500_000_000i128,
        ) {
            let (env, _, owner, recipient, guardian, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);
            client.set_policy(&owner, &0, &0, &0, &86_400, &Some(guardian.clone()));

            let allowlist = soroban_sdk::vec![&env, recipient.clone()];
            client.authorize_delegate(&owner, &delegate, &0, &0, &0, &allowlist);

            // Freeze via guardian
            client.freeze(&owner, &guardian);

            // All delegate sends must be blocked
            let res = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
            prop_assert_eq!(res, Err(Ok(Error::AccountFrozen)));
            prop_assert_eq!(token.balance(&recipient), 0);
        }

        #[test]
        fn prop_revocation_immediately_blocks_delegate(
            send_amount in 10_000_000i128..=200_000_000i128,
        ) {
            let (env, _, owner, recipient, _, _, token_id, contract_id) = setup_env();
            let client = TellaPolicyContractClient::new(&env, &contract_id);
            let token = TokenClient::new(&env, &token_id);
            let delegate = Address::generate(&env);

            token.approve(&owner, &contract_id, &10_000_000_000i128, &100_000);
            client.set_policy(&owner, &0, &0, &0, &86_400, &None);

            let allowlist = soroban_sdk::vec![&env, recipient.clone()];
            client.authorize_delegate(&owner, &delegate, &0, &0, &0, &allowlist);

            // Before revocation: should succeed
            let before = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
            prop_assert_eq!(before, Ok(Ok(())));

            // Revoke
            client.revoke_delegate(&owner, &delegate);

            // After revocation: must fail
            let after = client.try_delegated_send(&owner, &delegate, &recipient, &send_amount);
            prop_assert_eq!(after, Err(Ok(Error::DelegateNotAuthorized)));
        }
    }
}
