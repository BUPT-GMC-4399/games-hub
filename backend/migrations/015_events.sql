CREATE TABLE events (
    id UUID PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('game_jam', 'event')),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    theme TEXT NOT NULL DEFAULT '' CHECK (char_length(theme) <= 120),
    description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 5000),
    rules TEXT NOT NULL DEFAULT '' CHECK (char_length(rules) <= 5000),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (ends_at > starts_at)
);

-- Each participant can submit one game. Removing the game keeps their registration.
CREATE TABLE event_participants (
    event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    game_id UUID REFERENCES games(id) ON DELETE SET NULL,
    PRIMARY KEY (event_id, user_id),
    UNIQUE (event_id, game_id)
);

CREATE INDEX idx_event_participants_game ON event_participants(game_id) WHERE game_id IS NOT NULL;
CREATE INDEX idx_event_participants_user ON event_participants(user_id);
