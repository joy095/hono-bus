import { Hono } from "hono";
import type { AppEnv } from "../config/env";
import {
  archiveService,
  createService,
  listServiceStops,
  listServices,
  replaceServiceStops,
  updateService,
} from "../controllers/service.controller";
import {
  createServiceTrip,
  getStopsHistory,
  getTripHistory,
  listServiceTrips,
} from "../controllers/trip.controller";
import { requireAuth } from "../middleware/auth";

/** Bus services, their stops and trips. Mounted at /api/v1/services */
export const serviceRoutes = new Hono<AppEnv>();

// Public discovery
serviceRoutes.get("/", listServices);
serviceRoutes.get("/:serviceId/stops", listServiceStops);
serviceRoutes.get("/:serviceId/trips", listServiceTrips);
serviceRoutes.get("/:serviceId/trips/history", getTripHistory);
serviceRoutes.get("/:serviceId/trips/stops/history", getStopsHistory);

// Signed-in
serviceRoutes.post("/:serviceId/trips", requireAuth("Sign in to add a trip"), createServiceTrip);

// Management (creator or admin; ownership is checked in the controller)
serviceRoutes.post("/", requireAuth("Sign in to create a bus service"), createService);
serviceRoutes.patch("/:serviceId", requireAuth(), updateService);
serviceRoutes.put("/:serviceId/stops", requireAuth(), replaceServiceStops);
serviceRoutes.delete("/:serviceId", requireAuth(), archiveService);
