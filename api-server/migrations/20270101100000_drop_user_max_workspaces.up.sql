-- Never enforced: workspace limits come from the WorkspacePolicy.
ALTER TABLE users DROP COLUMN max_workspaces;
