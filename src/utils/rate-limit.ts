import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { rateLimitBuckets } from "../db/schema/platform-schema";

/**
 * Database-backed fixed-window rate limit shared across Worker isolates.
 * Returns true while the caller is within `limit` hits per `windowMs`.
 */
export async function takeLimit(
  db: Db,
  key: string,
  limit: number,
  windowMs: number,
) {
  const now = new Date();
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const [row] = await db
    .insert(rateLimitBuckets)
    .values({ bucketKey: key, windowStart, count: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: rateLimitBuckets.bucketKey,
      set: {
        count: sql`CASE WHEN ${rateLimitBuckets.windowStart} = ${windowStart} THEN ${rateLimitBuckets.count} + 1 ELSE 1 END`,
        windowStart,
        updatedAt: now,
      },
    })
    .returning({ count: rateLimitBuckets.count });
  return !!row && row.count <= limit;
}
