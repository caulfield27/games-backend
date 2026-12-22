-- Math trainer: a score game with one board per section (variant).
-- score_results gets a variant column ('' for tetris/flappy).

ALTER TABLE game_sessions DROP CONSTRAINT IF EXISTS game_sessions_game_check;
ALTER TABLE game_sessions ADD CONSTRAINT game_sessions_game_check
  CHECK (game IN ('tetris', 'flappy', 'minesweeper', 'memory', 'chess', 'battleship', 'math'));

ALTER TABLE score_results DROP CONSTRAINT IF EXISTS score_results_game_check;
ALTER TABLE score_results ADD CONSTRAINT score_results_game_check
  CHECK (game IN ('tetris', 'flappy', 'math'));

ALTER TABLE score_results ADD COLUMN variant TEXT NOT NULL DEFAULT '';
ALTER TABLE score_results ADD CONSTRAINT score_results_variant CHECK (
  (game = 'math' AND variant IN ('arithmetic', 'equations', 'fractions', 'logic'))
  OR (game <> 'math' AND variant = '')
);

DROP INDEX IF EXISTS score_results_game_created_idx;
CREATE INDEX score_results_game_created_idx ON score_results (game, variant, created_at);
