CREATE UNIQUE INDEX IF NOT EXISTS vault_notes_user_relative_path_ci_idx
  ON vault_notes(user_id, lower(relative_path));

CREATE UNIQUE INDEX IF NOT EXISTS vault_folders_user_path_ci_idx
  ON vault_folders(user_id, lower(path));
