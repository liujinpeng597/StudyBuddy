CREATE TABLE vault_trash (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vault_id uuid,
  relative_path text NOT NULL,
  folder boolean NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb
);
CREATE INDEX vault_trash_owner ON vault_trash(user_id, deleted_at DESC);
ALTER TABLE vault_trash ENABLE ROW LEVEL SECURITY;
CREATE POLICY vault_trash_owner ON vault_trash
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
