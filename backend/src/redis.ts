import { Redis } from "ioredis";
import { env } from "./env.js";

export const redis = new Redis(env.redisUrl, {
  connectTimeout: 3000,
  maxRetriesPerRequest: 2,
  enableOfflineQueue: false,
  // Railway private networking is IPv6; 0 lets ioredis use IPv4 or IPv6.
  family: 0,
});

export const redisSub = redis.duplicate();

redis.on("error", (error) => {
  console.error("redis connection error", error.message);
});

redisSub.on("error", (error) => {
  console.error("redis subscriber error", error.message);
});
