ALTER TABLE users
    ALTER COLUMN password_hash DROP NOT NULL,
    ADD COLUMN avatar_png BYTEA,
    ADD COLUMN avatar_version UUID;

ALTER TABLE sessions
    ADD COLUMN github_password_verified_id BIGINT,
    ADD COLUMN github_password_verified_until TIMESTAMPTZ;
