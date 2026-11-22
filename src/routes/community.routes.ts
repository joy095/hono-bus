import { Hono } from "hono";
import type { AppEnv } from "../config/env";
import { listPendingSubmissions, voteOnSubmission } from "../controllers/community.controller";
import { requireAuth } from "../middleware/auth";

/** Community verification of guest submissions. Mounted at /api/v1/community */
export const communityRoutes = new Hono<AppEnv>();

communityRoutes.get("/submissions", listPendingSubmissions);
communityRoutes.post(
  "/submissions/:id/vote",
  requireAuth("Sign in to verify community information"),
  voteOnSubmission,
);
