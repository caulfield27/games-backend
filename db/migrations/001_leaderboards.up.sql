-- One play-through started by an authorised user. A result is accepted only
-- with an unused session of the same user/game/variant (see results model).
CREATE TABLE game_sessions (
  id         UUID PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  game       TEXT NOT NULL CHECK (game IN ('tetris', 'flappy', 'minesweeper', 'memory', 'chess', 'battleship')),
  variant    TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ
);
CREATE INDEX game_sessions_user_started_idx ON game_sessions (user_id, started_at);

-- Score games: higher is better.
CREATE TABLE score_results (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  game        TEXT NOT NULL CHECK (game IN ('tetris', 'flappy')),
  score       INTEGER NOT NULL CHECK (score >= 0),
  lines       INTEGER CHECK (lines >= 0),
  level       INTEGER CHECK (level >= 1),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- lines/level exist only in tetris and are required there
  CONSTRAINT score_results_tetris_fields CHECK (
    (game = 'tetris' AND lines IS NOT NULL AND level IS NOT NULL)
    OR (game <> 'tetris' AND lines IS NULL AND level IS NULL)
  )
);
CREATE INDEX score_results_game_created_idx ON score_results (game, created_at);
CREATE INDEX score_results_user_game_idx ON score_results (user_id, game, created_at);

-- Timed games: a win has a time (lower is better), a loss has none.
CREATE TABLE timed_results (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  game       TEXT NOT NULL,
  variant    TEXT NOT NULL,
  outcome    TEXT NOT NULL CHECK (outcome IN ('win', 'loss')),
  time_ms    INTEGER CHECK (time_ms >= 0),
  hints_used SMALLINT CHECK (hints_used >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT timed_results_game_variant CHECK (
    (game = 'minesweeper' AND variant IN ('easy', 'medium', 'hard'))
    OR (game = 'memory' AND variant IN ('easy', 'medium', 'hard', 'gigachad'))
  ),
  CONSTRAINT timed_results_time_only_on_win CHECK ((outcome = 'win') = (time_ms IS NOT NULL)),
  -- hints exist only in minesweeper and are required there
  CONSTRAINT timed_results_hints CHECK ((game = 'minesweeper') = (hints_used IS NOT NULL))
);
CREATE INDEX timed_results_game_variant_created_idx ON timed_results (game, variant, created_at);
CREATE INDEX timed_results_user_game_idx ON timed_results (user_id, game, created_at);

-- Match games: outcome only.
CREATE TABLE match_results (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  game        TEXT NOT NULL,
  variant     TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('win', 'loss', 'draw')),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT match_results_game_variant CHECK (
    (game = 'chess' AND variant IN ('bot', 'online'))
    OR (game = 'battleship' AND variant = 'online' AND outcome <> 'draw')
  )
);
CREATE INDEX match_results_game_variant_created_idx ON match_results (game, variant, created_at);
CREATE INDEX match_results_user_game_idx ON match_results (user_id, game, created_at);

-- One best value per user per board. `value` is the board metric:
-- score (tetris, flappy), ranked time in ms incl. hint penalty (minesweeper),
-- time in ms (memory), number of wins (chess, battleship).
-- Sort direction per game lives in code (models/results).
CREATE TABLE leaderboard_best (
  game        TEXT NOT NULL,
  variant     TEXT NOT NULL DEFAULT '',
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  value       INTEGER NOT NULL CHECK (value >= 0),
  achieved_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (game, variant, user_id)
);
-- Top-N and "my rank" both scan this index in either direction.
CREATE INDEX leaderboard_best_rank_idx ON leaderboard_best (game, variant, value, achieved_at);
