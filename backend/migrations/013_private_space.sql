ALTER TABLE site_settings
    ADD COLUMN IF NOT EXISTS github_private_space_org TEXT NOT NULL DEFAULT 'BUPT-GMC-4399';

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS github_org_member BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS github_org_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS github_org_checked_at TIMESTAMPTZ;

ALTER TABLE games
    ADD COLUMN IF NOT EXISTS space_tags TEXT[] NOT NULL DEFAULT ARRAY['normal']::TEXT[];

UPDATE games
SET space_tags = ARRAY['normal']::TEXT[]
WHERE space_tags IS NULL OR cardinality(space_tags) = 0;

ALTER TABLE games
    DROP CONSTRAINT IF EXISTS games_space_tags_valid;

ALTER TABLE games
    ADD CONSTRAINT games_space_tags_valid CHECK (
        cardinality(space_tags) > 0
        AND space_tags <@ ARRAY['normal', 'restricted', 'nsfw']::TEXT[]
        AND (
            space_tags = ARRAY['normal']::TEXT[]
            OR NOT ('normal' = ANY(space_tags))
        )
    );

CREATE INDEX IF NOT EXISTS idx_games_space_tags ON games USING GIN (space_tags);
