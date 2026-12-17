import crypto from "node:crypto";
import { Request, Response } from "express";
import { createClient, RedisClientType } from "redis";

export interface GithubUser {
  id: string;
  login: string;
}

export interface AuthStore {
  connect(): Promise<void>;
  close(): Promise<void>;
  saveOAuthState(state: string, verifier: string): Promise<void>;
  consumeOAuthState(state: string): Promise<string | null>;
  createSession(token: string, user: GithubUser, ttlSeconds: number): Promise<void>;
  getSession(token: string): Promise<GithubUser | null>;
  deleteSession(token: string): Promise<void>;
  setOwner(deploymentId: string, userId: string): Promise<void>;
  getOwner(deploymentId: string): Promise<string | null>;
  takeRateLimit(userId: string, windowMs: number): Promise<number>;
}

const hashToken = (token: string): string => crypto.createHash("sha256").update(token).digest("hex");
export const newToken = (): string => crypto.randomBytes(32).toString("base64url");
export const isAdmin = (user: GithubUser, adminIds: ReadonlySet<string>): boolean => adminIds.has(user.id);

export class RedisAuthStore implements AuthStore {
  private readonly client: RedisClientType;

  constructor(redisUrl: string) {
    this.client = createClient({ url: redisUrl });
  }

  async connect(): Promise<void> { await this.client.connect(); }
  async close(): Promise<void> { if (this.client.isOpen) await this.client.quit(); }
  async saveOAuthState(state: string, verifier: string): Promise<void> {
    await this.client.setEx(`oauth-state:${hashToken(state)}`, 600, verifier);
  }
  async consumeOAuthState(state: string): Promise<string | null> {
    return this.client.getDel(`oauth-state:${hashToken(state)}`);
  }
  async createSession(token: string, user: GithubUser, ttlSeconds: number): Promise<void> {
    await this.client.setEx(`session:${hashToken(token)}`, ttlSeconds, JSON.stringify(user));
  }
  async getSession(token: string): Promise<GithubUser | null> {
    const raw = await this.client.get(`session:${hashToken(token)}`);
    if (!raw) return null;
    try {
      const user: unknown = JSON.parse(raw);
      if (typeof user === "object" && user !== null && "id" in user && "login" in user &&
          typeof user.id === "string" && typeof user.login === "string") return user as GithubUser;
    } catch { /* Treat corrupt data as an expired session. */ }
    return null;
  }
  async deleteSession(token: string): Promise<void> { await this.client.del(`session:${hashToken(token)}`); }
  async setOwner(deploymentId: string, userId: string): Promise<void> {
    const created = await this.client.hSetNX("deployment-owners", deploymentId, userId);
    if (!created) throw new Error("Deployment id collision");
  }
  async getOwner(deploymentId: string): Promise<string | null> {
    return (await this.client.hGet("deployment-owners", deploymentId)) || null;
  }
  async takeRateLimit(userId: string, windowMs: number): Promise<number> {
    const script = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]); end; return n";
    return Number(await this.client.eval(script, {
      keys: [`deploy-rate:${userId}`], arguments: [String(windowMs)],
    }));
  }
}

export function readCookie(req: Request, name: string): string | null {
  const matches = (req.headers.cookie || "").split(";").map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{20,128}$/.test(value) ? value : null;
}

export function setSessionCookie(res: Response, token: string, secure: boolean, ttlSeconds: number): void {
  res.cookie("nh_session", token, { httpOnly: true, secure, sameSite: "lax", path: "/api", maxAge: ttlSeconds * 1000 });
}
export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie("nh_session", { httpOnly: true, secure, sameSite: "lax", path: "/api" });
}
export function setStateCookie(res: Response, state: string, secure: boolean): void {
  res.cookie("nh_oauth_state", state, { httpOnly: true, secure, sameSite: "lax", path: "/api/auth", maxAge: 600_000 });
}
export function clearStateCookie(res: Response, secure: boolean): void {
  res.clearCookie("nh_oauth_state", { httpOnly: true, secure, sameSite: "lax", path: "/api/auth" });
}
