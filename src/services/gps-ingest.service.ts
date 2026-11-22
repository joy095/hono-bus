import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  MAX_ACCURACY_M,
  MAX_SPEED_KMH,
  MIN_SAMPLE_INTERVAL_MS,
} from "../config/constants";
import { gpsUpdates } from "../db/schema/platform-schema";
import type { PublicLocation } from "../live/trip-live-hub";
import { distanceM } from "../utils/geo";
import { isFiniteNum, isLatitude, isLongitude } from "../utils/validators";
import { aggregateTripLocation } from "./aggregation.service";
import type { LiveSink } from "./live-hub.service";
import { checkNearRoute, type RouteGuard } from "./route-proximity.service";

export type IngestResult =
  | {
      ok: true;
      location: PublicLocation | null;
    }
  | {
      ok: false;
      status: 400 | 403 | 409 | 422 | 429;
      error: string;
      /** Machine-readable reason for route rejections. */
      code?: "outside_route" | "route_unavailable";
      distanceToRouteM?: number;
    };

/**
 * Validate and store one GPS sample from a trip-session contributor, then
 * re-aggregate and push the public position through `sink`.
 * Rules are unchanged from the former HTTP endpoint; `status` mirrors the old HTTP codes.
 */
export async function ingestGpsSample(
  db: Db,
  sink: LiveSink,
  session: { id: string; tripId: string },
  b: Record<string, any>,
  route: RouteGuard,
): Promise<IngestResult> {
  if (
    !isLatitude(b.latitude) ||
    !isLongitude(b.longitude) ||
    !isFiniteNum(b.accuracyM) ||
    b.accuracyM <= 0 ||
    b.accuracyM > MAX_ACCURACY_M ||
    (b.speedKmh !== undefined &&
      (!isFiniteNum(b.speedKmh) || b.speedKmh < 0 || b.speedKmh > MAX_SPEED_KMH))
  )
    return { ok: false, status: 400, error: "Invalid GPS sample" };

  // Only riders near this trip's route may feed it (Bengaluru–Pune accepts nobody from Kolkata–Siliguri).
  const near = checkNearRoute(route, b.latitude, b.longitude);
  if (!near.ok)
    return near.code === "route_unavailable"
      ? {
          ok: false,
          status: 422,
          code: near.code,
          error: "This trip's route has no GPS coordinates, so live sharing is unavailable",
        }
      : {
          ok: false,
          status: 403,
          code: near.code,
          error: "You are not near this trip's route",
          distanceToRouteM: Math.round(near.distanceM ?? 0),
        };

  const now = Date.now();
  const recordedAt = new Date(b.recordedAt ?? now);
  if (
    !Number.isFinite(recordedAt.getTime()) ||
    recordedAt.getTime() > now + 15_000 ||
    now - recordedAt.getTime() > 120_000
  )
    return { ok: false, status: 400, error: "GPS sample is stale or from the future" };

  const [last] = await db
    .select()
    .from(gpsUpdates)
    .where(eq(gpsUpdates.sessionId, session.id))
    .orderBy(desc(gpsUpdates.recordedAt))
    .limit(1);
  if (last) {
    if (recordedAt.getTime() <= last.recordedAt.getTime())
      return { ok: false, status: 409, error: "Duplicate or out-of-order GPS sample" };
    const elapsedMs = recordedAt.getTime() - last.recordedAt.getTime();
    if (elapsedMs < MIN_SAMPLE_INTERVAL_MS)
      return { ok: false, status: 429, error: "GPS samples are arriving too quickly" };
    const moved = distanceM(last.latitude, last.longitude, b.latitude, b.longitude);
    if (moved / 1000 / (elapsedMs / 3_600_000) > MAX_SPEED_KMH + 20)
      return { ok: false, status: 422, error: "Implausible GPS movement" };
  }

  await db.insert(gpsUpdates).values({
    id: crypto.randomUUID(),
    tripId: session.tripId,
    sessionId: session.id,
    latitude: b.latitude,
    longitude: b.longitude,
    accuracyM: b.accuracyM,
    speedKmh: b.speedKmh ?? null,
    recordedAt,
    receivedAt: new Date(),
  });
  const location = await aggregateTripLocation(db, sink, session.tripId);
  return { ok: true, location };
}
