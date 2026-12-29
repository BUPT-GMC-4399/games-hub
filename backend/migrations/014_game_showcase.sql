-- Secondary files live outside the playable bundle and survive a web rollback.
ALTER TABLE games ADD COLUMN showcase jsonb NOT NULL DEFAULT '{}'::jsonb;
