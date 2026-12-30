-- Personal repositories are never evidence that the organization created a repo.
-- Keep the old records separate for historical reference; do not touch game files.
ALTER TABLE github_game_repositories RENAME TO github_personal_repositories;

CREATE TABLE github_game_repositories (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    maintainer_id BIGINT NOT NULL,
    full_name TEXT NOT NULL,
    repo_id BIGINT UNIQUE,
    org_id BIGINT,
    invitation_id BIGINT,
    -- Only revoke a permission issued by this service. Preserve existing org roles.
    access_source TEXT CHECK (access_source IN ('existing', 'granting', 'managed')),
    phase TEXT NOT NULL DEFAULT 'pending' CHECK (
        phase IN ('pending', 'failed', 'conflict', 'invited', 'expired', 'ready', 'restricted', 'revoking', 'detached')
    ),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    checked_at TIMESTAMPTZ,
    CHECK ((repo_id IS NULL) = (org_id IS NULL)),
    CHECK (phase NOT IN ('ready', 'invited') OR repo_id IS NOT NULL)
);

CREATE UNIQUE INDEX github_creator_repository_name ON github_game_repositories (lower(full_name));
CREATE INDEX github_creator_repository_due ON github_game_repositories (next_attempt_at);

-- Only a current, public, server-owned build can be published. Reuse this
-- definition for discovery, claiming work and the final pre-publication check.
CREATE VIEW github_release_sources AS
SELECT g.id AS game_id, g.author_id, g.title, g.bundle_id, g.kind, g.entry_file,
       g.windows_bundle_id, g.windows_entry_file,
       g.showcase->'android'->>'file' AS apk_file,
       g.showcase->'android'->>'sha256' AS apk_hash,
       concat(g.bundle_id, ':', g.windows_bundle_id, ':', g.showcase->'android'->>'sha256') AS version_key,
       u.username, u.github_id, r.repo_id, r.full_name, r.phase
FROM games g
JOIN users u ON u.id = g.author_id
LEFT JOIN github_game_repositories r ON r.user_id = u.id AND r.maintainer_id = u.github_id
    AND r.phase NOT IN ('detached', 'revoking')
WHERE u.github_id IS NOT NULL AND g.status = 'published' AND g.bundle_id IS NOT NULL
    AND g.space_tags = ARRAY['normal']::text[];

-- Persist an opaque tag before the first GitHub request, so a retry can
-- recover the same draft after a lost response or a process restart.
CREATE TABLE github_game_publications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    repo_id BIGINT NOT NULL,
    version_key TEXT NOT NULL,
    release_id BIGINT,
    published_at TIMESTAMPTZ,
    claim_id UUID,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (game_id, repo_id, version_key)
);
CREATE INDEX github_publications_due ON github_game_publications (next_attempt_at)
    WHERE published_at IS NULL;
