DELETE FROM leaderboard_best WHERE game = 'math';
DELETE FROM score_results WHERE game = 'math';
DELETE FROM game_sessions WHERE game = 'math';

DROP INDEX IF EXISTS score_results_game_created_idx;
ALTER TABLE score_results DROP CONSTRAINT IF EXISTS score_results_variant;
ALTER TABLE score_results DROP COLUMN IF EXISTS variant;
CREATE INDEX score_results_game_created_idx ON score_results (game, created_at);

ALTER TABLE score_results DROP CONSTRAINT IF EXISTS score_results_game_check;
ALTER TABLE score_results ADD CONSTRAINT score_results_game_check
  CHECK (game IN ('tetris', 'flappy'));

ALTER TABLE game_sessions DROP CONSTRAINT IF EXISTS game_sessions_game_check;
ALTER TABLE game_sessions ADD CONSTRAINT game_sessions_game_check
  CHECK (game IN ('tetris', 'flappy', 'minesweeper', 'memory', 'chess', 'battleship'));
