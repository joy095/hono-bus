import { Hono } from "hono";
import type { AppEnv } from "../config/env";
import {
  createBusSubmission,
  createSubmissionSession,
  getSubmissionStatus,
} from "../controllers/guest.controller";
import { requireGuestSession } from "../middleware/guest-session";

/** Guest (no account) submissions. Mounted at /api/v1/guest */
export const guestRoutes = new Hono<AppEnv>();

guestRoutes.post("/submission-sessions", createSubmissionSession);
guestRoutes.post("/bus-submissions", requireGuestSession, createBusSubmission);
guestRoutes.get("/bus-submissions/:id/status", requireGuestSession, getSubmissionStatus);
