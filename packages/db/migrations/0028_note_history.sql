CREATE TABLE vault_note_history (
  seq bigserial PRIMARY KEY,
  note_id uuid NOT NULL REFERENCES vault_notes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  external boolean NOT NULL,
  digest text NOT NULL,
  prefix integer NOT NULL,
  suffix integer NOT NULL,
  delta bytea NOT NULL
);
CREATE INDEX vault_note_history_recent ON vault_note_history(note_id, seq DESC);
ALTER TABLE vault_note_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY history_owner ON vault_note_history
  USING (user_id::text = current_setting('app.user_id', true));
