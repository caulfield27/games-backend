import { IncomingMessage } from "node:http";
import jwt from "jsonwebtoken";
import { AuthUser } from "../types";

const JWT_SECRET = process.env.JWT_SECRET ?? "";

function readToken(req: IncomingMessage): string | null {
  const token = req.headers.authorization;
  if (!token) {
    return null;
  }
  return token.startsWith("Bearer") ? token.split(" ")[1] : token;
}

/** Returns the verified token payload or null (missing, malformed, expired). */
export function getAuthUser(req: IncomingMessage): AuthUser | null {
  const token = readToken(req);
  if (!token) {
    return null;
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (typeof payload !== "object" || !Number.isInteger(payload.id)) {
      return null;
    }
    return payload as AuthUser;
  } catch {
    return null;
  }
}

export function checkAuth(req: IncomingMessage): boolean {
  return getAuthUser(req) !== null;
}
