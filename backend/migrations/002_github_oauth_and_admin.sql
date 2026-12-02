ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS github_id BIGINT UNIQUE,
    ADD COLUMN IF NOT EXISTS github_login TEXT;

CREATE TABLE IF NOT EXISTS site_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    github_oauth_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    github_allow_registration BOOLEAN NOT NULL DEFAULT TRUE,
    github_client_id TEXT NOT NULL DEFAULT '',
    github_client_secret TEXT NOT NULL DEFAULT '',
    github_callback_url TEXT NOT NULL DEFAULT '',
    github_allowed_org TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO site_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
