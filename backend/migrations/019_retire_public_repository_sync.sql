-- 018 is already deployed. Keep its historical bindings and source metadata
-- separate from managed private repositories, including during a rollback.
-- No game, file, release or GitHub permission is changed by this migration.
UPDATE game_bundle_versions
SET auto_sync = FALSE, next_check = NULL
WHERE auto_sync OR next_check IS NOT NULL;

DROP INDEX org_games_due;
DROP INDEX org_games_repo;
COMMENT ON TABLE github_org_repositories IS
    'Legacy public repository bindings from 018. Never use for managed releases.';
