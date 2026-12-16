CREATE TABLE local_vaults (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vault_id uuid NOT NULL,
  prefix text NOT NULL,
  root text NOT NULL,
  PRIMARY KEY (user_id, vault_id)
);
CREATE UNIQUE INDEX local_vault_prefix ON local_vaults(user_id, lower(prefix));
ALTER TABLE local_vaults ENABLE ROW LEVEL SECURITY;
CREATE POLICY local_vault_owner ON local_vaults
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
