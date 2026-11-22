import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import {
  BODY_LIMIT,
  HOUR,
  SAMPLE_FRESH_MS,
  TRIP_SESSION_TTL_MS,
  WS_AUTH_PROTOCOL,
} from "../config/constants";
import {
  busLiveLocations,
  passengerTripSessions,
  tripLocationHistory,
  trips,
} from "../db/schema/platform-schema";
import {
  closeContributorSockets,
  hubSink,
  markLocationUnavailable,
  openContributorSocket,
  openSubscriberSocket,
  publishLocation,
} from "../services/live-hub.service";
import {
  resolvePassengerSession,
  revokePassengerSession,
} from "../services/passenger-session.service";
import {
  checkNearRoute,
  loadTripRoute,
  routeCorridorM,
} from "../services/route-proximity.service";
import { isLatitude, isLongitude } from "../utils/validators";
import { readJsonBody } from "../utils/body";
import { sha256Hex } from "../utils/crypto";
import { clientIp, contributorHash as makeContributorHash } from "../utils/identity";
import { takeLimit } from "../utils/rate-limit";
import { signToken } from "../utils/tokens";

/**
 * POST /v1/trips/:tripId/join
 * Explicit opt-in creates a trip-scoped bearer token. Login is optional; consent is not.
 * The rider must also send their current `latitude`/`longitude` and be near the trip's route;
 * the same check is repeated for every GPS sample on the WebSocket.
 */
export async function joinTrip(c: AppContext) {
  // Content-Type is not enforced here so a native client that omits it still works.
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.tracking, requireJsonContentType: false });
  if (!body) return c.json({ error: "Invalid or oversized JSON" }, 400);
  if (body.consent !== true)
    return c.json({ error: "Explicit location-sharing consent is required" }, 400);

  if (!isLatitude(body.latitude) || !isLongitude(body.longitude))
    return c.json({ error: "Current latitude and longitude are required" }, 400);

  const tripId = param(c, "tripId");
  const db = c.get("db");
  const [trip] = await db
    .select({ id: trips.id, status: trips.status })
    .from(trips)
    .where(eq(trips.id, tripId))
    .limit(1);
  if (!trip || ["cancelled", "arrived", "completed"].includes(trip.status))
    return c.json({ error: "Trip unavailable for tracking" }, 404);

  // Proximity gate: only people near this trip's route may share its live location.
  const corridorM = routeCorridorM(c.env);
  const near = checkNearRoute(
    { points: await loadTripRoute(db, tripId), corridorM },
    body.latitude,
    body.longitude,
  );
  if (!near.ok)
    return near.code === "route_unavailable"
      ? c.json(
          {
            error: "This trip's route has no GPS coordinates, so live sharing is unavailable",
            code: near.code,
          },
          422,
        )
      : c.json(
          {
            error: "You are not near this trip's route",
            code: near.code,
            distanceToRouteM: Math.round(near.distanceM ?? 0),
            allowedWithinM: corridorM,
          },
          403,
        );

  const user = c.get("user");
  if (user?.banned) return c.json({ error: "Account disabled" }, 403);

  const secret = c.env.BETTER_AUTH_SECRET;
  const contributor = await makeContributorHash(secret, clientIp(c));
  if (!(await takeLimit(db, `trip-join:${contributor}:${tripId}`, 5, HOUR)))
    return c.json({ error: "Too many tracking sessions from this network. Try later." }, 429);

  if (user?.id) {
    const [active] = await db
      .select({ id: passengerTripSessions.id })
      .from(passengerTripSessions)
      .where(
        and(
          eq(passengerTripSessions.tripId, tripId),
          eq(passengerTripSessions.userId, user.id),
          isNull(passengerTripSessions.revokedAt),
          gt(passengerTripSessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (active)
      return c.json(
        { error: "This account already has an active sharing session for this trip" },
        409,
      );
  }

  const id = crypto.randomUUID();
  const exp = Date.now() + TRIP_SESSION_TTL_MS;
  const token = await signToken(id, exp, secret);
  await db.insert(passengerTripSessions).values({
    id,
    tripId,
    userId: user?.id ?? null,
    contributorHash: contributor,
    tokenHash: await sha256Hex(token),
    consentedAt: new Date(),
    expiresAt: new Date(exp),
  });
  return c.json(
    {
      sessionId: id,
      tripSessionToken: token,
      expiresAt: new Date(exp).toISOString(),
      scope: "aggregated_trip_location_only",
      locationSocket: `/api/v1/trips/${tripId}/location/ws`,
      routeCorridorM: corridorM,
      stopEndpoint: `/api/v1/trip-sessions/${id}/stop`,
    },
    201,
  );
}

/**
 * GET /v1/trips/:tripId/location/ws — WebSocket upload of GPS samples (replaces POST /location).
 *
 * The trip-session token is verified here, before the upgrade, so an invalid caller gets a plain
 * HTTP 401 and never opens a socket. Send it as the `x-trip-session` header (native apps) or, for
 * browsers that cannot set headers, as the subprotocol pair `["trip-session", "<token>"]`.
 * Tokens are never accepted in the query string (they would end up in access logs).
 */
export async function locationSocket(c: AppContext) {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    return c.json({ error: "Expected WebSocket upgrade" }, 426);

  const offered = c.req.header("sec-websocket-protocol") ?? null;
  const protocols = (offered ?? "").split(",").map((p) => p.trim());
  const token =
    c.req.header("x-trip-session") ??
    (protocols.includes(WS_AUTH_PROTOCOL)
      ? (protocols.find((p) => p && p !== WS_AUTH_PROTOCOL) ?? "")
      : "");

  const tripId = param(c, "tripId");
  const db = c.get("db");
  const session = await resolvePassengerSession(db, c.env.BETTER_AUTH_SECRET, token);
  if (!session || session.tripId !== tripId)
    return c.json({ error: "Invalid, expired, or mismatched trip session" }, 401);

  const [trip] = await db
    .select({ status: trips.status })
    .from(trips)
    .where(eq(trips.id, tripId))
    .limit(1);
  if (!trip || ["cancelled", "arrived", "completed"].includes(trip.status))
    return c.json({ error: "Trip unavailable for tracking" }, 404);

  // Guard against reconnect storms from a misbehaving client.
  if (!(await takeLimit(db, `trip-ws:${session.id}`, 60, HOUR)))
    return c.json({ error: "Too many connection attempts. Try later." }, 429);

  return openContributorSocket(c.env, tripId, session, offered);
}

/** POST /v1/trip-sessions/:sessionId/stop (x-trip-session) — stop sharing; revokes the session. */
export async function stopSession(c: AppContext) {
  const db = c.get("db");
  const session = await resolvePassengerSession(
    db,
    c.env.BETTER_AUTH_SECRET,
    c.req.header("x-trip-session") ?? "",
  );
  if (!session || session.id !== param(c, "sessionId"))
    return c.json({ error: "Invalid trip session" }, 401);
  await revokePassengerSession(db, hubSink(c.env), session);
  // Release the contributor socket (if any) so the connection does not outlive the session.
  try {
    await closeContributorSockets(c.env, session.tripId, session.id);
  } catch {
    /* the hub also closes it on idle / expiry */
  }
  return c.json({ stopped: true });
}

/**
 * GET /v1/trips/:tripId/live/ws — the ONLY way to read the live bus position (read-only WebSocket).
 * Idle viewers (no `ping` for 75 s) are disconnected by the hub.
 */
export async function liveSocket(c: AppContext) {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    return c.json({ error: "Expected WebSocket upgrade" }, 426);
  const tripId = param(c, "tripId");
  const db = c.get("db");
  // Reconnect-storm guard for viewers (per network, per trip).
  const viewer = await makeContributorHash(c.env.BETTER_AUTH_SECRET, clientIp(c));
  if (!(await takeLimit(db, `trip-live-ws:${viewer}:${tripId}`, 300, HOUR)))
    return c.json({ error: "Too many connection attempts. Try later." }, 429);
  const [trip] = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);
  const [row] = await db
    .select()
    .from(busLiveLocations)
    .where(eq(busLiveLocations.tripId, tripId))
    .limit(1);
  try {
    if (row && Date.now() - row.lastUpdatedAt.getTime() <= SAMPLE_FRESH_MS)
      await publishLocation(c.env, {
        ...row,
        contributorBand: row.contributorBand as "1" | "2-3" | "4+",
        confidence: row.confidence as "low" | "medium" | "high",
        lastUpdatedAt: row.lastUpdatedAt.toISOString(),
      });
    else await markLocationUnavailable(c.env, tripId);
  } catch {
    /* the DO's durable snapshot will be sent if it is already available */
  }
  return openSubscriberSocket(c.env, tripId);
}

/** GET /v1/trips/:tripId/location-history?limit= — anonymised aggregate snapshots only. */
export async function getLocationHistory(c: AppContext) {
  const limitRaw = Number(c.req.query("limit") ?? 500);
  const limit = Number.isFinite(limitRaw) ? Math.min(2000, Math.max(1, Math.floor(limitRaw))) : 500;
  const rows = await c
    .get("db")
    .select({
      latitude: tripLocationHistory.latitude,
      longitude: tripLocationHistory.longitude,
      accuracyM: tripLocationHistory.accuracyM,
      confidence: tripLocationHistory.confidence,
      confidencePercentage: tripLocationHistory.confidencePercentage,
      contributorBand: tripLocationHistory.contributorBand,
      observedAt: tripLocationHistory.observedAt,
    })
    .from(tripLocationHistory)
    .where(eq(tripLocationHistory.tripId, param(c, "tripId")))
    .orderBy(desc(tripLocationHistory.observedAt))
    .limit(limit);
  return c.json({ data: rows.reverse() });
}
