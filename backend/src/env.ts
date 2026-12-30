import { config } from "dotenv";
import { resolve } from "node:path";

config({ path: resolve(import.meta.dirname, "../../.env") });

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function railwayPublicUrl(): string | undefined {
  const host = process.env.RAILWAY_PUBLIC_DOMAIN?.replace(/\/$/, "");
  return host ? `https://${host}` : undefined;
}

export const env = {
  port: Number(process.env.PORT ?? 3001),
  baseUrl: process.env.BASE_URL?.replace(/\/$/, "") ?? railwayPublicUrl(),
  databaseUrl: required("DATABASE_URL"),
  redisUrl: required("REDIS_URL"),
};

export const HOLD_TTL_SECONDS = 300;
export const MAX_SEATS_PER_HOLD = 8;
