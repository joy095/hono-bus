import { and, asc, desc, eq, gte } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  serviceStops,
  tripLocationHistory,
  tripStopEvents,
  trips,
} from "../db/schema/platform-schema";
import { distanceM } from "../utils/geo";

const ARRIVE_RADIUS_M = 120;
const DEPART_RADIUS_M = 250;
const MIN_SPAN_MS = 5_000;

/**
 * Convert an aggregated bus position into actual stop arrival/departure events.
 * The stop geofence is evaluated against the public aggregate, never against an
 * individual passenger device. Arrival and departure radii differ to provide
 * hysteresis and avoid GPS jitter repeatedly opening/closing a stop event.
 */
export async function updateStopEvents(
  db: Db,
  tripId: string,
  latitude: number,
  longitude: number,
  confidence: string,
  observedAt: Date,
) {
  const [trip] = await db
    .select({ serviceId: trips.serviceId })
    .from(trips)
    .where(eq(trips.id, tripId))
    .limit(1);
  if (!trip) return;
  const stops = await db
    .select()
    .from(serviceStops)
    .where(eq(serviceStops.serviceId, trip.serviceId))
    .orderBy(asc(serviceStops.sequence));
  const existing = await db
    .select()
    .from(tripStopEvents)
    .where(eq(tripStopEvents.tripId, tripId));
  const byStop = new Map(existing.map((event) => [event.serviceStopId, event]));

  // Require repeated aggregate observations spanning at least five seconds. This reduces
  // false arrivals caused by a single noisy coordinate or a bus passing near a stop.
  const recent = await db
    .select({
      latitude: tripLocationHistory.latitude,
      longitude: tripLocationHistory.longitude,
      observedAt: tripLocationHistory.observedAt,
    })
    .from(tripLocationHistory)
    .where(
      and(
        eq(tripLocationHistory.tripId, tripId),
        gte(tripLocationHistory.observedAt, new Date(observedAt.getTime() - 90_000)),
      ),
    )
    .orderBy(desc(tripLocationHistory.observedAt))
    .limit(10);

  const arrivalCandidates = stops
    .flatMap((stop) => {
      if (stop.latitude == null || stop.longitude == null) return [];
      const near = recent.filter(
        (s) =>
          distanceM(stop.latitude!, stop.longitude!, s.latitude, s.longitude) <=
          ARRIVE_RADIUS_M,
      );
      const times = near.map((s) => s.observedAt.getTime());
      if (times.length < 2 || Math.max(...times) - Math.min(...times) < MIN_SPAN_MS)
        return [];
      return [
        {
          stopId: stop.id,
          distance: distanceM(latitude, longitude, stop.latitude, stop.longitude),
          arrivalAt: new Date(Math.min(...times)),
        },
      ];
    })
    .filter((candidate) => candidate.distance <= ARRIVE_RADIUS_M)
    .sort((a, b) => a.distance - b.distance);
  const nearestArrival = arrivalCandidates[0];

  for (const stop of stops) {
    if (stop.latitude == null || stop.longitude == null) continue;
    const distance = distanceM(latitude, longitude, stop.latitude, stop.longitude);
    const event = byStop.get(stop.id);
    if (!event && nearestArrival?.stopId === stop.id) {
      // The unique (trip_id, service_stop_id) key makes concurrent GPS submissions safe.
      await db
        .insert(tripStopEvents)
        .values({
          tripId,
          serviceStopId: stop.id,
          actualArrivalAt: nearestArrival.arrivalAt,
          arrivalMethod: "gps_geofence",
          confidence: confidence === "high" ? 0.9 : confidence === "medium" ? 0.7 : 0.5,
          createdAt: observedAt,
          updatedAt: observedAt,
        })
        .onConflictDoNothing();
    } else if (event?.actualArrivalAt && !event.actualDepartureAt) {
      // Only samples after arrival can confirm departure; require two observations outside
      // the larger radius to avoid toggling due to GPS drift around the stop boundary.
      const arrivedAt = event.actualArrivalAt;
      const outside = recent.filter(
        (s) =>
          s.observedAt > arrivedAt &&
          distanceM(stop.latitude!, stop.longitude!, s.latitude, s.longitude) >=
            DEPART_RADIUS_M,
      );
      const outsideTimes = outside.map((s) => s.observedAt.getTime());
      if (
        distance >= DEPART_RADIUS_M &&
        outsideTimes.length >= 2 &&
        Math.max(...outsideTimes) - Math.min(...outsideTimes) >= MIN_SPAN_MS
      ) {
        await db
          .update(tripStopEvents)
          .set({
            actualDepartureAt: new Date(Math.min(...outsideTimes)),
            updatedAt: observedAt,
          })
          .where(eq(tripStopEvents.id, event.id));
      }
    }
  }
}
