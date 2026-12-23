-- Token kind for `/unlink <channel>` (#81) — apply BEFORE the code that uses it.
--
-- The chat command mints an 'unlink_channel' token whose payload names the
-- channel row; /api/security/unlink spends it after a PIN or passkey. Same
-- mint-once, consume-once, short-TTL primitive as the other kinds.
--
-- The list below is every kind lib/security/reset-tokens.ts can mint today.
-- 0018 was the last migration to widen this constraint; 'link_whatsapp',
-- 'wallet_export' and 'wallet_import' were added in code since, so they are
-- listed here too rather than left to fail the check.
--
-- Apply via the Supabase SQL editor or
-- `psql $SUPABASE_DATABASE_URL -f migrations/0032_unlink_channel_token.sql`.

alter table public.tella_security_token
  drop constraint if exists tella_security_token_kind_check;

alter table public.tella_security_token
  add constraint tella_security_token_kind_check
  check (kind in (
    'pin_reset',
    'link_telegram',
    'link_whatsapp',
    'link_google',
    'unfreeze',
    'wallet_export',
    'wallet_import',
    'unlink_channel'
  ));
