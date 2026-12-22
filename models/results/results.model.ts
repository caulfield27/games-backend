import { PoolClient } from "pg";
import { v4 as uuidv4 } from "uuid";
import { pool } from "../../db";
import { CustomError } from "../../types/globals";
import { GameId, GameResult } from "../../types/results";
import {
  boardValue,
  checkPlausibility,
  GAME_RULES,
  MAX_DURATION_MS,
} from "../../utils/gameRules";

function httpError(status: number, message: string, errors?: Record<string, string>) {
  const error: CustomError = new Error(message);
  error.status = status;
  if (errors) error.errors = errors;
  return error;
}

export async function createSession(userId: number, game: GameId, variant: string) {
  const id = uuidv4();
  // Drop this user's sessions that can no longer be used.
  await pool.query(
    `DELETE FROM game_sessions
      WHERE user_id = $1 AND started_at < now() - ($2 || ' milliseconds')::interval`,
    [userId, MAX_DURATION_MS],
  );
  const result = await pool.query(
    `INSERT INTO game_sessions (id, user_id, game, variant)
     VALUES ($1, $2, $3, $4)
     RETURNING id, started_at`,
    [id, userId, game, variant],
  );
  return { sessionId: result.rows[0].id as string, startedAt: result.rows[0].started_at as Date };
}

/** 1-based position of a value on a board (ties: who got it first ranks higher). */
export async function rankOnBoard(
  db: Pick<PoolClient, "query">,
  game: GameId,
  variant: string,
  value: number,
  achievedAt: Date,
): Promise<number> {
  const better = GAME_RULES[game].order === "desc" ? ">" : "<";
  const result = await db.query(
    `SELECT count(*)::int AS ahead FROM leaderboard_best
      WHERE game = $1 AND variant = $2
        AND (value ${better} $3 OR (value = $3 AND achieved_at < $4))`,
    [game, variant, value, achievedAt],
  );
  return result.rows[0].ahead + 1;
}

async function insertHistory(client: PoolClient, userId: number, result: GameResult) {
  if (result.kind === "score") {
    await client.query(
      `INSERT INTO score_results (user_id, game, variant, score, lines, level, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, result.game, result.variant, result.score, result.lines, result.level, result.durationMs],
    );
  } else if (result.kind === "timed") {
    await client.query(
      `INSERT INTO timed_results (user_id, game, variant, outcome, time_ms, hints_used)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, result.game, result.variant, result.outcome, result.timeMs, result.hintsUsed],
    );
  } else {
    await client.query(
      `INSERT INTO match_results (user_id, game, variant, outcome, duration_ms)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, result.game, result.variant, result.outcome, result.durationMs],
    );
  }
}

/**
 * Updates the user's board entry. Returns the entry after the update and
 * whether it changed (a new personal best, or one more win in match games).
 */
async function updateBest(client: PoolClient, userId: number, result: GameResult) {
  const { game, variant } = result;

  if (result.kind === "match") {
    if (result.outcome !== "win") return null;
    const row = await client.query(
      `INSERT INTO leaderboard_best (game, variant, user_id, value, achieved_at)
       VALUES ($1, $2, $3, 1, now())
       ON CONFLICT (game, variant, user_id)
       DO UPDATE SET value = leaderboard_best.value + 1, achieved_at = now()
       RETURNING value, achieved_at`,
      [game, variant, userId],
    );
    return { ...row.rows[0], improved: true };
  }

  const value = boardValue(result);
  if (value === null) return null;

  const better = GAME_RULES[game].order === "desc" ? ">" : "<";
  const upsert = await client.query(
    `INSERT INTO leaderboard_best (game, variant, user_id, value, achieved_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (game, variant, user_id)
     DO UPDATE SET value = EXCLUDED.value, achieved_at = EXCLUDED.achieved_at
       WHERE EXCLUDED.value ${better} leaderboard_best.value
     RETURNING value, achieved_at`,
    [game, variant, userId, value],
  );
  if (upsert.rowCount) {
    return { ...upsert.rows[0], improved: true };
  }
  const current = await client.query(
    `SELECT value, achieved_at FROM leaderboard_best
      WHERE game = $1 AND variant = $2 AND user_id = $3`,
    [game, variant, userId],
  );
  return { ...current.rows[0], improved: false };
}

export async function submitResult(userId: number, sessionId: string, result: GameResult) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Consume the session first: it is burnt even if the result is rejected
    // below, so implausible numbers cannot be retried with the same session.
    const session = await client.query(
      `UPDATE game_sessions SET used_at = now()
        WHERE id = $1 AND user_id = $2 AND used_at IS NULL
        RETURNING game, variant,
          (extract(epoch FROM now() - started_at) * 1000)::bigint AS elapsed_ms`,
      [sessionId, userId],
    );
    if (!session.rowCount) {
      throw httpError(422, "Игровая сессия не найдена или уже использована", {
        sessionId: "Сессия не найдена или уже использована",
      });
    }

    const { game, variant } = session.rows[0];
    const elapsedMs = Number(session.rows[0].elapsed_ms);
    let errors: Record<string, string> = {};
    if (game !== result.game || variant !== result.variant) {
      errors.sessionId = "Сессия открыта для другой игры или режима";
    } else if (elapsedMs > MAX_DURATION_MS) {
      errors.sessionId = "Сессия истекла";
    } else {
      errors = checkPlausibility(result, elapsedMs);
    }
    if (Object.keys(errors).length) {
      await client.query("COMMIT");
      throw httpError(422, "Результат не прошёл проверку", errors);
    }

    await insertHistory(client, userId, result);
    const best = await updateBest(client, userId, result);
    const rank = best
      ? await rankOnBoard(client, result.game, result.variant, best.value, best.achieved_at)
      : null;

    await client.query("COMMIT");
    return {
      isPersonalBest: best?.improved === true && result.kind !== "match",
      best: best ? { value: best.value as number, achievedAt: best.achieved_at as Date } : null,
      rank,
    };
  } catch (e) {
    // COMMIT above may already have run; ROLLBACK is then a harmless no-op.
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
