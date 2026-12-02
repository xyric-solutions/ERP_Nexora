import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAssistantRateLimiter } from "../../server/api/src/modules/assistant/rate-limit.js";
import { RedisLoginThrottleStore } from "../../server/api/src/modules/auth/redis-throttle-store.js";

const redisUrl = process.env.TEST_SOURCE_REDIS_URL;
const run = redisUrl ? describe : describe.skip;

run("assistant question rate limit on Redis", () => {
  let redis: Redis;
  const prefix = `nexora:test:assistant-rate:${randomUUID()}`;
  beforeAll(() => {
    redis = new Redis(redisUrl!, { maxRetriesPerRequest: null });
  });
  afterAll(async () => {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it("allows the per-minute allowance, blocks the next question until the minute ends, and keeps users apart", async () => {
    const limiter = createAssistantRateLimiter(new RedisLoginThrottleStore(redis, prefix), "s".repeat(32), 3);
    const start = new Date("2026-12-02T10:00:00Z");
    const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
    expect(await limiter.take("tenant-a", "user-a", at(0))).toBeNull();
    expect(await limiter.take("tenant-a", "user-a", at(1))).toBeNull();
    expect(await limiter.take("tenant-a", "user-a", at(2))).toBeNull();
    // The fourth question in the minute is refused, and so is the next one while blocked.
    expect(await limiter.take("tenant-a", "user-a", at(3))).toBe(60);
    expect(await limiter.take("tenant-a", "user-a", at(33))).toBe(30);
    // Another user, or the same user id in another tenant, is counted separately.
    expect(await limiter.take("tenant-a", "user-b", at(3))).toBeNull();
    expect(await limiter.take("tenant-b", "user-a", at(3))).toBeNull();
    // Once the block ends the user can ask again.
    expect(await limiter.take("tenant-a", "user-a", at(64))).toBeNull();
    // Redis never holds the tenant or user id.
    expect((await redis.keys(`${prefix}:*`)).join(" ")).not.toMatch(/tenant-|user-/);
  });
});
