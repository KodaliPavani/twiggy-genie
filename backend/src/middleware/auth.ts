import type { Request, Response, NextFunction } from "express";
import { InvalidSessionError, SESSION_COOKIE_NAME, verifyToken } from "../services/auth.js";

function cookieValue(cookieHeader: string | undefined) {
  const cookie = cookieHeader?.split(";").map(value => value.trim())
    .find(value => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!cookie) return undefined;
  try {
    return decodeURIComponent(cookie.slice(SESSION_COOKIE_NAME.length + 1));
  } catch {
    return undefined;
  }
}

export function auth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const cookie = bearer ? undefined : cookieValue(req.headers.cookie);
  const token = bearer || cookie;
  if (!token) return res.status(401).json({ error: "Authentication required" });
  if (header && !bearer) return res.status(401).json({ error: "Invalid authorization header" });

  if (cookie && !bearer && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:5173")
      .split(",").map(value => value.trim().replace(/\/$/, ""));
    if (!req.headers.origin || !allowedOrigins.includes(req.headers.origin.replace(/\/$/, ""))) {
      return res.status(403).json({ error: "Request origin is not allowed" });
    }
  }

  try {
    const payload = verifyToken(token);
    (req as any).userId = payload.sub;
    (req as any).sessionId = payload.sid;
    next();
  } catch (error) {
    if (error instanceof InvalidSessionError) return res.status(401).json({ error: "Invalid, expired or revoked session" });
    next(error);
  }
}
