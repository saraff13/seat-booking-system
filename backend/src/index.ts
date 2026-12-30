import cors from "cors";
import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { bookingsRouter } from "./bookings.js";
import { pool } from "./db.js";
import { env } from "./env.js";
import { eventsRouter } from "./events.js";
import { holdsRouter } from "./holdRoutes.js";
import { errorHandler } from "./http.js";
import { redis, redisSub } from "./redis.js";
import { applySecurityHeaders } from "./security.js";
import { closeAllStreams, streamRouter } from "./stream.js";

const app = express();
const webDist = resolve(import.meta.dirname, "../../web/dist");
const webIndex = resolve(webDist, "index.html");

app.disable("x-powered-by");
app.set("trust proxy", 1);

const allowedOrigins = new Set(env.baseUrl ? [env.baseUrl] : []);

app.use(applySecurityHeaders);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  }),
);
app.use(express.json({ limit: "16kb" }));

app.get("/health", async (_req, res) => {
  const [pg, rd] = await Promise.allSettled([pool.query("SELECT 1"), redis.ping()]);
  for (const result of [pg, rd]) {
    if (result.status === "rejected") {
      console.error("health check failed", result.reason);
    }
  }
  const postgres = pg.status === "fulfilled";
  const redisOk = rd.status === "fulfilled";
  res.status(postgres && redisOk ? 200 : 503).json({
    ok: postgres && redisOk,
    postgres,
    redis: redisOk,
  });
});

app.use("/api/events", eventsRouter);
app.use("/api/events/:eventId/holds", holdsRouter);
app.use("/api/events/:eventId/bookings", bookingsRouter);
app.use("/api/events/:eventId/stream", streamRouter);

if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.path === "/health") {
      next();
      return;
    }
    res.sendFile(webIndex);
  });
} else {
  console.warn(`UI build not found at ${webDist}. API routes still work.`);
}

app.use(errorHandler);

const server = app.listen(env.port, "0.0.0.0", () => {
  console.log(`Server listening on http://0.0.0.0:${env.port}`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  closeAllStreams();
  const forceExit = setTimeout(() => {
    console.error("shutdown timed out");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(async () => {
    await Promise.allSettled([pool.end(), redis.quit(), redisSub.quit()]);
    process.exit(0);
  });
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
