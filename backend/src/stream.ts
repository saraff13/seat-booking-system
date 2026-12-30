import { Router, type Request, type Response } from "express";
import { loadEvent } from "./events.js";
import { updatesChannel } from "./holds.js";
import { asyncHandler, parsePositiveInt, readSessionId } from "./http.js";
import { redisSub } from "./redis.js";
import { rateLimit } from "./security.js";

export const streamRouter = Router({ mergeParams: true });

type Client = {
  res: Response;
  ip: string;
  heartbeat: ReturnType<typeof setInterval>;
};

const clientsByEvent = new Map<number, Set<Client>>();
const subscribed = new Set<number>();
const HEARTBEAT_MS = 20_000;
const MAX_STREAMS_PER_IP = 4;

redisSub.on("message", (channel, message) => {
  const match = /^event:(\d+):updates$/.exec(channel);
  if (!match) {
    return;
  }
  const eventId = Number(match[1]);
  const clients = clientsByEvent.get(eventId);
  if (!clients) {
    return;
  }
  for (const client of clients) {
    client.res.write(`event: seat\ndata: ${message}\n\n`);
  }
});

async function ensureSubscribed(eventId: number) {
  if (subscribed.has(eventId)) {
    return;
  }
  await redisSub.subscribe(updatesChannel(eventId));
  subscribed.add(eventId);
}

function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

streamRouter.get(
  "/",
  rateLimit({ prefix: "stream", max: 20, failClosed: false }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    readSessionId(req, true);
    await loadEvent(eventId);

    const ip = clientIp(req);
    const existing = [...(clientsByEvent.get(eventId) ?? [])].filter(
      (client) => client.ip === ip,
    );
    if (existing.length >= MAX_STREAMS_PER_IP) {
      res.status(429).json({ error: "too many live connections" });
      return;
    }

    await ensureSubscribed(eventId);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(`event: ready\ndata: ${JSON.stringify({ eventId })}\n\n`);

    const heartbeat = setInterval(() => {
      res.write(`: keepalive\n\n`);
    }, HEARTBEAT_MS);

    const client: Client = { res, ip, heartbeat };
    const bucket = clientsByEvent.get(eventId) ?? new Set<Client>();
    bucket.add(client);
    clientsByEvent.set(eventId, bucket);

    const cleanup = () => {
      clearInterval(client.heartbeat);
      bucket.delete(client);
      if (bucket.size === 0) {
        clientsByEvent.delete(eventId);
      }
    };

    req.on("close", cleanup);
  }),
);

export function closeAllStreams() {
  for (const clients of clientsByEvent.values()) {
    for (const client of clients) {
      clearInterval(client.heartbeat);
      client.res.end();
    }
  }
  clientsByEvent.clear();
}
