-- Existing reverse patches contain a single literal between prefix and suffix.
ALTER TABLE vault_note_history ADD COLUMN encoding smallint NOT NULL DEFAULT 0
  CHECK (encoding IN (0, 1));
