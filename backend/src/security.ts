import type { NextFunction, Request, Response } from "express";
import { redis } from "./redis.js";

const WINDOW_MS = 60_000;

const RATE_LIMIT_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= max then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = oldest[2] or now
  return {0, oldestScore}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export function applySecurityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  next();
}

function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

async function hitRateLimit(key: string, max: number, now: number) {
  const result = (await redis.eval(
    RATE_LIMIT_SCRIPT,
    1,
    key,
    String(now),
    String(WINDOW_MS),
    String(max),
    `${now}-${Math.random()}`,
  )) as [number, number | string];
  return {
    allowed: Number(result[0]) === 1,
    oldestScore: Number(result[1] ?? now),
  };
}

function rejectRateLimited(res: Response, oldestScore: number, now: number) {
  const retryAfter = Math.max(1, Math.ceil((oldestScore + WINDOW_MS - now) / 1000));
  res.setHeader("Retry-After", String(retryAfter));
  res.status(429).json({ error: "too many requests" });
}

export function rateLimit(options: {
  prefix: string;
  max: number;
  failClosed: boolean;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const ipKey = `ratelimit:${options.prefix}:ip:${clientIp(req)}`;

    try {
      const ipHit = await hitRateLimit(ipKey, options.max, now);
      if (!ipHit.allowed) {
        rejectRateLimited(res, ipHit.oldestScore, now);
        return;
      }

      next();
    } catch (error) {
      console.error("rate limiter error", error);
      if (options.failClosed) {
        res.status(503).json({ error: "service unavailable" });
        return;
      }
      next();
    }
  };
}
