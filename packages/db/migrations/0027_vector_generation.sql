-- Only a revision counter lives here. Embeddings stay in knowledge_nodes.
CREATE TABLE knowledge_vector_heads (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision bigint NOT NULL
);
ALTER TABLE knowledge_vector_heads ENABLE ROW LEVEL SECURITY;
CREATE POLICY vector_head_owner ON knowledge_vector_heads
  USING (user_id::text = current_setting('app.user_id', true));

CREATE FUNCTION invalidate_vector_graph() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.embedding IS NOT DISTINCT FROM NEW.embedding
     AND OLD.id = NEW.id AND OLD.user_id = NEW.user_id THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' AND OLD.embedding IS NOT NULL THEN
    INSERT INTO knowledge_vector_heads(user_id, revision)
      SELECT id, 1 FROM users WHERE id=OLD.user_id
      ON CONFLICT (user_id) DO UPDATE SET revision=knowledge_vector_heads.revision + 1;
    IF TG_OP = 'UPDATE' AND OLD.user_id = NEW.user_id THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.embedding IS NOT NULL THEN
    INSERT INTO knowledge_vector_heads(user_id, revision)
      SELECT id, 1 FROM users WHERE id=NEW.user_id
      ON CONFLICT (user_id) DO UPDATE SET revision=knowledge_vector_heads.revision + 1;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER vector_graph_changed
AFTER INSERT OR DELETE OR UPDATE OF embedding, id, user_id ON knowledge_nodes
FOR EACH ROW EXECUTE FUNCTION invalidate_vector_graph();
