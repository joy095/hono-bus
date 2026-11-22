import { and, asc, eq } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import { BODY_LIMIT, SERVICE_TYPES } from "../config/constants";
import { auditLogs, serviceStops, services, trips } from "../db/schema/platform-schema";
import { readJsonBody } from "../utils/body";
import { isUniqueViolation } from "../utils/db-errors";
import { isText, norm } from "../utils/text";
import { validStops } from "../utils/validators";

const STOP_RULES = { min: 2, max: 100, nameMax: 160 } as const;

// ---------------------------------------------------------------------------------
// Public discovery
// ---------------------------------------------------------------------------------

/** GET /v1/services?origin=&destination= — community-verified / active services. */
export async function listServices(c: AppContext) {
  const origin = c.req.query("origin");
  const destination = c.req.query("destination");
  const filters = [eq(services.lifecycle, "active")];
  if (origin) filters.push(eq(services.normalisedOrigin, norm(origin)));
  if (destination) filters.push(eq(services.normalisedDestination, norm(destination)));
  const rows = await c
    .get("db")
    .select({
      id: services.id,
      name: services.name,
      origin: services.origin,
      destination: services.destination,
      serviceType: services.serviceType,
      departureTime: services.departureTime,
      verificationStatus: services.verificationStatus,
      source: services.source,
    })
    .from(services)
    .where(and(...filters))
    .limit(100);
  return c.json({ data: rows });
}

/** GET /v1/services/:serviceId/stops — ordered stops of an active service. */
export async function listServiceStops(c: AppContext) {
  const rows = await c
    .get("db")
    .select({
      id: serviceStops.id,
      name: serviceStops.name,
      latitude: serviceStops.latitude,
      longitude: serviceStops.longitude,
      sequence: serviceStops.sequence,
      stopType: serviceStops.stopType,
    })
    .from(serviceStops)
    .innerJoin(services, eq(services.id, serviceStops.serviceId))
    .where(
      and(
        eq(serviceStops.serviceId, param(c, "serviceId")),
        eq(services.lifecycle, "active"),
      ),
    )
    .orderBy(asc(serviceStops.sequence));
  return c.json({ data: rows });
}

// ---------------------------------------------------------------------------------
// Authenticated management (creator or admin)
// ---------------------------------------------------------------------------------

/** Load a service and tell whether `user` may manage it (creator or admin). */
async function loadManageable(c: AppContext, serviceId: string) {
  const user = c.get("user")!;
  const [service] = await c
    .get("db")
    .select({ id: services.id, createdBy: services.createdBy })
    .from(services)
    .where(eq(services.id, serviceId))
    .limit(1);
  if (!service) return { service: null, allowed: false };
  return { service, allowed: service.createdBy === user.id || user.role === "admin" };
}

/** POST /v1/services — create a service and its ordered stops atomically. */
export async function createService(c: AppContext) {
  const user = c.get("user")!;
  const b = await readJsonBody(c, { maxBytes: BODY_LIMIT.management });
  if (
    !b ||
    !isText(b.name, 160) ||
    !isText(b.origin, 120) ||
    !isText(b.destination, 120) ||
    !isText(b.serviceType, 40) ||
    !SERVICE_TYPES.has(b.serviceType) ||
    !validStops(b.stops, STOP_RULES)
  )
    return c.json(
      {
        error:
          "name, origin, destination, valid serviceType and at least two ordered stops are required",
      },
      400,
    );
  if (b.departureTime != null && !isText(b.departureTime, 80))
    return c.json({ error: "Invalid departureTime" }, 400);

  const db = c.get("db");
  const id = crypto.randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(services).values({
        id,
        name: b.name.trim(),
        normalisedName: norm(b.name),
        origin: b.origin.trim(),
        normalisedOrigin: norm(b.origin),
        destination: b.destination.trim(),
        normalisedDestination: norm(b.destination),
        serviceType: b.serviceType,
        departureTime: b.departureTime?.trim() ?? null,
        lifecycle: "active",
        verificationStatus: "owner_created",
        source: "authenticated_user",
        createdBy: user.id,
      });
      await tx.insert(serviceStops).values(
        b.stops.map((s: any, i: number) => ({
          serviceId: id,
          name: s.name.trim(),
          latitude: s.latitude ?? null,
          longitude: s.longitude ?? null,
          sequence: i + 1,
          stopType: s.stopType ?? "both",
        })),
      );
      await tx.insert(auditLogs).values({
        id: crypto.randomUUID(),
        actorUserId: user.id,
        action: "service.created",
        entityType: "service",
        entityId: id,
        metadata: { stops: b.stops.length },
      });
    });
  } catch (e) {
    if (isUniqueViolation(e))
      return c.json({ error: "A service with the same name and route already exists" }, 409);
    throw e;
  }
  const stops = await db
    .select()
    .from(serviceStops)
    .where(eq(serviceStops.serviceId, id))
    .orderBy(asc(serviceStops.sequence));
  return c.json(
    {
      serviceId: id,
      service: {
        id,
        name: b.name.trim(),
        origin: b.origin.trim(),
        destination: b.destination.trim(),
        serviceType: b.serviceType,
        verificationStatus: "owner_created",
      },
      stops,
    },
    201,
  );
}

/** PATCH /v1/services/:serviceId — update editable metadata (ownership checked every time). */
export async function updateService(c: AppContext) {
  const user = c.get("user")!;
  const serviceId = param(c, "serviceId");
  const access = await loadManageable(c, serviceId);
  if (!access.service) return c.json({ error: "Service not found" }, 404);
  if (!access.allowed)
    return c.json({ error: "Only the creator or an admin can manage this service" }, 403);
  const b = await readJsonBody(c, { maxBytes: BODY_LIMIT.management });
  if (!b || Object.keys(b).length === 0)
    return c.json({ error: "A JSON patch body is required" }, 400);

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  const textFields = [
    ["name", "name", "normalisedName", 160],
    ["origin", "origin", "normalisedOrigin", 120],
    ["destination", "destination", "normalisedDestination", 120],
  ] as const;
  for (const [key, column, normColumn, max] of textFields) {
    if (b[key] !== undefined) {
      if (!isText(b[key], max)) return c.json({ error: `Invalid ${key}` }, 400);
      patch[column] = b[key].trim();
      patch[normColumn] = norm(b[key]);
    }
  }
  if (b.serviceType !== undefined) {
    if (!SERVICE_TYPES.has(b.serviceType))
      return c.json({ error: "Invalid serviceType" }, 400);
    patch.serviceType = b.serviceType;
  }
  if (b.departureTime !== undefined) {
    if (b.departureTime !== null && !isText(b.departureTime, 80))
      return c.json({ error: "Invalid departureTime" }, 400);
    patch.departureTime = b.departureTime?.trim() ?? null;
  }

  const db = c.get("db");
  try {
    await db.update(services).set(patch).where(eq(services.id, serviceId));
  } catch (e) {
    if (isUniqueViolation(e))
      return c.json({ error: "Another service already uses this name and route" }, 409);
    throw e;
  }
  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    actorUserId: user.id,
    action: "service.updated",
    entityType: "service",
    entityId: serviceId,
    metadata: { fields: Object.keys(b) },
  });
  return c.json({ updated: true, serviceId });
}

/**
 * PUT /v1/services/:serviceId/stops — replace route stops in one transaction.
 * Stop IDs are regenerated and must not be used as external identifiers.
 */
export async function replaceServiceStops(c: AppContext) {
  const user = c.get("user")!;
  const serviceId = param(c, "serviceId");
  const access = await loadManageable(c, serviceId);
  if (!access.service) return c.json({ error: "Service not found" }, 404);
  if (!access.allowed)
    return c.json({ error: "Only the creator or an admin can manage this route" }, 403);
  const b = await readJsonBody(c, { maxBytes: BODY_LIMIT.management });
  if (!b || !validStops(b.stops, STOP_RULES))
    return c.json({ error: "stops must contain 2-100 valid ordered stop objects" }, 400);

  const db = c.get("db");
  const [existingTrip] = await db
    .select({ id: trips.id })
    .from(trips)
    .where(eq(trips.serviceId, serviceId))
    .limit(1);
  if (existingTrip)
    return c.json(
      {
        error:
          "Route stops are immutable after trips have been created; create a new service revision to preserve trip history",
      },
      409,
    );
  await db.transaction(async (tx) => {
    await tx.delete(serviceStops).where(eq(serviceStops.serviceId, serviceId));
    await tx.insert(serviceStops).values(
      b.stops.map((s: any, i: number) => ({
        serviceId,
        name: s.name.trim(),
        latitude: s.latitude ?? null,
        longitude: s.longitude ?? null,
        sequence: i + 1,
        stopType: s.stopType ?? "both",
      })),
    );
    await tx.insert(auditLogs).values({
      id: crypto.randomUUID(),
      actorUserId: user.id,
      action: "service.route_replaced",
      entityType: "service",
      entityId: serviceId,
      metadata: { stops: b.stops.length },
    });
  });
  return c.json({ updated: true, serviceId, stopCount: b.stops.length });
}

/** DELETE /v1/services/:serviceId — soft archive; trip and location history is preserved. */
export async function archiveService(c: AppContext) {
  const user = c.get("user")!;
  const serviceId = param(c, "serviceId");
  const access = await loadManageable(c, serviceId);
  if (!access.service) return c.json({ error: "Service not found" }, 404);
  if (!access.allowed)
    return c.json({ error: "Only the creator or an admin can archive this service" }, 403);
  const db = c.get("db");
  await db
    .update(services)
    .set({ lifecycle: "archived", updatedAt: new Date() })
    .where(eq(services.id, serviceId));
  await db
    .update(trips)
    .set({ status: "cancelled" })
    .where(and(eq(trips.serviceId, serviceId), eq(trips.status, "scheduled")));
  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    actorUserId: user.id,
    action: "service.archived",
    entityType: "service",
    entityId: serviceId,
    metadata: {},
  });
  return c.json({ archived: true, serviceId });
}
