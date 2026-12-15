-- NULL means the note predates this index or needs a refresh.
ALTER TABLE vault_notes ADD COLUMN link_targets text[];
