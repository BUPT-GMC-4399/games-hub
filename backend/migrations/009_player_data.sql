CREATE TABLE game_saves (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('save', 'custom')),
    slot TEXT NOT NULL CHECK (char_length(slot) BETWEEN 1 AND 64),
    data JSON NOT NULL CHECK (octet_length(data::text) <= 262144),
    version UUID NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, game_id, kind, slot)
);
CREATE INDEX idx_game_saves_game ON game_saves(game_id);

CREATE TABLE play_history (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    plays BIGINT NOT NULL DEFAULT 1,
    last_played_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, game_id)
);
CREATE INDEX idx_play_history_recent ON play_history(user_id, last_played_at DESC, game_id);
CREATE INDEX idx_play_history_game ON play_history(game_id);
