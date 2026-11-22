import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import type { Env } from "../config/env";
import { ROUTE_CORRIDOR_M } from "../config/constants";
import { serviceStops, trips } from "../db/schema/platform-schema";
import { distanceToPolylineM } from "../utils/geo";

export type RoutePoint = { latitude: number; longitude: number };

export type RouteGuard = {
  points: RoutePoint[];
  /** Maximum allowed distance (metres) between a sample and the route line. */
  corridorM: number;
};

export type RouteCheck =
  | { ok: true; distanceM: number }
  | { ok: false; code: "outside_route" | "route_unavailable"; distanceM?: number };

/** Corridor width: `ROUTE_CORRIDOR_M` env override (>= 500 m), else the default. */
export function routeCorridorM(env: Pick<Env, "ROUTE_CORRIDOR_M">) {
  const n = Number(env.ROUTE_CORRIDOR_M);
  return Number.isFinite(n) && n >= 500 ? n : ROUTE_CORRIDOR_M;
}

/** Ordered stop coordinates of the service a trip runs on (stops without coordinates are skipped). */
export async function loadTripRoute(db: Db, tripId: string): Promise<RoutePoint[]> {
  const rows = await db
    .select({ latitude: serviceStops.latitude, longitude: serviceStops.longitude })
    .from(trips)
    .innerJoin(serviceStops, eq(serviceStops.serviceId, trips.serviceId))
    .where(eq(trips.id, tripId))
    .orderBy(asc(serviceStops.sequence));
  return rows.flatMap((r) =>
    r.latitude == null || r.longitude == null
      ? []
      : [{ latitude: r.latitude, longitude: r.longitude }],
  );
}

/**
 * Is this position close enough to the trip's route to contribute to it?
 * Fails closed: a trip whose route has no coordinates cannot accept location sharing.
 */
export function checkNearRoute(guard: RouteGuard, latitude: number, longitude: number): RouteCheck {
  if (!guard.points.length) return { ok: false, code: "route_unavailable" };
  const distanceM = distanceToPolylineM(latitude, longitude, guard.points);
  return distanceM <= guard.corridorM
    ? { ok: true, distanceM }
    : { ok: false, code: "outside_route", distanceM };
}
