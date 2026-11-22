import { Hono } from "hono";
import type { AppEnv } from "../config/env";
import { MODERATOR_ROLES } from "../config/constants";
import {
  confirmStatusReport,
  createStatusReport,
  disputeStatusReport,
  getCommunityStatus,
  listStatusReports,
  submitCommunityStatus,
} from "../controllers/status.controller";
import { getStopTimeline, saveStopSchedule } from "../controllers/trip.controller";
import {
  getLocationHistory,
  joinTrip,
  liveSocket,
  locationSocket,
  stopSession,
} from "../controllers/tracking.controller";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth";

/** Everything scoped to a single trip. Mounted at /api/v1/trips */
export const tripRoutes = new Hono<AppEnv>();

// Timetable
tripRoutes.get("/:tripId/stops/timeline", getStopTimeline);
tripRoutes.put(
  "/:tripId/stops/schedule",
  requireAuth(),
  requireRole(MODERATOR_ROLES, "Moderator permission required"),
  saveStopSchedule,
);

// Live tracking. Location is sent and received ONLY over WebSockets (no REST read/write).
// `join` is the consent + proximity handshake that mints the WebSocket session token.
tripRoutes.post("/:tripId/join", optionalAuth, joinTrip);
tripRoutes.get("/:tripId/location/ws", locationSocket);
tripRoutes.get("/:tripId/live/ws", liveSocket);
tripRoutes.get("/:tripId/location-history", getLocationHistory);

// Status reports (signed-in) and community consensus (guest or signed-in)
tripRoutes.post("/:tripId/status-reports", requireAuth(), createStatusReport);
tripRoutes.get("/:tripId/status", listStatusReports);
tripRoutes.post("/:tripId/community-status", optionalAuth, submitCommunityStatus);
tripRoutes.get("/:tripId/community-status", getCommunityStatus);

/** Passenger session control. Mounted at /api/v1/trip-sessions */
export const tripSessionRoutes = new Hono<AppEnv>();
tripSessionRoutes.post("/:sessionId/stop", stopSession);

/** Confirm / dispute another member's status report. Mounted at /api/v1/status-reports */
export const statusReportRoutes = new Hono<AppEnv>();
statusReportRoutes.post("/:reportId/confirm", requireAuth(), confirmStatusReport);
statusReportRoutes.post("/:reportId/dispute", requireAuth(), disputeStatusReport);
