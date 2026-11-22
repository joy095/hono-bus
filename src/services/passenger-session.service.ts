import { eq } from "drizzle-orm";
import { aggregateTripLocation } from "./aggregation.service";
import type { LiveSink } from "./live-hub.service";
import type { Db } from "../db/client";
import { passengerTripSessions } from "../db/schema/platform-schema";
import { sha256Hex } from "../utils/crypto";
import { verifyToken } from "../utils/tokens";

/** Resolve a valid, active passenger-sharing session from its bearer token. */
export async function resolvePassengerSession(db: Db, secret: string, token: string) {
  const parsed = await verifyToken(token, secret);
  if (!parsed) return null;
  const [s] = await db
    .select()
    .from(passengerTripSessions)
    .where(eq(passengerTripSessions.id, parsed.id))
    .limit(1);
  if (
    !s ||
    s.revokedAt ||
    s.expiresAt.getTime() <= Date.now() ||
    s.tokenHash !== (await sha256Hex(token))
  )
    return null;
  return s;
}

/**
 * Revoke a sharing session and recompute the public position without it.
 * Accepted GPS observations are retained for audit/debugging; revocation removes
 * the session from future aggregation immediately.
 */
export async function revokePassengerSession(
  db: Db,
  sink: LiveSink,
  session: { id: string; tripId: string },
) {
  await db
    .update(passengerTripSessions)
    .set({ revokedAt: new Date() })
    .where(eq(passengerTripSessions.id, session.id));
  await aggregateTripLocation(db, sink, session.tripId);
}
