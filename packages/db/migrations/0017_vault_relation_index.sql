ALTER TABLE vault_notes
  ADD COLUMN IF NOT EXISTS relation_index_checksum text;

CREATE TABLE vault_note_terms (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id uuid NOT NULL REFERENCES vault_notes(id) ON DELETE CASCADE,
  term text NOT NULL,
  weight double precision NOT NULL,
  PRIMARY KEY (user_id, note_id, term)
);

CREATE INDEX vault_note_terms_lookup_idx
  ON vault_note_terms(user_id, term);
CREATE INDEX vault_note_terms_note_idx
  ON vault_note_terms(user_id, note_id);

CREATE TABLE vault_note_relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_note_id uuid NOT NULL REFERENCES vault_notes(id) ON DELETE CASCADE,
  target_note_id uuid NOT NULL REFERENCES vault_notes(id) ON DELETE CASCADE,
  relation_type text NOT NULL DEFAULT 'related',
  score double precision NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_note_id <> target_note_id)
);

CREATE UNIQUE INDEX vault_note_relations_unique_idx
  ON vault_note_relations(user_id, source_note_id, target_note_id, relation_type);
CREATE INDEX vault_note_relations_source_idx
  ON vault_note_relations(user_id, source_note_id);
CREATE INDEX vault_note_relations_target_idx
  ON vault_note_relations(user_id, target_note_id);

ALTER TABLE vault_note_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault_note_relations ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_note_terms_user_policy ON vault_note_terms
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));

CREATE POLICY vault_note_relations_user_policy ON vault_note_relations
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
