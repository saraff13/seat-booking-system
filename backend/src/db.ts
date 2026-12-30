import pg from "pg";
import { env } from "./env.js";

const needsSsl =
  env.databaseUrl.includes("sslmode=require") ||
  env.databaseUrl.includes("railway.app") ||
  env.databaseUrl.includes("rlwy.net");

export const pool = new pg.Pool({
  connectionString: env.databaseUrl,
  max: 10,
  connectionTimeoutMillis: 3000,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
});

pool.on("error", (err) => {
  console.error("idle pg client error", err);
});
