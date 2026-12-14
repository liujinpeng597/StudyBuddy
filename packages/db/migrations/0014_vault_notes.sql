ALTER TABLE source_assets ADD COLUMN IF NOT EXISTS relative_path text;

CREATE TABLE vault_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_asset_id uuid NOT NULL UNIQUE REFERENCES source_assets(id) ON DELETE CASCADE,
  import_job_id uuid NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  relative_path text NOT NULL,
  title text NOT NULL,
  content text NOT NULL,
  checksum text NOT NULL,
  study_date date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, relative_path)
);

CREATE INDEX vault_notes_user_idx ON vault_notes(user_id, updated_at DESC);
CREATE INDEX vault_notes_job_idx ON vault_notes(import_job_id);

ALTER TABLE vault_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_notes_user_policy ON vault_notes
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));

INSERT INTO vault_notes
  (user_id, source_asset_id, import_job_id, relative_path, title, content,
   checksum, study_date, created_at, updated_at)
SELECT DISTINCT ON (s.user_id, COALESCE(s.relative_path, s.file_name))
  s.user_id,
  s.id,
  s.import_job_id,
  COALESCE(s.relative_path, s.file_name),
  regexp_replace(s.file_name, '\.(md|markdown)$', '', 'i'),
  s.extracted_text,
  s.checksum,
  s.study_date,
  s.created_at,
  now()
FROM source_assets s
WHERE s.type = 'markdown' AND s.extracted_text IS NOT NULL
ORDER BY s.user_id, COALESCE(s.relative_path, s.file_name), s.created_at DESC
ON CONFLICT (user_id, relative_path) DO UPDATE
SET source_asset_id = EXCLUDED.source_asset_id,
    import_job_id = EXCLUDED.import_job_id,
    title = EXCLUDED.title,
    content = EXCLUDED.content,
    checksum = EXCLUDED.checksum,
    study_date = EXCLUDED.study_date,
    updated_at = now();
