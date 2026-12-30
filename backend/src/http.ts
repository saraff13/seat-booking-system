import type { NextFunction, Request, Response } from "express";

const SESSION_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isSessionId(value: string): boolean {
  return SESSION_PATTERN.test(value);
}

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function parsePositiveInt(
  value: string | string[] | undefined,
  name: string,
): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) {
    throw new HttpError(400, `${name} must be a positive integer`);
  }
  return Number(raw);
}

export function readSessionId(req: Request, required: boolean): string | null {
  const header = req.get("X-Session-Id");
  const query = typeof req.query.sessionId === "string" ? req.query.sessionId : null;
  const value = header || query;

  if (!value) {
    if (required) {
      throw new HttpError(401, "X-Session-Id header is required");
    }
    return null;
  }

  if (!isSessionId(value)) {
    throw new HttpError(400, "session id must be a UUID v4");
  }

  return value.toLowerCase();
}

export function readIdempotencyKey(req: Request): string {
  const key = req.get("Idempotency-Key");
  if (!key || !IDEMPOTENCY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      "Idempotency-Key must be 16-128 characters: letters, numbers, _ or -",
    );
  }
  return key;
}

export function parseSeatIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpError(400, "seatIds must be a non-empty array");
  }

  const seatIds = value.map((item) => {
    if (typeof item !== "number" || !Number.isInteger(item) || item <= 0) {
      throw new HttpError(400, "seatIds must contain positive integers");
    }
    return item;
  });

  const unique = [...new Set(seatIds)];
  if (unique.length !== seatIds.length) {
    throw new HttpError(400, "seatIds must be unique");
  }

  return unique.sort((a, b) => a - b);
}

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  console.error(error);
  res.status(500).json({ error: "internal server error" });
}
