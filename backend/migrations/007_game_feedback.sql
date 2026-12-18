CREATE TABLE game_feedback (
    id UUID PRIMARY KEY,
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('suggestion', 'bug')),
    description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 2000),
    screenshot_png BYTEA,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((kind = 'bug') = (screenshot_png IS NOT NULL)),
    CHECK (octet_length(screenshot_png) <= 4194304)
);

CREATE INDEX idx_game_feedback_game ON game_feedback (game_id, created_at DESC, id DESC);
CREATE INDEX idx_game_feedback_user ON game_feedback (user_id, created_at DESC);
