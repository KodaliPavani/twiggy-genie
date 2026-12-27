import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { v4 as uuid } from "uuid";
import { db } from "../data/db.js";

const configuredSecret = process.env.JWT_SECRET;
const secret = configuredSecret || "development-only-change-me";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_NAME = "twiggy_session";

if (process.env.NODE_ENV === "production" &&
    (!configuredSecret || configuredSecret.length < 32 || configuredSecret.startsWith("replace-with-"))) {
  throw new Error("JWT_SECRET must be a non-placeholder secret of at least 32 characters in production");
}

type AuthUser = { id: string; email: string; name: string };
type AuthClaims = { sub: string; sid: string };

export class InvalidSessionError extends Error {}

function inTransaction<T>(work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function createSession(userId: string) {
  const sessionId = uuid();
  const expiresAt = new Date(Date.now() + sessionLifetimeMs).toISOString();
  db.prepare("INSERT INTO auth_sessions(id,user_id,expires_at) VALUES(?,?,?)").run(sessionId, userId, expiresAt);
  return {
    sessionId,
    token: jwt.sign({ sub: userId, sid: sessionId }, secret, { expiresIn: "7d" })
  };
}

function safeUser(row: AuthUser): AuthUser {
  return { id: row.id, email: row.email, name: row.name };
}

export async function signup(input: { email: string; password: string; name: string; city: string; address: string }) {
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password || !input.name.trim() || !input.city.trim() || !input.address.trim()) {
    throw Object.assign(new Error("Name, email, password, city and delivery address are required"), { status: 400 });
  }
  if (input.password.length < 8 || input.password.length > 128) {
    throw Object.assign(new Error("Password must be between 8 and 128 characters"), { status: 400 });
  }
  if (Buffer.byteLength(input.password, "utf8") > 72) {
    throw Object.assign(new Error("Password must be at most 72 UTF-8 bytes"), { status: 400 });
  }
  if (db.prepare("SELECT id FROM users WHERE LOWER(email)=?").get(email)) {
    throw Object.assign(new Error("Email already registered"), { status: 409 });
  }

  const id = uuid();
  const passwordHash = await bcrypt.hash(input.password, 12);
  try {
    inTransaction(() => {
      db.prepare("INSERT INTO users(id,email,password_hash,name) VALUES(?,?,?,?)")
        .run(id, email, passwordHash, input.name.trim());
      db.prepare("INSERT INTO profiles(user_id,diet,allergens,city,address,budget,budget_configured) VALUES(?,?,?,?,?,NULL,0)")
        .run(id, "veg", "[]", input.city.trim(), input.address.trim());
    });
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) {
      throw Object.assign(new Error("Email already registered"), { status: 409 });
    }
    throw error;
  }

  const session = createSession(id);
  return { ...session, user: { id, email, name: input.name.trim() } };
}

export async function login(emailInput: string, password: string) {
  if (Buffer.byteLength(password, "utf8") > 72) {
    throw Object.assign(new Error("Invalid email or password"), { status: 401 });
  }
  const email = emailInput.trim().toLowerCase();
  const user = db.prepare("SELECT id,email,password_hash,name FROM users WHERE LOWER(email)=?").get(email) as
    (AuthUser & { password_hash: string }) | undefined;
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw Object.assign(new Error("Invalid email or password"), { status: 401 });
  }
  const session = createSession(user.id);
  return { ...session, user: safeUser(user) };
}

export function evalToken(profile: { diet: string; allergens: string[]; city: string; budget?: number }) {
  const id = uuid();
  const email = `eval-${id}@twiggy.local`;
  inTransaction(() => {
    db.prepare("INSERT INTO users(id,email,password_hash,name) VALUES(?,?,?,?)").run(id, email, "", "Evaluation");
    db.prepare("INSERT INTO profiles(user_id,diet,allergens,city,budget,budget_configured) VALUES(?,?,?,?,?,?)")
      .run(id, profile.diet, JSON.stringify(profile.allergens || []), profile.city || null,
        profile.budget ?? null, profile.budget == null ? 0 : 1);
  });
  return { token: createSession(id).token };
}

export function verifyToken(token: string): AuthClaims {
  let payload: jwt.JwtPayload & { sub?: string; sid?: string };
  try {
    payload = jwt.verify(token, secret) as jwt.JwtPayload & { sub?: string; sid?: string };
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) throw new InvalidSessionError("Invalid or expired token");
    throw error;
  }
  if (!payload.sub || !payload.sid) throw new InvalidSessionError("Invalid session token");
  const session = db.prepare("SELECT user_id,expires_at FROM auth_sessions WHERE id=?").get(payload.sid) as
    { user_id: string; expires_at: string } | undefined;
  if (!session || session.user_id !== payload.sub || Date.parse(session.expires_at) <= Date.now()) {
    throw new InvalidSessionError("Session has expired or been revoked");
  }
  return { sub: payload.sub, sid: payload.sid };
}

export function revokeSession(sessionId: string, userId: string) {
  db.prepare("DELETE FROM auth_sessions WHERE id=? AND user_id=?").run(sessionId, userId);
}
