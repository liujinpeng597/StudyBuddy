CREATE TABLE quiz_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  mode text NOT NULL,
  source_note_id uuid REFERENCES vault_notes(id) ON DELETE SET NULL,
  question_types text[] NOT NULL,
  question_ids uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX quiz_sets_user_idx ON quiz_sets(user_id, created_at DESC);

ALTER TABLE quiz_sets ENABLE ROW LEVEL SECURITY;

CREATE POLICY quiz_sets_user_policy ON quiz_sets
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
