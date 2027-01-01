-- A per-owner row lock orders changes by commit, including concurrent writers.
-- Rolling back a note write also rolls back its revision and journal entry.
CREATE TABLE vault_search_heads (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision bigint NOT NULL
);
CREATE TABLE vault_search_changes (
  user_id uuid NOT NULL REFERENCES vault_search_heads(user_id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  note_id uuid NOT NULL,
  PRIMARY KEY (user_id, revision)
);
ALTER TABLE vault_search_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault_search_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY search_heads_owner ON vault_search_heads
  USING (user_id::text = current_setting('app.user_id', true));
CREATE POLICY search_changes_owner ON vault_search_changes
  USING (user_id::text = current_setting('app.user_id', true));

CREATE FUNCTION record_vault_search_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id uuid;
  changed_id uuid;
  version_no bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    owner_id := OLD.user_id;
    changed_id := OLD.id;
  ELSE
    owner_id := NEW.user_id;
    changed_id := NEW.id;
  END IF;
  INSERT INTO vault_search_heads(user_id, revision)
    SELECT owner_id, 1 FROM users WHERE id = owner_id
    ON CONFLICT (user_id) DO UPDATE SET revision = vault_search_heads.revision + 1
    RETURNING revision INTO version_no;
  IF version_no IS NOT NULL THEN
    INSERT INTO vault_search_changes VALUES (owner_id, version_no, changed_id);
    IF version_no > 4096 THEN
      DELETE FROM vault_search_changes WHERE user_id = owner_id AND revision = version_no - 4096;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER vault_search_changed
AFTER INSERT OR DELETE OR UPDATE OF content, checksum ON vault_notes
FOR EACH ROW EXECUTE FUNCTION record_vault_search_change();
