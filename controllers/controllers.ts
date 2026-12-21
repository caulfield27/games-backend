import { IncomingMessage, ServerResponse } from "http";
import bcrypt from "bcryptjs";
import { LoginPayload, RegisterPayload, User } from "../types";
import { createUser, findUser } from "../models";
import jwt from "jsonwebtoken";
import { apiRoutes } from "../routes/routes";
import { sendResponse } from "../utils/sendResponse";
import { getAuthUser } from "../middleware/authorization";
import { takeRateLimit } from "../middleware/rateLimit";
import { createSession, submitResult } from "../models/results/results.model";
import { pingDatabase } from "../models/health/health.model";
import {
  selectLeaderboard,
  selectMyPosition,
  selectMyStats,
  Period,
} from "../models/leaderboard/leaderboard.model";
import {
  GAME_RULES,
  isGameId,
  parseResult,
  validateGameAndVariant,
} from "../utils/gameRules";
import { GameId } from "../types/results";
import { CustomError } from "../types/globals";

type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  body?: unknown,
) => void;

const JWT_SECRET = process.env.JWT_SECRET ?? "";
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN ||
  "7d") as jwt.SignOptions["expiresIn"];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SESSION_LIMITS = [{ limit: 30, ms: 60_000 }];
const RESULT_LIMITS = [
  { limit: 10, ms: 60_000 },
  { limit: 300, ms: 24 * 60 * 60_000 },
];

const READ_LIMITS = [{ limit: 120, ms: 60_000 }];
const MAX_PAGE_SIZE = 50;

interface BoardQuery {
  game: GameId;
  variant: string;
  period: Period;
  limit: number;
  offset: number;
}

function readQuery(req: IncomingMessage) {
  return new URL(req.url || "", "http://localhost").searchParams;
}

/** Parses ?game&variant&period&limit&offset of the leaderboard endpoints. */
function parseBoardQuery(req: IncomingMessage): {
  query?: BoardQuery;
  errors: Record<string, string>;
} {
  const params = readQuery(req);
  const errors: Record<string, string> = {};
  const target = validateGameAndVariant(
    { game: params.get("game"), variant: params.get("variant") ?? "" },
    errors,
  );

  const period = params.get("period") ?? "all";
  if (period !== "all" && period !== "week") {
    errors.period = "Период должен быть all или week";
  }
  const limit = Number(params.get("limit") ?? 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    errors.limit = `limit должен быть от 1 до ${MAX_PAGE_SIZE}`;
  }
  const offset = Number(params.get("offset") ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    errors.offset = "offset должен быть неотрицательным целым числом";
  }

  if (!target || Object.keys(errors).length) {
    return { errors };
  }
  return {
    query: { ...target, period: period as Period, limit, offset },
    errors,
  };
}

function clientKey(req: IncomingMessage) {
  return req.socket.remoteAddress ?? "unknown";
}

function sendUnauthorized(res: ServerResponse) {
  sendResponse(401, { message: "Пользователь не авторизован" }, res);
}

function sendRateLimited(res: ServerResponse, retryAfter: number) {
  res.setHeader("Retry-After", String(retryAfter));
  sendResponse(
    429,
    { message: "Слишком много запросов, попробуйте позже" },
    res,
  );
}

function sendError(res: ServerResponse, e: CustomError) {
  const status = e?.status ?? 500;
  if (status >= 500) console.error(e);
  sendResponse(
    status,
    {
      message: status >= 500 ? "Ошибка сервера" : e.message,
      ...(e?.errors ? { errors: e.errors } : {}),
    },
    res,
  );
}

export const controllers: Record<string, Record<string, RouteHandler>> = {
  // service: liveness + database reachability, public, never cached
  [apiRoutes.health]: {
    GET: async (_, res) => {
      const headers = { "content-type": "application/json", "cache-control": "no-store" };
      const isDbUp = await pingDatabase();
      if (!isDbUp) {
        sendResponse(503, { message: "База данных недоступна", errors: { db: "unavailable" } }, res, headers);
        return;
      }
      sendResponse(
        200,
        {
          data: {
            status: "ok",
            db: "ok",
            uptimeSec: Math.round(process.uptime()),
            timestamp: new Date().toISOString(),
          },
        },
        res,
        headers,
      );
    },
  },

  // auth
  [apiRoutes.login]: {
    POST: async (_, res, body) => {
      try {
        if (!(body as any)?.username || !(body as any)?.password) {
          sendResponse(400, { message: "Неверно сформирован запрос" }, res);
          return;
        }

        const { username, password } = body as LoginPayload;
        const user: User = await findUser(username);

        const isMatch = await bcrypt.compare(String(password), user.password);
        if (!isMatch) {
          sendResponse(400, { message: "Пароли не совпадают" }, res);
          return;
        }

        const token = jwt.sign(
          {
            id: user.id,
            username: user.username,
            email: user.email,
            avatar: user.avatar,
          },
          JWT_SECRET,
          { expiresIn: JWT_EXPIRES_IN },
        );
        sendResponse(200, { data: token }, res);
      } catch (e: any) {
        console.error(e);
        sendResponse(
          (e?.status as number | undefined) ?? 500,
          { message: e?.message ?? "Неизвестная ошибка" },
          res,
        );
      }
    },
  },
  [apiRoutes.register]: {
    POST: async (_, res, body) => {
      try {
        if (
          !(body as any)?.username ||
          !(body as any)?.password ||
          !(body as any)?.email
        ) {
          sendResponse(400, { message: "Неверно сформирован запрос" }, res);
          return;
        }

        const { username, email, password } = body as RegisterPayload;
        const hashedPw = await bcrypt.hash(String(password), 10);

        await createUser(username, email, hashedPw);
        sendResponse(
          201,
          { message: "Пользователь успешно зарегистрирован" },
          res,
        );
      } catch (e: any) {
        const status = e?.status ?? 500;
        const message = e?.message ?? "Ошибка сервера";
        sendResponse(status, { message }, res);
      }
    },
  },
  [apiRoutes.me]: {
    GET: async (req, res) => {
      try {
        const token = req.headers.authorization;
        if (!token) {
          sendResponse(401, { message: "Пользователь не авторизован" }, res);
          return;
        }

        const user = jwt.verify(
          token.startsWith("Bearer") ? token.split(" ")[1] : token,
          JWT_SECRET,
        );
        sendResponse(200, { data: user }, res);
      } catch (e) {
        console.error(e);
        sendResponse(401, { message: "Пользователь не авторизован" }, res);
      }
    },
  },

  // leaderboards
  [apiRoutes.sessions]: {
    POST: async (req, res, body) => {
      try {
        const user = getAuthUser(req);
        if (!user) {
          sendUnauthorized(res);
          return;
        }

        const retryAfter = takeRateLimit(`sessions:${user.id}`, SESSION_LIMITS);
        if (retryAfter) {
          sendRateLimited(res, retryAfter);
          return;
        }

        const errors: Record<string, string> = {};
        const target = validateGameAndVariant(body, errors);
        if (!target) {
          sendResponse(400, { message: "Неверно сформирован запрос", errors }, res);
          return;
        }

        const session = await createSession(user.id, target.game, target.variant);
        sendResponse(201, { data: session }, res);
      } catch (e: any) {
        sendError(res, e);
      }
    },
  },
  [apiRoutes.results]: {
    POST: async (req, res, body) => {
      try {
        const user = getAuthUser(req);
        if (!user) {
          sendUnauthorized(res);
          return;
        }

        const retryAfter = takeRateLimit(`results:${user.id}`, RESULT_LIMITS);
        if (retryAfter) {
          sendRateLimited(res, retryAfter);
          return;
        }

        const { result, errors } = parseResult(body);
        const sessionId = (body as any)?.sessionId;
        if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) {
          errors.sessionId = "Нужен идентификатор игровой сессии";
        }
        if (!result || Object.keys(errors).length) {
          sendResponse(400, { message: "Неверно сформирован запрос", errors }, res);
          return;
        }

        const saved = await submitResult(user.id, sessionId, result);
        sendResponse(201, { data: saved }, res);
      } catch (e: any) {
        sendError(res, e);
      }
    },
  },
  [apiRoutes.leaderboard]: {
    // Public: guests see the top too. A valid token only adds "isMe".
    GET: async (req, res) => {
      try {
        const retryAfter = takeRateLimit(`read:${clientKey(req)}`, READ_LIMITS);
        if (retryAfter) {
          sendRateLimited(res, retryAfter);
          return;
        }

        const { query, errors } = parseBoardQuery(req);
        if (!query) {
          sendResponse(400, { message: "Неверно сформирован запрос", errors }, res);
          return;
        }

        const me = getAuthUser(req);
        const { game, variant, period, limit, offset } = query;
        const board = await selectLeaderboard(game, variant, period, limit, offset, me?.id ?? null);
        sendResponse(
          200,
          {
            data: board.entries,
            meta: {
              game,
              variant,
              period,
              order: GAME_RULES[game].order,
              limit,
              offset,
              total: board.total,
            },
          },
          res,
        );
      } catch (e: any) {
        sendError(res, e);
      }
    },
  },
  [apiRoutes.leaderboardMe]: {
    GET: async (req, res) => {
      try {
        const user = getAuthUser(req);
        if (!user) {
          sendUnauthorized(res);
          return;
        }

        const { query, errors } = parseBoardQuery(req);
        if (!query) {
          sendResponse(400, { message: "Неверно сформирован запрос", errors }, res);
          return;
        }

        const position = await selectMyPosition(query.game, query.variant, query.period, user.id);
        sendResponse(200, { data: position }, res);
      } catch (e: any) {
        sendError(res, e);
      }
    },
  },
  [apiRoutes.statsMe]: {
    GET: async (req, res) => {
      try {
        const user = getAuthUser(req);
        if (!user) {
          sendUnauthorized(res);
          return;
        }

        const game = readQuery(req).get("game");
        if (!isGameId(game)) {
          sendResponse(
            400,
            { message: "Неверно сформирован запрос", errors: { game: "Неизвестная игра" } },
            res,
          );
          return;
        }

        const stats = await selectMyStats(game, user.id);
        sendResponse(200, { data: { game, ...stats } }, res);
      } catch (e: any) {
        sendError(res, e);
      }
    },
  },
};
