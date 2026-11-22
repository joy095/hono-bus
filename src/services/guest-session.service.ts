import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { guestSubmissionSessions } from "../db/schema/platform-schema";
import { sha256Hex } from "../utils/crypto";
import { verifyToken } from "../utils/tokens";

/** Validate a guest token (signature, expiry, stored hash) and return its session row. */
export async function resolveGuestSession(db: Db, secret: string, token: string) {
  const verified = await verifyToken(token, secret);
  if (!verified) return null;
  const [session] = await db
    .select()
    .from(guestSubmissionSessions)
    .where(eq(guestSubmissionSessions.id, verified.id))
    .limit(1);
  if (
    !session ||
    session.expiresAt.getTime() <= Date.now() ||
    session.tokenHash !== (await sha256Hex(token))
  )
    return null;
  return session;
}
