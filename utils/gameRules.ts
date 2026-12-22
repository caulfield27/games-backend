import {
  FieldErrors,
  GameId,
  GameKind,
  GameResult,
} from "../types/results";

// Server-side knowledge about every game: what kind of result it produces,
// which boards (variants) exist, how boards are sorted and what is plausible.
// The numbers mirror the game code in games-angular; keep them in sync.

interface GameRule {
  kind: GameKind;
  variants: string[];
  /** "desc": bigger value is better, "asc": smaller is better. */
  order: "asc" | "desc";
}

export const GAME_RULES: Record<GameId, GameRule> = {
  tetris: { kind: "score", variants: [""], order: "desc" },
  flappy: { kind: "score", variants: [""], order: "desc" },
  minesweeper: { kind: "timed", variants: ["easy", "medium", "hard"], order: "asc" },
  memory: { kind: "timed", variants: ["easy", "medium", "hard", "gigachad"], order: "asc" },
  chess: { kind: "match", variants: ["bot", "online"], order: "desc" },
  battleship: { kind: "match", variants: ["online"], order: "desc" },
  math: { kind: "score", variants: ["arithmetic", "equations", "fractions", "logic"], order: "desc" },
};

/** Minesweeper: each used hint adds this to the ranked time. */
export const HINT_PENALTY_MS = 15_000;

/** Longest play-through we accept (and the lifetime of a game session). */
export const MAX_DURATION_MS = 4 * 60 * 60 * 1000;
/** Allowed difference between client-measured time and server wall clock. */
export const CLOCK_TOLERANCE_MS = 5_000;

const MINESWEEPER_HINTS: Record<string, number> = { easy: 1, medium: 3, hard: 5 };
const MINESWEEPER_MAX_MS = 999_000;
const MEMORY_LIMIT_MS: Record<string, number> = {
  easy: 60_000,
  medium: 60_000,
  hard: 105_000,
  gigachad: 120_000,
};
const MEMORY_PAIRS: Record<string, number> = { easy: 5, medium: 8, hard: 10, gigachad: 16 };
/** Two clicks per pair, a human cannot do it faster than this per pair. */
const MEMORY_MIN_MS_PER_PAIR = 600;
const TETRIS_MAX_SCORE = 10_000_000;
/** Lines are cleared no faster than this on average. */
const TETRIS_MIN_MS_PER_LINE = 500;
const FLAPPY_MAX_SCORE = 100_000;
/** Pipes are ~1.4 s apart at 130 px/s; 1 s per pipe leaves headroom. */
const FLAPPY_MIN_MS_PER_PIPE = 1_000;
/** Math trainer: at most 90 points per answer (10 × level 3 × combo 3), always a multiple of 5. */
const MATH_MAX_SCORE = 1_000_000;
/** A correct answer takes a player at least ~0.5 s: ≤ 180 points per second. */
const MATH_MAX_POINTS_PER_SEC = 180;
const MIN_WIN_MS: Record<string, number> = { chess: 4_000, battleship: 10_000 };

export function isGameId(value: unknown): value is GameId {
  return typeof value === "string" && value in GAME_RULES;
}

function isInt(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

export function validateGameAndVariant(
  body: any,
  errors: FieldErrors,
): { game: GameId; variant: string } | null {
  const game = body?.game;
  if (!isGameId(game)) {
    errors.game = "Неизвестная игра";
    return null;
  }
  const variant = body.variant ?? "";
  if (typeof variant !== "string" || !GAME_RULES[game].variants.includes(variant)) {
    errors.variant = "Неизвестный режим или уровень";
    return null;
  }
  return { game, variant };
}

/**
 * Format check (types and ranges). Returns the normalised result or the
 * per-field errors; plausibility is checked separately.
 */
export function parseResult(body: any): { result?: GameResult; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const target = validateGameAndVariant(body, errors);
  if (!isInt(body?.durationMs, 0, MAX_DURATION_MS)) {
    errors.durationMs = "Длительность должна быть целым числом миллисекунд";
  }
  if (!target) {
    return { errors };
  }

  const { game, variant } = target;
  const durationMs = body.durationMs as number;
  const kind = GAME_RULES[game].kind;

  if (kind === "score") {
    const maxScore =
      game === "tetris" ? TETRIS_MAX_SCORE : game === "math" ? MATH_MAX_SCORE : FLAPPY_MAX_SCORE;
    if (!isInt(body.score, 0, maxScore)) {
      errors.score = "Неверное количество очков";
    }
    let lines: number | null = null;
    let level: number | null = null;
    if (game === "tetris") {
      if (!isInt(body.lines, 0, 1_000_000)) errors.lines = "Неверное количество линий";
      if (!isInt(body.level, 1, 10_000)) errors.level = "Неверный уровень";
      lines = body.lines;
      level = body.level;
    }
    if (Object.keys(errors).length) return { errors };
    return { result: { kind, game, variant, durationMs, score: body.score, lines, level }, errors };
  }

  if (kind === "timed") {
    if (body.outcome !== "win" && body.outcome !== "loss") {
      errors.outcome = "Исход должен быть win или loss";
    }
    let timeMs: number | null = null;
    if (body.outcome === "win") {
      if (!isInt(body.timeMs, 0, MAX_DURATION_MS)) errors.timeMs = "Неверное время";
      timeMs = body.timeMs;
    }
    let hintsUsed: number | null = null;
    if (game === "minesweeper") {
      if (!isInt(body.hintsUsed, 0, 100)) errors.hintsUsed = "Неверное число подсказок";
      hintsUsed = body.hintsUsed;
    }
    if (Object.keys(errors).length) return { errors };
    return { result: { kind, game, variant, durationMs, outcome: body.outcome, timeMs, hintsUsed }, errors };
  }

  if (!["win", "loss", "draw"].includes(body.outcome) || (game === "battleship" && body.outcome === "draw")) {
    errors.outcome = "Недопустимый исход партии";
  }
  if (Object.keys(errors).length) return { errors };
  return { result: { kind, game, variant, durationMs, outcome: body.outcome }, errors };
}

/**
 * Rejects results that are impossible under the game's own rules.
 * `elapsedMs` is real time since the server issued the session.
 */
export function checkPlausibility(result: GameResult, elapsedMs: number): FieldErrors {
  const errors: FieldErrors = {};

  if (result.durationMs > elapsedMs + CLOCK_TOLERANCE_MS) {
    errors.durationMs = "Игра длилась дольше, чем открыта сессия";
  }

  if (result.kind === "score" && result.game === "tetris") {
    const lines = result.lines ?? 0;
    const level = result.level ?? 1;
    // Level goes up after 11 cleared lines (linesPerLevel > 10).
    if (level > 1 + Math.floor(lines / 11)) {
      errors.level = "Уровень не соответствует числу линий";
    }
    // Every clear is 100/300/500/800 × level, i.e. ≤ 200 per line × level.
    if (result.score % 100 !== 0 || result.score > 200 * lines * level) {
      errors.score = "Счёт не соответствует числу линий";
    }
    if (lines * TETRIS_MIN_MS_PER_LINE > result.durationMs + CLOCK_TOLERANCE_MS) {
      errors.lines = "Слишком много линий за такое время";
    }
  }

  if (result.kind === "score" && result.game === "flappy") {
    if (result.score * FLAPPY_MIN_MS_PER_PIPE > result.durationMs + CLOCK_TOLERANCE_MS) {
      errors.score = "Слишком много очков за такое время";
    }
  }

  if (result.kind === "score" && result.game === "math") {
    if (result.score % 5 !== 0) {
      errors.score = "Неверное количество очков";
    } else if (result.score > ((result.durationMs + CLOCK_TOLERANCE_MS) / 1000) * MATH_MAX_POINTS_PER_SEC) {
      errors.score = "Слишком много очков за такое время";
    }
  }

  if (result.kind === "timed" && result.outcome === "win" && result.timeMs !== null) {
    if (result.timeMs > result.durationMs + CLOCK_TOLERANCE_MS) {
      errors.timeMs = "Время больше длительности игры";
    }
    if (result.game === "minesweeper") {
      if (result.timeMs < 1_000 || result.timeMs > MINESWEEPER_MAX_MS) {
        errors.timeMs = "Время вне допустимого диапазона";
      }
      if ((result.hintsUsed ?? 0) > MINESWEEPER_HINTS[result.variant]) {
        errors.hintsUsed = "Подсказок больше, чем даёт уровень";
      }
    }
    if (result.game === "memory") {
      const min = MEMORY_PAIRS[result.variant] * MEMORY_MIN_MS_PER_PAIR;
      if (result.timeMs < min || result.timeMs > MEMORY_LIMIT_MS[result.variant]) {
        errors.timeMs = "Время вне допустимого диапазона";
      }
    }
  }

  if (result.kind === "match" && result.outcome === "win") {
    if (result.durationMs < MIN_WIN_MS[result.game]) {
      errors.durationMs = "Слишком быстрая победа";
    }
  }

  return errors;
}

/** Value stored in leaderboard_best for score/timed results (null: no board entry). */
export function boardValue(result: GameResult): number | null {
  if (result.kind === "score") return result.score;
  if (result.kind === "timed") {
    if (result.outcome !== "win" || result.timeMs === null) return null;
    return result.timeMs + (result.hintsUsed ?? 0) * HINT_PENALTY_MS;
  }
  return null;
}
