import crypto from "crypto";
import { NextFunction, Request, Response } from "express";

export interface RateLimitOptions {
  windowMs: number;
  max: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (existing.count >= options.max) {
      const retryAfterSec = Math.ceil((existing.resetAt - now) / 1000);
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        error: "Too many deployment requests. Please try again shortly.",
      });
    }

    existing.count += 1;
    return next();
  };
}

export function createAuthMiddleware(apiKey?: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!apiKey) {
      return next();
    }

    const authHeader = req.header("authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const headerKey = req.header("x-api-key")?.trim() || bearerToken;

    if (!headerKey) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const expected = Buffer.from(apiKey);
    const actual = Buffer.from(headerKey);
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return res.status(403).json({ error: "Invalid API key." });
    }

    return next();
  };
}
