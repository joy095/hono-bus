import { and, asc, eq, gte, lte } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import { BODY_LIMIT, DAY } from "../config/constants";
import {
  serviceStops,
  services,
  tripStopEvents,
  tripStopTimes,
  trips,
} from "../db/schema/platform-schema";
import { readJsonBody } from "../utils/body";
import { isServiceDate, isValidDateRange, isZonedDateTime, parseZonedTimestamp } from "../utils/dates";
import { takeLimit } from "../utils/rate-limit";

const RANGE_ERROR =
  "Provide valid from/to dates (YYYY-MM-DD), with a maximum range of 31 days";

/** GET /v1/services/:serviceId/trips — upcoming scheduled trips for a service. */
export async function listServiceTrips(c: AppContext) {
  const rows = await c
    .get("db")
    .select()
    .from(trips)
    .where(and(eq(trips.serviceId, param(c, "serviceId")), eq(trips.status, "scheduled")))
    .orderBy(asc(trips.scheduledDeparture))
    .limit(100);
  return c.json({ data: rows });
}

/** POST /v1/services/:serviceId/trips (signed-in) — add a departure to an active service. */
export async function createServiceTrip(c: AppContext) {
  const actor = c.get("user")!;
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.standard });
  if (
    !body ||
    (body.scheduledDeparture != null && !isZonedDateTime(body.scheduledDeparture)) ||
    (body.serviceDate != null && !isServiceDate(body.serviceDate))
  )
    return c.json(
      {
        error:
          "scheduledDeparture must include a timezone and serviceDate must be a valid YYYY-MM-DD date",
      },
      400,
    );

  const db = c.get("db");
  const serviceId = param(c, "serviceId");
  const [service] = await db
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.id, serviceId), eq(services.lifecycle, "active")))
    .limit(1);
  if (!service) return c.json({ error: "Verified service not found" }, 404);
  if (!(await takeLimit(db, `community-trip:${actor.id}`, 10, DAY)))
    return c.json({ error: "Daily trip submission limit reached" }, 429);

  if (body.scheduledDeparture) {
    const [duplicateTrip] = await db
      .select({ id: trips.id })
      .from(trips)
      .where(
        and(
          eq(trips.serviceId, serviceId),
          eq(trips.scheduledDeparture, new Date(body.scheduledDeparture)),
        ),
      )
      .limit(1);
    if (duplicateTrip)
      return c.json(
        { error: "A trip with this departure time already exists", tripId: duplicateTrip.id },
        409,
      );
  }

  const [trip] = await db
    .insert(trips)
    .values({
      id: crypto.randomUUID(),
      serviceId,
      scheduledDeparture: body.scheduledDeparture ? new Date(body.scheduledDeparture) : null,
      // Preserve the service's local operating date (important for overnight journeys).
      serviceDate:
        body.serviceDate ??
        (body.scheduledDeparture
          ? body.scheduledDeparture.slice(0, 10)
          : new Date().toISOString().slice(0, 10)),
      status: "scheduled",
      source: "community",
    })
    .returning();
  return c.json(
    {
      trip,
      message: "Community trip created; schedule is not an official operator announcement.",
    },
    201,
  );
}

/**
 * GET /v1/trips/:tripId/stops/timeline
 * Ordered stop list with scheduled and GPS-derived actual times for this trip.
 */
export async function getStopTimeline(c: AppContext) {
  const tripId = param(c, "tripId");
  const db = c.get("db");
  const [trip] = await db
    .select({ id: trips.id, serviceId: trips.serviceId, serviceDate: trips.serviceDate })
    .from(trips)
    .where(eq(trips.id, tripId))
    .limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);
  const rows = await db
    .select({
      stopId: serviceStops.id,
      name: serviceStops.name,
      latitude: serviceStops.latitude,
      longitude: serviceStops.longitude,
      sequence: serviceStops.sequence,
      stopType: serviceStops.stopType,
      scheduledArrivalAt: tripStopTimes.scheduledArrivalAt,
      scheduledDepartureAt: tripStopTimes.scheduledDepartureAt,
      actualArrivalAt: tripStopEvents.actualArrivalAt,
      actualDepartureAt: tripStopEvents.actualDepartureAt,
      arrivalMethod: tripStopEvents.arrivalMethod,
      arrivalConfidence: tripStopEvents.confidence,
    })
    .from(serviceStops)
    .leftJoin(
      tripStopTimes,
      and(eq(tripStopTimes.serviceStopId, serviceStops.id), eq(tripStopTimes.tripId, tripId)),
    )
    .leftJoin(
      tripStopEvents,
      and(eq(tripStopEvents.serviceStopId, serviceStops.id), eq(tripStopEvents.tripId, tripId)),
    )
    .where(eq(serviceStops.serviceId, trip.serviceId))
    .orderBy(asc(serviceStops.sequence));
  return c.json({ trip, data: rows });
}

/**
 * PUT /v1/trips/:tripId/stops/schedule (admin/moderator)
 * Atomically replaces the trip timetable. Stop IDs must belong to the trip's route.
 */
export async function saveStopSchedule(c: AppContext) {
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.tripData });
  if (!body || !Array.isArray(body.stops) || body.stops.length > 150)
    return c.json({ error: "stops must be an array with at most 150 entries" }, 400);

  const tripId = param(c, "tripId");
  const db = c.get("db");
  const [trip] = await db
    .select({ id: trips.id, serviceId: trips.serviceId })
    .from(trips)
    .where(eq(trips.id, tripId))
    .limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);

  const stopIds: number[] = body.stops.map((item: any) => Number(item?.stopId));
  if (
    stopIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
    new Set(stopIds).size !== stopIds.length
  )
    return c.json({ error: "Every stopId must be a unique positive integer" }, 400);

  const routeStops = await db
    .select({ id: serviceStops.id })
    .from(serviceStops)
    .where(eq(serviceStops.serviceId, trip.serviceId));
  const allowed = new Set(routeStops.map((stop) => stop.id));
  if (stopIds.some((id) => !allowed.has(id)))
    return c.json({ error: "A stop does not belong to this trip's route" }, 400);

  const rows: Array<typeof tripStopTimes.$inferInsert> = [];
  for (const item of body.stops as any[]) {
    if (!item || typeof item !== "object")
      return c.json({ error: "Invalid stop schedule timestamps" }, 400);
    const arrival = parseZonedTimestamp(item.scheduledArrivalAt);
    const departure = parseZonedTimestamp(item.scheduledDepartureAt);
    if (arrival === undefined || departure === undefined || (arrival && departure && departure < arrival))
      return c.json({ error: "Invalid stop schedule timestamps" }, 400);
    rows.push({
      tripId,
      serviceStopId: Number(item.stopId),
      scheduledArrivalAt: arrival,
      scheduledDepartureAt: departure,
      updatedAt: new Date(),
    });
  }
  await db.transaction(async (tx) => {
    await tx.delete(tripStopTimes).where(eq(tripStopTimes.tripId, tripId));
    if (rows.length) await tx.insert(tripStopTimes).values(rows);
  });
  return c.json({ saved: rows.length, tripId });
}

/**
 * GET /v1/services/:serviceId/trips/history?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Uses the service's local operating date, not the server's timezone.
 */
export async function getTripHistory(c: AppContext) {
  const from = c.req.query("from");
  const to = c.req.query("to");
  if (!isValidDateRange(from, to)) return c.json({ error: RANGE_ERROR }, 400);
  const rows = await c
    .get("db")
    .select({
      id: trips.id,
      serviceId: trips.serviceId,
      serviceDate: trips.serviceDate,
      scheduledDeparture: trips.scheduledDeparture,
      scheduledArrival: trips.scheduledArrival,
      status: trips.status,
      source: trips.source,
    })
    .from(trips)
    .where(
      and(
        eq(trips.serviceId, param(c, "serviceId")),
        gte(trips.serviceDate, from!),
        lte(trips.serviceDate, to!),
      ),
    )
    .orderBy(asc(trips.serviceDate), asc(trips.scheduledDeparture))
    .limit(500);
  return c.json({ from, to, data: rows });
}

/** GET /v1/services/:serviceId/trips/stops/history — every trip × stop in a date range, in one call. */
export async function getStopsHistory(c: AppContext) {
  const from = c.req.query("from");
  const to = c.req.query("to");
  if (!isValidDateRange(from, to)) return c.json({ error: RANGE_ERROR }, 400);
  const rows = await c
    .get("db")
    .select({
      tripId: trips.id,
      serviceDate: trips.serviceDate,
      scheduledDeparture: trips.scheduledDeparture,
      scheduledArrival: trips.scheduledArrival,
      tripStatus: trips.status,
      stopId: serviceStops.id,
      stopName: serviceStops.name,
      latitude: serviceStops.latitude,
      longitude: serviceStops.longitude,
      sequence: serviceStops.sequence,
      scheduledArrivalAt: tripStopTimes.scheduledArrivalAt,
      scheduledDepartureAt: tripStopTimes.scheduledDepartureAt,
      actualArrivalAt: tripStopEvents.actualArrivalAt,
      actualDepartureAt: tripStopEvents.actualDepartureAt,
      arrivalConfidence: tripStopEvents.confidence,
    })
    .from(trips)
    .innerJoin(serviceStops, eq(serviceStops.serviceId, trips.serviceId))
    .leftJoin(
      tripStopTimes,
      and(eq(tripStopTimes.tripId, trips.id), eq(tripStopTimes.serviceStopId, serviceStops.id)),
    )
    .leftJoin(
      tripStopEvents,
      and(eq(tripStopEvents.tripId, trips.id), eq(tripStopEvents.serviceStopId, serviceStops.id)),
    )
    .where(
      and(
        eq(trips.serviceId, param(c, "serviceId")),
        gte(trips.serviceDate, from!),
        lte(trips.serviceDate, to!),
      ),
    )
    .orderBy(asc(trips.serviceDate), asc(trips.scheduledDeparture), asc(serviceStops.sequence))
    .limit(10_000);
  return c.json({ from, to, data: rows });
}
