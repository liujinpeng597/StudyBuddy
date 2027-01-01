-- 1 text, 2 links, 4 graph, 8 directory order. Old events invalidate everything.
ALTER TABLE vault_search_changes ADD COLUMN impact smallint NOT NULL DEFAULT 15;

CREATE OR REPLACE FUNCTION record_vault_search_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id uuid;
  changed_id uuid;
  version_no bigint;
  flags integer := 15;
BEGIN
  IF TG_OP = 'DELETE' THEN
    owner_id := OLD.user_id;
    changed_id := OLD.id;
  ELSE
    owner_id := NEW.user_id;
    changed_id := NEW.id;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    flags := 0;
    IF OLD.checksum IS DISTINCT FROM NEW.checksum OR OLD.content IS DISTINCT FROM NEW.content THEN
      flags := 7;
    END IF;
    IF OLD.relative_path IS DISTINCT FROM NEW.relative_path THEN flags := flags | 14; END IF;
    IF OLD.title IS DISTINCT FROM NEW.title THEN flags := flags | 6; END IF;
    IF OLD.link_targets IS DISTINCT FROM NEW.link_targets THEN flags := flags | 2; END IF;
    IF OLD.ai_graph IS DISTINCT FROM NEW.ai_graph OR OLD.import_job_id IS DISTINCT FROM NEW.import_job_id THEN
      flags := flags | 4;
    END IF;
    IF flags = 0 THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO vault_search_heads(user_id,revision)
    SELECT owner_id,1 FROM users WHERE id=owner_id
    ON CONFLICT (user_id) DO UPDATE SET revision=vault_search_heads.revision+1
    RETURNING revision INTO version_no;
  IF version_no IS NOT NULL THEN
    INSERT INTO vault_search_changes(user_id,revision,note_id,impact)
      VALUES(owner_id,version_no,changed_id,flags);
    IF version_no > 4096 THEN
      DELETE FROM vault_search_changes WHERE user_id=owner_id AND revision=version_no-4096;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER vault_search_changed ON vault_notes;
CREATE TRIGGER vault_search_changed
AFTER INSERT OR DELETE OR UPDATE OF content,checksum,relative_path,title,link_targets,ai_graph,import_job_id
ON vault_notes FOR EACH ROW EXECUTE FUNCTION record_vault_search_change();
