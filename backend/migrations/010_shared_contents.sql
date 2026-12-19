-- Public entries are scoped to a game, not a particular version of its bundle.
-- Use JSON to preserve the compact encoding used for deduplication and limits.
CREATE TABLE shared_contents (
    id UUID PRIMARY KEY,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('deck', 'replay')),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
    data JSON NOT NULL CHECK (json_typeof(data) = 'object'),
    content_hash BYTEA NOT NULL CHECK (octet_length(content_hash) = 32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (octet_length(data::text) <= CASE category WHEN 'deck' THEN 131072 ELSE 1048576 END),
    UNIQUE (game_id, user_id, category, content_hash)
);

CREATE INDEX idx_shared_contents_recent ON shared_contents (game_id, category, created_at DESC, id DESC);

-- Written only when a game explicitly requests a replay receipt. No room,
-- story, recording or other game data is needed to retain this proof.
CREATE TABLE replay_participation (
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    player_id UUID NOT NULL,
    sequence_no BIGINT GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (game_id, user_id, player_id)
);
