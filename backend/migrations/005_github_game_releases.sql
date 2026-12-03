CREATE TABLE github_game_repositories (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    repo_id BIGINT NOT NULL UNIQUE,
    github_owner_id BIGINT NOT NULL,
    full_name TEXT NOT NULL,
    available BOOLEAN NOT NULL DEFAULT TRUE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    missing_since TIMESTAMPTZ
);

CREATE TABLE game_bundle_versions (
    bundle_id UUID PRIMARY KEY,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('single_html', 'zip_bundle')),
    entry_file TEXT NOT NULL,
    file_size_bytes BIGINT NOT NULL,
    repo_id BIGINT,
    asset_id BIGINT,
    asset_name TEXT,
    sha256 TEXT,
    retired_at TIMESTAMPTZ,
    CHECK (
        (repo_id IS NULL AND asset_id IS NULL AND asset_name IS NULL AND sha256 IS NULL)
        OR
        (repo_id IS NOT NULL AND asset_id IS NOT NULL AND asset_name IS NOT NULL AND sha256 IS NOT NULL)
    )
);

CREATE INDEX game_bundle_versions_game_id ON game_bundle_versions(game_id);
