export type GameKind = "score" | "timed" | "match";

export type GameId =
  | "tetris"
  | "flappy"
  | "minesweeper"
  | "memory"
  | "chess"
  | "battleship"
  | "math";

export type TimedOutcome = "win" | "loss";
export type MatchOutcome = "win" | "loss" | "draw";

interface ResultBase {
  game: GameId;
  variant: string;
  durationMs: number;
}

export interface ScoreResult extends ResultBase {
  kind: "score";
  score: number;
  lines: number | null;
  level: number | null;
}

export interface TimedResult extends ResultBase {
  kind: "timed";
  outcome: TimedOutcome;
  timeMs: number | null;
  hintsUsed: number | null;
}

export interface MatchResult extends ResultBase {
  kind: "match";
  outcome: MatchOutcome;
}

/** A submitted result after validation. */
export type GameResult = ScoreResult | TimedResult | MatchResult;

export type FieldErrors = Record<string, string>;
