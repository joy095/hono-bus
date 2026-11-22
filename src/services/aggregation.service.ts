import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { SAMPLE_FRESH_MS } from "../config/constants";
import {
  busLiveLocations,
  gpsUpdates,
  passengerTripSessions,
  tripLocationHistory,
} from "../db/schema/platform-schema";
import { distanceM, median } from "../utils/geo";
import type { LiveSink } from "./live-hub.service";
import type { PublicLocation } from "../live/trip-live-hub";
import { updateStopEvents } from "./stop-events.service";

/** Drop the live position and notify subscribers that the bus is no longer live. */
async function clearLive(db: Db, sink: LiveSink, tripId: string) {
  await db.delete(busLiveLocations).where(eq(busLiveLocations.tripId, tripId));
  await sink.unavailable(tripId);
  return null;
}

/**
 * Aggregate fresh, independent passenger samples into a privacy-safe bus position,
 * persist it, derive stop events, and push it to live subscribers.
 * Returns null (and clears the live position) when fewer than two independent
 * contributors agree.
 */
export async function aggregateTripLocation(
  db: Db,
  sink: LiveSink,
  tripId: string,
): Promise<PublicLocation | null> {
  const now = Date.now();
  const cutoff = new Date(now - SAMPLE_FRESH_MS);
  const rows = await db
    .select({
      sessionId: gpsUpdates.sessionId,
      contributorHash: passengerTripSessions.contributorHash,
      userId: passengerTripSessions.userId,
      latitude: gpsUpdates.latitude,
      longitude: gpsUpdates.longitude,
      accuracyM: gpsUpdates.accuracyM,
      speedKmh: gpsUpdates.speedKmh,
      recordedAt: gpsUpdates.recordedAt,
    })
    .from(gpsUpdates)
    .innerJoin(passengerTripSessions, eq(passengerTripSessions.id, gpsUpdates.sessionId))
    .where(
      and(
        eq(gpsUpdates.tripId, tripId),
        gt(gpsUpdates.receivedAt, cutoff),
        gt(passengerTripSessions.expiresAt, new Date(now)),
        isNull(passengerTripSessions.revokedAt),
      ),
    )
    .orderBy(desc(gpsUpdates.recordedAt))
    .limit(300);

  // One signed-in account or one privacy-preserving guest IP bucket counts once, not once per session.
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = row.userId ? `user:${row.userId}` : `guest:${row.contributorHash}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  const samples = [...latest.values()];
  if (!samples.length) return clearLive(db, sink, tripId);

  // Median coordinates reduce the influence of isolated GPS outliers before clustering.
  const mlat = median(samples.map((x) => x.latitude));
  const mlng = median(samples.map((x) => x.longitude));
  // Reject points far from the median cluster using each device's reported accuracy.
  const usable = samples.filter(
    (x) => distanceM(mlat, mlng, x.latitude, x.longitude) <= Math.max(250, x.accuracyM * 3),
  );
  // Never publish an individual's position as a bus position: require two independent contributors.
  if (usable.length < 2) return clearLive(db, sink, tripId);

  let sw = 0,
    lat = 0,
    lng = 0,
    accuracy = 0;
  // Weight more accurate devices more strongly; this produces one approximate public bus location.
  for (const x of usable) {
    const w = 1 / Math.max(10, x.accuracyM) ** 2;
    sw += w;
    lat += x.latitude * w;
    lng += x.longitude * w;
    accuracy += x.accuracyM * w;
  }
  const contributors = usable.length;
  const spread = Math.max(
    ...usable.map((x) => distanceM(lat / sw, lng / sw, x.latitude, x.longitude)),
  );
  // Confidence depends on independent contributor count and how tightly their positions agree.
  const confidence: "low" | "medium" | "high" =
    contributors >= 4 && spread <= 150
      ? "high"
      : contributors >= 2 && spread <= 300
        ? "medium"
        : "low";
  // Numeric confidence is a transparent quality score, not a probability that the bus is truly there.
  const meanAccuracy = accuracy / sw;
  const freshnessMs = Math.max(0, now - Math.max(...usable.map((x) => x.recordedAt.getTime())));
  const contributorScore = Math.min(1, contributors / 5);
  const agreementScore = Math.exp(-spread / 300);
  const accuracyScore = Math.max(0, Math.min(1, 1 - meanAccuracy / 150));
  const freshnessScore = Math.max(0, 1 - freshnessMs / SAMPLE_FRESH_MS);
  const confidencePercentage = Math.round(
    100 *
      (0.35 * contributorScore +
        0.3 * agreementScore +
        0.2 * accuracyScore +
        0.15 * freshnessScore),
  );
  const location = {
    tripId,
    latitude: lat / sw,
    longitude: lng / sw,
    accuracyM: accuracy / sw,
    confidence,
    confidencePercentage,
    contributorBand: (contributors >= 4 ? "4+" : contributors >= 2 ? "2-3" : "1") as
      | "4+"
      | "2-3"
      | "1",
    lastUpdatedAt: new Date(now).toISOString(),
  };
  await db
    .insert(busLiveLocations)
    .values({ ...location, lastUpdatedAt: new Date(now) })
    .onConflictDoUpdate({
      target: busLiveLocations.tripId,
      set: {
        latitude: location.latitude,
        longitude: location.longitude,
        accuracyM: location.accuracyM,
        confidence: location.confidence,
        confidencePercentage: location.confidencePercentage,
        contributorBand: location.contributorBand,
        lastUpdatedAt: new Date(now),
      },
    });
  // Persist the public aggregate separately from raw contributor samples. This is the
  // location-history feed exposed to passengers; it cannot reveal a contributor's route.
  const gpsObservedAt = new Date(Math.max(...usable.map((s) => s.recordedAt.getTime())));
  await db.insert(tripLocationHistory).values({
    tripId,
    latitude: location.latitude,
    longitude: location.longitude,
    accuracyM: location.accuracyM,
    confidence: location.confidence,
    confidencePercentage: location.confidencePercentage,
    contributorBand: location.contributorBand,
    observedAt: gpsObservedAt,
  });
  await updateStopEvents(
    db,
    tripId,
    location.latitude,
    location.longitude,
    location.confidence,
    gpsObservedAt,
  );
  await sink.publish(location);
  return location;
}
