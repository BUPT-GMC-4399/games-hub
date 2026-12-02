ALTER TABLE games
    ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published')),
    ADD COLUMN bundle_id UUID,
    ALTER COLUMN kind DROP NOT NULL,
    ALTER COLUMN entry_file DROP NOT NULL;

UPDATE games SET bundle_id = id;

ALTER TABLE games ADD CONSTRAINT games_bundle_required CHECK (
    (bundle_id IS NULL AND kind IS NULL AND entry_file IS NULL AND status = 'draft')
    OR (bundle_id IS NOT NULL AND kind IS NOT NULL AND entry_file IS NOT NULL)
);

CREATE UNIQUE INDEX idx_games_bundle ON games(bundle_id);
CREATE INDEX idx_games_cover ON games(cover_file) WHERE cover_file IS NOT NULL;
