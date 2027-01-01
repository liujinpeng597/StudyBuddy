ALTER TABLE users ADD COLUMN workspace_active boolean NOT NULL DEFAULT false,
                  ADD COLUMN workspace_hidden boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_active_workspace ON users(workspace_active) WHERE workspace_active;
UPDATE users SET workspace_active=true WHERE (SELECT count(*) FROM users)=1;
