CREATE TABLE game_runtime_logs (
    id BIGSERIAL PRIMARY KEY,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    bundle_id UUID NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 240),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_game_runtime_logs_game ON game_runtime_logs (game_id, id DESC);
