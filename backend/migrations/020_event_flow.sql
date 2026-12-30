ALTER TABLE events
    DROP CONSTRAINT events_description_check,
    DROP CONSTRAINT events_rules_check,
    ADD CHECK (char_length(description) <= 20000),
    ADD CHECK (char_length(rules) <= 20000),
    ADD COLUMN registration_starts_at TIMESTAMPTZ,
    ADD COLUMN registration_ends_at TIMESTAMPTZ,
    ADD COLUMN registration_override BOOLEAN,
    ADD COLUMN activity_override BOOLEAN,
    ADD COLUMN banner_id UUID;

-- Existing events retain their signups and original text.
UPDATE events SET registration_starts_at = LEAST(starts_at - INTERVAL '1 day', NOW()),
    registration_ends_at = starts_at,
    description = CASE WHEN theme = '' THEN description ELSE concat_ws(E'\n\n', theme, NULLIF(description,'')) END;
ALTER TABLE events DROP COLUMN theme,
    ALTER COLUMN registration_starts_at SET NOT NULL,
    ALTER COLUMN registration_ends_at SET NOT NULL,
    ADD CONSTRAINT event_windows CHECK (registration_starts_at < registration_ends_at AND registration_ends_at <= starts_at);

-- Keep community drafts isolated even after a withdrawal or deletion of the event.
ALTER TABLE games ADD COLUMN event_only BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN submission_event_id UUID REFERENCES events(id) ON DELETE SET NULL;
CREATE INDEX games_submission_event ON games(submission_event_id) WHERE submission_event_id IS NOT NULL;

CREATE VIEW game_event_tags AS
    SELECT p.game_id, jsonb_agg(jsonb_build_object('id',e.id,'title',e.title)
            ORDER BY e.starts_at DESC,e.id) AS tags
    FROM event_participants p JOIN events e ON e.id=p.event_id
    WHERE e.published AND p.game_id IS NOT NULL GROUP BY p.game_id;

CREATE VIEW available_games AS
    SELECT g.* FROM games g WHERE NOT g.event_only OR EXISTS (
        SELECT 1 FROM event_participants p JOIN events e ON p.event_id=e.id
        WHERE p.game_id=g.id AND e.published AND e.kind='event'
    );

CREATE FUNCTION detach_community_submission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.game_id IS NOT NULL AND (TG_OP = 'DELETE' OR OLD.game_id IS DISTINCT FROM NEW.game_id) THEN
        UPDATE games SET status='draft' WHERE id=OLD.game_id AND event_only AND status='published';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER event_detach AFTER DELETE OR UPDATE OF game_id ON event_participants
    FOR EACH ROW EXECUTE FUNCTION detach_community_submission();

-- Exclude activity-only games from GitHub publication as well as public feeds.
CREATE OR REPLACE VIEW github_release_sources AS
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
WHERE NOT g.event_only AND u.github_id IS NOT NULL AND g.status = 'published' AND g.bundle_id IS NOT NULL
    AND g.space_tags = ARRAY['normal']::text[];

CREATE TABLE event_assets (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id UUID REFERENCES events(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    media_type TEXT NOT NULL,
    is_banner BOOLEAN NOT NULL,
    content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 10485760)
);
CREATE INDEX event_assets_event ON event_assets(event_id);
