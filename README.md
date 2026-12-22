# games-backend

HTTP + WebSocket API for the games-angular app. Node.js, TypeScript (ts-node),
plain `http` server, PostgreSQL via `pg`.

## Setup

```bash
npm install
cp .env.example .env      # fill in CONNECTION_STRING and JWT_SECRET
npm run migrate:up        # create / update tables
npm start                 # http://localhost:3000 (PORT)
```

| Script | What it does |
|---|---|
| `npm start` | Starts the API and WebSocket server |
| `npm run migrate:up` | Applies all pending migrations from `db/migrations` |
| `npm run migrate:down` | Reverts the last applied migration (`npm run migrate:down -- 2` for two) |
| `npm run migrate:status` | Lists migrations and whether they are applied |

Environment variables are documented in [.env.example](.env.example).

## Migrations

Plain SQL files `db/migrations/NNN_name.up.sql` + `NNN_name.down.sql`, applied
in name order by `db/migrate.ts`; applied names are stored in
`schema_migrations`. Every migration runs in its own transaction.

`000_users` mirrors the pre-existing `users` table (`CREATE TABLE IF NOT EXISTS`)
so the chain also works on an empty database; its down migration is a no-op
on purpose, so a rollback never drops users.

## API conventions

- JSON in, JSON out. Success: `{ "data": ..., "meta"?: ... }`.
- Errors: `{ "message": "human readable", "errors"?: { "<field>": "reason" } }`.

| Status | Meaning |
|---|---|
| 400 | Malformed request (bad JSON, wrong types, unknown game/level) |
| 401 | Missing, invalid or expired token |
| 404 / 405 | Unknown path / method not supported on the path |
| 413 | Body larger than 16 KB |
| 422 | Well-formed but rejected result (impossible values, used/foreign/expired session) |
| 429 | Rate limit hit; see the `Retry-After` header (seconds) |
| 500 | Server error (details only in server logs) |

Authorisation: `Authorization: Bearer <token>`; the token comes from
`POST /api/login` and expires after `JWT_EXPIRES_IN` (default 7 days).

## Health

### `GET /api/health` (public)
Liveness and database reachability for load balancers and uptime monitors.
Runs `SELECT 1` with a 2 s timeout; responses carry `Cache-Control: no-store`.

```json
{ "data": { "status": "ok", "db": "ok", "uptimeSec": 3600, "timestamp": "2026-12-21T10:00:00.000Z" } }
```
Database down or slower than 2 s → `503 { "message": "База данных недоступна", "errors": { "db": "unavailable" } }`.

## Auth

### `POST /api/register`
`{ "username": "alice", "email": "a@example.com", "password": "secret" }` →
`201 { "message": "Пользователь успешно зарегистрирован" }`

### `POST /api/login`
`{ "username": "alice", "password": "secret" }` → `200 { "data": "<jwt>" }`

### `GET /api/me` (auth)
→ `200 { "data": { "id": 1, "username": "alice", "email": "...", "avatar": null, "iat": ..., "exp": ... } }`

## Leaderboards

### Games, boards and metrics

| `game` | `variant` (board) | Result kind | Board `value` | Better |
|---|---|---|---|---|
| `tetris` | `""` | score | score | higher |
| `flappy` | `""` | score | score (pipes) | higher |
| `minesweeper` | `easy` \| `medium` \| `hard` | timed | win time in ms **+ 15 000 ms per hint used** | lower |
| `memory` | `easy` \| `medium` \| `hard` \| `gigachad` | timed | win time in ms | lower |
| `chess` | `bot` \| `online` | match | number of wins | higher |
| `battleship` | `online` | match | number of wins | higher |
| `math` | `arithmetic` \| `equations` \| `fractions` \| `logic` | score | score (game modes of the math trainer) | higher |

Ties: whoever reached the value first ranks higher. Each user has exactly one
entry per board; the full history is kept separately for statistics.

### `POST /api/sessions` (auth)
Call when a play-through starts. A result is accepted only with an unused
session of the same user, game and variant, at most 4 h old.

`{ "game": "minesweeper", "variant": "hard" }` →
`201 { "data": { "sessionId": "uuid", "startedAt": "2026-12-16T09:00:00.000Z" } }`

Limit: 30 per minute per user.

### `POST /api/results` (auth)
Body by result kind (`durationMs` = how long the play-through took):

```jsonc
// score
{ "game": "tetris", "sessionId": "uuid", "score": 1200, "lines": 9, "level": 1, "durationMs": 95000 }
{ "game": "flappy", "sessionId": "uuid", "score": 17, "durationMs": 30000 }
{ "game": "math", "variant": "equations", "sessionId": "uuid", "score": 340, "durationMs": 120000 }
// timed (timeMs only for a win; hintsUsed only and always for minesweeper)
{ "game": "minesweeper", "variant": "hard", "sessionId": "uuid", "outcome": "win", "timeMs": 81000, "hintsUsed": 1, "durationMs": 81000 }
{ "game": "memory", "variant": "easy", "sessionId": "uuid", "outcome": "loss", "durationMs": 60000 }
// match (battleship: no draw)
{ "game": "chess", "variant": "bot", "sessionId": "uuid", "outcome": "draw", "durationMs": 420000 }
```

→ `201 { "data": { "isPersonalBest": true, "best": { "value": 1200, "achievedAt": "..." }, "rank": 4 } }`

`best`/`rank` are `null` when the result does not create a board entry
(a loss in timed or match games). For match games `isPersonalBest` is always
`false`; `best.value` is the new number of wins.

Limits: 10 per minute and 300 per day per user. The session is consumed even
when the result is rejected with 422, so a rejected result cannot be retried.

### `GET /api/leaderboard` (public)
Query: `game` (required), `variant` (required where the game has levels/modes),
`period=all|week` (default `all`), `limit` 1–50 (default 10), `offset` (default 0).
With a valid token the caller's row has `"isMe": true`. Limit: 120 per minute per IP.

```http
GET /api/leaderboard?game=minesweeper&variant=hard&period=week&limit=10&offset=0
```
```json
{
  "data": [
    { "rank": 1, "username": "alice", "avatar": null, "value": 40000,
      "achievedAt": "2026-12-15T10:00:00.000Z", "isMe": false,
      "details": { "timeMs": 40000, "hintsUsed": 0 } }
  ],
  "meta": { "game": "minesweeper", "variant": "hard", "period": "week",
            "order": "asc", "limit": 10, "offset": 0, "total": 2 }
}
```

`details` by game: tetris `{ lines, level }`, flappy `null`,
minesweeper `{ timeMs, hintsUsed }`, memory `{ timeMs }`,
chess/battleship `{ games, losses, draws, winRate }` (winRate in %, 1 decimal).

The `week` board ranks each user's best result of the last 7 days.

### `GET /api/leaderboard/me` (auth)
Same query as above without paging →
`200 { "data": { "rank": 7, "value": ..., "achievedAt": ..., "isMe": true, "details": {...}, "total": 42, ... } }`
or `{ "data": null }` if the user has no entry on that board.

### `GET /api/stats/me?game=<game>` (auth)
Personal statistics; shape depends on the result kind:

```jsonc
// score
{ "game": "tetris", "kind": "score", "gamesPlayed": 12, "best": 4200, "average": 1650,
  "bestLines": 31, "maxLevel": 3, "totalPlayMs": 3600000, "lastPlayedAt": "...",
  "recent": [{ "score": 900, "lines": 7, "level": 1, "durationMs": 80000, "playedAt": "..." }] }
// timed: one entry per level
{ "game": "minesweeper", "kind": "timed", "gamesPlayed": 9,
  "byVariant": [{ "variant": "easy", "gamesPlayed": 5, "wins": 4, "losses": 1, "winRate": 80,
                  "bestTimeMs": 9000, "averageTimeMs": 14000, "bestRankedMs": 9000, "hintsUsed": 2 }],
  "recent": [{ "variant": "easy", "outcome": "win", "timeMs": 9000, "hintsUsed": 0, "playedAt": "..." }] }
// match: one entry per mode
{ "game": "chess", "kind": "match", "gamesPlayed": 6,
  "byVariant": [{ "variant": "bot", "gamesPlayed": 6, "wins": 3, "losses": 2, "draws": 1,
                  "winRate": 50, "currentStreak": 1, "bestStreak": 2 }],
  "recent": [{ "variant": "bot", "outcome": "win", "durationMs": 400000, "playedAt": "..." }] }
```

### Anti-cheat: what is and is not covered

The game logic runs in the browser, so the server cannot prove a result is
real. It only rejects what is impossible and makes forging harder:

- results only from authenticated users; the owner comes from the token;
- one-time game sessions; claimed duration ≤ real time since the session started (+5 s);
- per-game plausibility (`utils/gameRules.ts`): tetris score ≤ 200 × lines × level,
  level ≤ 1 + lines / 11, ≤ 2 lines/s; flappy ≤ 1 pipe/s; minesweeper 1–999 s and
  hints within the level limit; memory within the level timer and ≥ 0.6 s per pair;
  chess/battleship wins not faster than 4 s / 10 s; math score a multiple of 5 and
  ≤ 180 points/s (migration `002_math` adds `score_results.variant`);
- rate limits (in process memory: with several server instances each counts separately).

A forged request with plausible numbers that waits long enough will pass.
Closing that gap requires running the game logic on the server.
