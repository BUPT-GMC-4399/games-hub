-- Organization repositories coexist with personal Release bindings.
CREATE TABLE github_org_repositories (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    github_id BIGINT NOT NULL UNIQUE,
    repo_id BIGINT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    default_branch TEXT NOT NULL
);

-- Sync belongs to the currently active version. Retiring it also disables automation.
ALTER TABLE game_bundle_versions
    ADD COLUMN org_repo_id BIGINT,
    ADD COLUMN org_path TEXT,
    ADD COLUMN org_commit TEXT,
    ADD COLUMN org_digest TEXT,
    ADD COLUMN auto_sync BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN next_check TIMESTAMPTZ,
    ADD COLUMN checked_at TIMESTAMPTZ,
    ADD COLUMN sync_error TEXT,
    ADD CONSTRAINT org_source CHECK (
        (org_repo_id IS NULL AND org_path IS NULL AND org_commit IS NULL AND org_digest IS NULL AND NOT auto_sync)
        OR (repo_id IS NULL AND org_repo_id IS NOT NULL AND org_path IS NOT NULL
            AND org_commit IS NOT NULL AND org_digest IS NOT NULL)
    );
CREATE INDEX org_games_due ON game_bundle_versions(next_check) WHERE auto_sync;
CREATE INDEX org_games_repo ON game_bundle_versions(org_repo_id) WHERE auto_sync;
