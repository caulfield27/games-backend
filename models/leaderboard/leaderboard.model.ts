import { pool } from "../../db";
import { GameId } from "../../types/results";
import { GAME_RULES, HINT_PENALTY_MS } from "../../utils/gameRules";

export type Period = "all" | "week";

const WEEK = `now() - interval '7 days'`;

/**
 * SQL (CTE body) of one board: a row per user with
 * user_id, value, achieved_at, d1, d2 (kind-specific details).
 * Only whitelisted identifiers are interpolated; $1 = game, $2 = variant.
 */
function boardSql(game: GameId, period: Period): string {
  const { kind, order } = GAME_RULES[game];
  const dir = order === "desc" ? "DESC" : "ASC";

  if (kind === "score") {
    if (period === "all") {
      return `
        SELECT b.user_id, b.value, b.achieved_at, d.lines AS d1, d.level AS d2
          FROM leaderboard_best b
          LEFT JOIN LATERAL (
            SELECT r.lines, r.level FROM score_results r
             WHERE r.user_id = b.user_id AND r.game = b.game AND r.variant = b.variant
               AND r.score = b.value
             ORDER BY r.created_at LIMIT 1) d ON true
         WHERE b.game = $1 AND b.variant = $2`;
    }
    return `
      SELECT DISTINCT ON (r.user_id) r.user_id, r.score AS value,
             r.created_at AS achieved_at, r.lines AS d1, r.level AS d2
        FROM score_results r
       WHERE r.game = $1 AND r.variant = $2 AND r.created_at >= ${WEEK}
       ORDER BY r.user_id, r.score ${dir}, r.created_at`;
  }

  if (kind === "timed") {
    const ranked = `r.time_ms + COALESCE(r.hints_used, 0) * ${HINT_PENALTY_MS}`;
    if (period === "all") {
      return `
        SELECT b.user_id, b.value, b.achieved_at, d.time_ms AS d1, d.hints_used AS d2
          FROM leaderboard_best b
          LEFT JOIN LATERAL (
            SELECT r.time_ms, r.hints_used FROM timed_results r
             WHERE r.user_id = b.user_id AND r.game = b.game AND r.variant = b.variant
               AND r.outcome = 'win' AND ${ranked} = b.value
             ORDER BY r.created_at LIMIT 1) d ON true
         WHERE b.game = $1 AND b.variant = $2`;
    }
    return `
      SELECT DISTINCT ON (r.user_id) r.user_id, ${ranked} AS value,
             r.created_at AS achieved_at, r.time_ms AS d1, r.hints_used AS d2
        FROM timed_results r
       WHERE r.game = $1 AND r.variant = $2 AND r.outcome = 'win'
         AND r.created_at >= ${WEEK}
       ORDER BY r.user_id, ${ranked} ${dir}, r.created_at`;
  }

  // match: value = wins, d1 = games played, d2 = draws (same period)
  const since = period === "week" ? `AND r.created_at >= ${WEEK}` : "";
  return `
    SELECT r.user_id,
           count(*) FILTER (WHERE r.outcome = 'win')::int AS value,
           max(r.created_at) FILTER (WHERE r.outcome = 'win') AS achieved_at,
           count(*)::int AS d1,
           count(*) FILTER (WHERE r.outcome = 'draw')::int AS d2
      FROM match_results r
     WHERE r.game = $1 AND r.variant = $2 ${since}
     GROUP BY r.user_id
    HAVING count(*) FILTER (WHERE r.outcome = 'win') > 0`;
}

function rankedSql(game: GameId, period: Period): string {
  const dir = GAME_RULES[game].order === "desc" ? "DESC" : "ASC";
  return `
    WITH board AS (${boardSql(game, period)}),
    ranked AS (
      SELECT board.*,
             ROW_NUMBER() OVER (ORDER BY value ${dir}, achieved_at, user_id)::int AS rank,
             COUNT(*) OVER ()::int AS total
        FROM board)
    SELECT ranked.*, u.username, u.avatar
      FROM ranked JOIN users u ON u.id = ranked.user_id`;
}

function details(game: GameId, row: any) {
  const kind = GAME_RULES[game].kind;
  if (kind === "score") {
    return game === "tetris" ? { lines: row.d1, level: row.d2 } : null;
  }
  if (kind === "timed") {
    return game === "minesweeper"
      ? { timeMs: row.d1, hintsUsed: row.d2 }
      : { timeMs: row.d1 };
  }
  const games = row.d1 as number;
  return {
    games,
    draws: row.d2 as number,
    losses: games - row.value - row.d2,
    winRate: games ? Math.round((row.value / games) * 1000) / 10 : 0,
  };
}

function toEntry(game: GameId, row: any, meId: number | null) {
  return {
    rank: row.rank as number,
    username: row.username as string,
    avatar: row.avatar as string | null,
    value: row.value as number,
    achievedAt: row.achieved_at as Date,
    isMe: meId !== null && row.user_id === meId,
    details: details(game, row),
  };
}

export async function selectLeaderboard(
  game: GameId,
  variant: string,
  period: Period,
  limit: number,
  offset: number,
  meId: number | null,
) {
  const result = await pool.query(
    `${rankedSql(game, period)} ORDER BY rank LIMIT $3 OFFSET $4`,
    [game, variant, limit, offset],
  );
  let total = result.rows[0]?.total ?? 0;
  if (!result.rowCount && offset > 0) {
    // Page past the end: still report how many entries exist.
    const count = await pool.query(
      `SELECT count(*)::int AS total FROM (${boardSql(game, period)}) board`,
      [game, variant],
    );
    total = count.rows[0].total;
  }
  return {
    entries: result.rows.map((row) => toEntry(game, row, meId)),
    total: total as number,
  };
}

export async function selectMyPosition(
  game: GameId,
  variant: string,
  period: Period,
  userId: number,
) {
  const result = await pool.query(
    `SELECT * FROM (${rankedSql(game, period)}) me WHERE me.user_id = $3`,
    [game, variant, userId],
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  return { ...toEntry(game, row, userId), total: row.total as number };
}

function round(value: number | null) {
  return value === null ? null : Math.round(Number(value));
}

function streaks(outcomes: string[]) {
  // outcomes are oldest → newest
  let best = 0;
  let run = 0;
  for (const outcome of outcomes) {
    run = outcome === "win" ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return { currentStreak: run, bestStreak: best };
}

export async function selectMyStats(game: GameId, userId: number) {
  const { kind, variants } = GAME_RULES[game];

  if (kind === "score") {
    const summary = await pool.query(
      `SELECT count(*)::int AS games, max(score) AS best, avg(score) AS average,
              max(lines) AS best_lines, max(level) AS max_level,
              sum(duration_ms)::bigint AS total_ms, max(created_at) AS last_played
         FROM score_results WHERE user_id = $1 AND game = $2`,
      [userId, game],
    );
    const recent = await pool.query(
      `SELECT score, variant, lines, level, duration_ms, created_at FROM score_results
        WHERE user_id = $1 AND game = $2 ORDER BY created_at DESC LIMIT 10`,
      [userId, game],
    );
    const s = summary.rows[0];
    return {
      kind,
      gamesPlayed: s.games as number,
      best: s.best as number | null,
      average: round(s.average),
      ...(game === "tetris" ? { bestLines: s.best_lines, maxLevel: s.max_level } : {}),
      totalPlayMs: s.total_ms === null ? 0 : Number(s.total_ms),
      lastPlayedAt: s.last_played as Date | null,
      recent: recent.rows.map((r) => ({
        score: r.score,
        ...(game === "tetris" ? { lines: r.lines, level: r.level } : {}),
        ...(game === "math" ? { variant: r.variant } : {}),
        durationMs: r.duration_ms,
        playedAt: r.created_at,
      })),
    };
  }

  if (kind === "timed") {
    const ranked = `time_ms + COALESCE(hints_used, 0) * ${HINT_PENALTY_MS}`;
    const summary = await pool.query(
      `SELECT variant,
              count(*)::int AS games,
              count(*) FILTER (WHERE outcome = 'win')::int AS wins,
              min(time_ms) AS best_time, avg(time_ms) AS avg_time,
              min(${ranked}) AS best_ranked,
              COALESCE(sum(hints_used), 0)::int AS hints
         FROM timed_results WHERE user_id = $1 AND game = $2
        GROUP BY variant`,
      [userId, game],
    );
    const recent = await pool.query(
      `SELECT variant, outcome, time_ms, hints_used, created_at FROM timed_results
        WHERE user_id = $1 AND game = $2 ORDER BY created_at DESC LIMIT 10`,
      [userId, game],
    );
    const byVariant = new Map(summary.rows.map((r) => [r.variant, r]));
    return {
      kind,
      gamesPlayed: summary.rows.reduce((sum, r) => sum + r.games, 0),
      byVariant: variants.map((variant) => {
        const r = byVariant.get(variant);
        const games = r?.games ?? 0;
        const wins = r?.wins ?? 0;
        return {
          variant,
          gamesPlayed: games,
          wins,
          losses: games - wins,
          winRate: games ? Math.round((wins / games) * 1000) / 10 : 0,
          bestTimeMs: r?.best_time ?? null,
          averageTimeMs: round(r?.avg_time ?? null),
          ...(game === "minesweeper"
            ? { bestRankedMs: r?.best_ranked ?? null, hintsUsed: r?.hints ?? 0 }
            : {}),
        };
      }),
      recent: recent.rows.map((r) => ({
        variant: r.variant,
        outcome: r.outcome,
        timeMs: r.time_ms,
        ...(game === "minesweeper" ? { hintsUsed: r.hints_used } : {}),
        playedAt: r.created_at,
      })),
    };
  }

  const rows = await pool.query(
    `SELECT variant, outcome, duration_ms, created_at FROM match_results
      WHERE user_id = $1 AND game = $2 ORDER BY created_at`,
    [userId, game],
  );
  return {
    kind,
    gamesPlayed: rows.rowCount ?? 0,
    byVariant: variants.map((variant) => {
      const own = rows.rows.filter((r) => r.variant === variant);
      const count = (o: string) => own.filter((r) => r.outcome === o).length;
      const wins = count("win");
      return {
        variant,
        gamesPlayed: own.length,
        wins,
        losses: count("loss"),
        draws: count("draw"),
        winRate: own.length ? Math.round((wins / own.length) * 1000) / 10 : 0,
        ...streaks(own.map((r) => r.outcome)),
      };
    }),
    recent: rows.rows
      .slice(-10)
      .reverse()
      .map((r) => ({
        variant: r.variant,
        outcome: r.outcome,
        durationMs: r.duration_ms,
        playedAt: r.created_at,
      })),
  };
}
