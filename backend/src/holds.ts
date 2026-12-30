import { HOLD_TTL_SECONDS, MAX_SEATS_PER_HOLD } from "./env.js";
import { HttpError } from "./http.js";
import { redis } from "./redis.js";

const HOLD_SCRIPT = `
local sessionKey = KEYS[1]
local session = ARGV[1]
local ttl = tonumber(ARGV[2])
local maxSeats = tonumber(ARGV[3])
local eventId = ARGV[4]

for i = 2, #KEYS do
  local current = redis.call('GET', KEYS[i])
  if current and current ~= session then
    return -1
  end
end

local members = redis.call('SMEMBERS', sessionKey)
local owned = {}
local count = 0
for _, seatId in ipairs(members) do
  local key = 'hold:' .. eventId .. ':' .. seatId
  if redis.call('GET', key) == session then
    owned[seatId] = true
    count = count + 1
  else
    redis.call('SREM', sessionKey, seatId)
  end
end

local adding = 0
for i = 2, #KEYS do
  local seatId = ARGV[i + 3]
  if not owned[seatId] then
    adding = adding + 1
  end
end
if count + adding > maxSeats then
  return -2
end

for i = 2, #KEYS do
  local seatId = ARGV[i + 3]
  if redis.call('GET', KEYS[i]) ~= session then
    redis.call('SET', KEYS[i], session, 'EX', ttl)
    redis.call('SADD', sessionKey, seatId)
  end
end
redis.call('EXPIRE', sessionKey, ttl)
return 1
`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  redis.call('SREM', KEYS[2], ARGV[2])
  if redis.call('SCARD', KEYS[2]) == 0 then
    redis.call('DEL', KEYS[2])
  end
  return 1
end
return 0
`;

const REFRESH_SCRIPT = `
for i = 2, #KEYS do
  if redis.call('GET', KEYS[i]) ~= ARGV[1] then
    return 0
  end
end
for i = 2, #KEYS do
  redis.call('EXPIRE', KEYS[i], ARGV[2])
end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
`;

export type SeatHold = {
  sessionId: string;
  expiresAt: string;
};

export function holdKey(eventId: number, seatId: number): string {
  return `hold:${eventId}:${seatId}`;
}

export function sessionHoldsKey(eventId: number, sessionId: string): string {
  return `sessionholds:${eventId}:${sessionId}`;
}

export function updatesChannel(eventId: number): string {
  return `event:${eventId}:updates`;
}

export async function getHolds(
  eventId: number,
  seatIds: number[],
): Promise<Map<number, SeatHold>> {
  const holds = new Map<number, SeatHold>();
  if (seatIds.length === 0) {
    return holds;
  }

  const keys = seatIds.map((seatId) => holdKey(eventId, seatId));
  const pipeline = redis.pipeline();
  pipeline.mget(...keys);
  for (const key of keys) {
    pipeline.pttl(key);
  }

  const results = await pipeline.exec();
  if (!results) {
    throw new HttpError(503, "hold store unavailable");
  }

  const values = results[0]?.[1] as (string | null)[] | undefined;
  if (!values) {
    throw new HttpError(503, "hold store unavailable");
  }

  const now = Date.now();
  seatIds.forEach((seatId, index) => {
    const sessionId = values[index];
    const ttl = Number(results[index + 1]?.[1] ?? -2);
    if (sessionId && ttl > 0) {
      holds.set(seatId, {
        sessionId,
        expiresAt: new Date(now + ttl).toISOString(),
      });
    }
  });

  return holds;
}

export async function holdSeats(
  eventId: number,
  seatIds: number[],
  sessionId: string,
): Promise<string> {
  const keys = seatIds.map((seatId) => holdKey(eventId, seatId));
  const result = await redis.eval(
    HOLD_SCRIPT,
    keys.length + 1,
    sessionHoldsKey(eventId, sessionId),
    ...keys,
    sessionId,
    String(HOLD_TTL_SECONDS),
    String(MAX_SEATS_PER_HOLD),
    String(eventId),
    ...seatIds.map(String),
  );

  const code = Number(result);
  if (code === -2) {
    throw new HttpError(400, `you can hold at most ${MAX_SEATS_PER_HOLD} seats`);
  }
  if (code !== 1) {
    throw new HttpError(409, "one or more seats are held by someone else");
  }

  const holds = await getHolds(eventId, seatIds);
  const expiresAt = [...holds.values()]
    .map((hold) => hold.expiresAt)
    .sort()[0];
  return expiresAt ?? new Date(Date.now() + HOLD_TTL_SECONDS * 1000).toISOString();
}

export async function refreshOwnedHolds(
  eventId: number,
  seatIds: number[],
  sessionId: string,
): Promise<void> {
  const keys = seatIds.map((seatId) => holdKey(eventId, seatId));
  const result = await redis.eval(
    REFRESH_SCRIPT,
    keys.length + 1,
    sessionHoldsKey(eventId, sessionId),
    ...keys,
    sessionId,
    String(HOLD_TTL_SECONDS),
  );
  if (Number(result) !== 1) {
    throw new HttpError(409, "all seats must be held by this session before booking");
  }
}

export async function releaseSeat(
  eventId: number,
  seatId: number,
  sessionId: string,
): Promise<boolean> {
  const result = await redis.eval(
    RELEASE_SCRIPT,
    2,
    holdKey(eventId, seatId),
    sessionHoldsKey(eventId, sessionId),
    sessionId,
    String(seatId),
  );
  return result === 1;
}

export async function releaseOwnedHolds(
  eventId: number,
  seatIds: number[],
  sessionId: string,
): Promise<number[]> {
  const released: number[] = [];
  for (const seatId of seatIds) {
    if (await releaseSeat(eventId, seatId, sessionId)) {
      released.push(seatId);
    }
  }
  return released;
}

export async function publishUpdate(
  eventId: number,
  payload: Record<string, unknown>,
): Promise<void> {
  await redis.publish(updatesChannel(eventId), JSON.stringify(payload));
}
