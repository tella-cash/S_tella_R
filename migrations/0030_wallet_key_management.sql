-- Migration 0030: Out-of-band SEP-0005 wallet backup & import single-use security tokens
CREATE TABLE IF NOT EXISTS wallet_security_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('export', 'import')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_security_tokens_user ON wallet_security_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_security_tokens_expires ON wallet_security_tokens(expires_at);

CREATE TABLE IF NOT EXISTS wallet_key_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('export_verified', 'import_completed', 'export_blocked_frozen')),
  auth_method TEXT NOT NULL CHECK (auth_method IN ('passkey', 'pin')),
  public_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_key_events_user ON wallet_key_events(user_id);
