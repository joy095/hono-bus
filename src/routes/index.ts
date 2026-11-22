import { Hono } from "hono";
import type { AppEnv } from "../config/env";
import { communityRoutes } from "./community.routes";
import { guestRoutes } from "./guest.routes";
import { serviceRoutes } from "./service.routes";
import { statusReportRoutes, tripRoutes, tripSessionRoutes } from "./trip.routes";

/** All community/tracking API routes. Mounted at /api */
export const apiRoutes = new Hono<AppEnv>();

apiRoutes.route("/v1/guest", guestRoutes);
apiRoutes.route("/v1/community", communityRoutes);
apiRoutes.route("/v1/services", serviceRoutes);
apiRoutes.route("/v1/trips", tripRoutes);
apiRoutes.route("/v1/trip-sessions", tripSessionRoutes);
apiRoutes.route("/v1/status-reports", statusReportRoutes);
