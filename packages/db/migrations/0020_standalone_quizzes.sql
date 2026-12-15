-- On-demand quizzes have their own lifecycle. Their source note IDs live in source_node_ids.
ALTER TABLE questions ALTER COLUMN import_job_id DROP NOT NULL;

CREATE INDEX attempts_user_latest_idx ON attempts(user_id, question_id, created_at DESC, id DESC);
