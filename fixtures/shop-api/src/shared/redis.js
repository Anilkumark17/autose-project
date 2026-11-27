"use strict";

const Redis = require("ioredis");
const config = require("../config");
const logger = require("./logger");

let client = null;

function getRedis() {
  if (!client) {
    client = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    client.on("error", (err) => logger.warn("redis_error", { message: err.message }));
  }
  return client;
}

async function cacheGet(key) {
  const redis = getRedis();
  await redis.connect().catch(() => undefined);
  return redis.get(key);
}

async function cacheSet(key, value, ttlSeconds = 300) {
  const redis = getRedis();
  await redis.connect().catch(() => undefined);
  await redis.set(key, value, "EX", ttlSeconds);
}

module.exports = { getRedis, cacheGet, cacheSet };