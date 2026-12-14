CREATE TABLE vault_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, path)
);

CREATE INDEX vault_folders_user_idx ON vault_folders(user_id, path);

ALTER TABLE vault_folders ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_folders_user_policy ON vault_folders
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
