import { and, desc, eq, gte } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import {
  BODY_LIMIT,
  COMMUNITY_STATUS_VALUES,
  HOUR,
  REPORT_TTL_MS,
  REPORT_TYPES,
} from "../config/constants";
import {
  busStatusReports,
  statusConfirmations,
  trips,
} from "../db/schema/platform-schema";
import { recalculateCommunityStatus } from "../services/community-status.service";
import { resolveGuestSession } from "../services/guest-session.service";
import { readJsonBody } from "../utils/body";
import { takeLimit } from "../utils/rate-limit";
import { isText } from "../utils/text";

// ---------------------------------------------------------------------------------
// Signed-in status reports (+ confirm / dispute by other members)
// ---------------------------------------------------------------------------------

/** POST /v1/trips/:tripId/status-reports (signed-in) */
export async function createStatusReport(c: AppContext) {
  const actor = c.get("user")!;
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.standard });
  if (
    !body ||
    !REPORT_TYPES.has(body.status) ||
    (body.details != null && !isText(body.details, 500))
  )
    return c.json(
      { error: "Valid status and optional details (max 500 chars) are required" },
      400,
    );

  const db = c.get("db");
  const tripId = param(c, "tripId");
  const [trip] = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);

  const details = body.details?.trim() ?? null;
  const expiresAt = new Date(Date.now() + REPORT_TTL_MS);
  const [report] = await db
    .insert(busStatusReports)
    .values({
      id: crypto.randomUUID(),
      tripId,
      reporterUserId: actor.id,
      guestSessionId: null,
      reporterKey: `user:${actor.id}`,
      status: body.status,
      details,
      source: "community",
      reportState: "unconfirmed",
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [busStatusReports.tripId, busStatusReports.reporterKey],
      set: {
        status: body.status,
        details,
        createdAt: new Date(),
        expiresAt,
        reportState: "unconfirmed",
      },
    })
    .returning({
      id: busStatusReports.id,
      tripId: busStatusReports.tripId,
      status: busStatusReports.status,
      reportState: busStatusReports.reportState,
      createdAt: busStatusReports.createdAt,
    });
  return c.json(
    { report, message: "Community report submitted; not an official notice." },
    201,
  );
}

/** GET /v1/trips/:tripId/status — latest non-expired reports. */
export async function listStatusReports(c: AppContext) {
  const rows = await c
    .get("db")
    .select({
      id: busStatusReports.id,
      status: busStatusReports.status,
      details: busStatusReports.details,
      source: busStatusReports.source,
      reportState: busStatusReports.reportState,
      createdAt: busStatusReports.createdAt,
      expiresAt: busStatusReports.expiresAt,
    })
    .from(busStatusReports)
    .where(eq(busStatusReports.tripId, param(c, "tripId")))
    .orderBy(desc(busStatusReports.createdAt))
    .limit(50);
  const now = Date.now();
  return c.json({ data: rows.filter((r) => !r.expiresAt || r.expiresAt.getTime() > now) });
}

/** Store a confirmation/dispute and recalculate the report's community state. */
const decide = (decision: "confirm" | "dispute") => async (c: AppContext) => {
  const actor = c.get("user")!;
  const db = c.get("db");
  const reportId = param(c, "reportId");
  const [report] = await db
    .select()
    .from(busStatusReports)
    .where(eq(busStatusReports.id, reportId))
    .limit(1);
  if (!report) return c.json({ error: "Report not found" }, 404);
  if (report.expiresAt && report.expiresAt.getTime() <= Date.now())
    return c.json({ error: "Report expired" }, 410);

  await db
    .insert(statusConfirmations)
    .values({ reportId, userId: actor.id, decision })
    .onConflictDoUpdate({
      target: [statusConfirmations.reportId, statusConfirmations.userId],
      set: { decision, createdAt: new Date() },
    });
  const decisions = await db
    .select({ decision: statusConfirmations.decision })
    .from(statusConfirmations)
    .where(eq(statusConfirmations.reportId, reportId));
  const confirms = decisions.filter((x) => x.decision === "confirm").length;
  const disputes = decisions.filter((x) => x.decision === "dispute").length;
  const reportState =
    disputes > 0 && confirms > 0 ? "disputed" : confirms >= 2 ? "corroborated" : "unconfirmed";
  await db.update(busStatusReports).set({ reportState }).where(eq(busStatusReports.id, reportId));
  return c.json({ reportId, reportState, confirmations: confirms, disputes });
};

/** POST /v1/status-reports/:reportId/confirm (signed-in) */
export const confirmStatusReport = decide("confirm");
/** POST /v1/status-reports/:reportId/dispute (signed-in) */
export const disputeStatusReport = decide("dispute");

// ---------------------------------------------------------------------------------
// Community consensus (guest or signed-in)
// ---------------------------------------------------------------------------------

/**
 * POST /v1/trips/:tripId/community-status
 * A signed-in user (Bearer token) or a guest (x-submission-session) reports trip status.
 * Location is never accepted here; this endpoint cannot write GPS or live-position tables.
 */
export async function submitCommunityStatus(c: AppContext) {
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.tripData });
  if (
    !body ||
    !COMMUNITY_STATUS_VALUES.has(body.status) ||
    (body.details != null &&
      (typeof body.details !== "string" || body.details.trim().length > 500))
  )
    return c.json({ error: "Invalid status or details (maximum 500 characters)" }, 400);

  const tripId = param(c, "tripId");
  const db = c.get("db");
  const [trip] = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);

  // Resolve who is reporting: signed-in account first, then a guest session token.
  const user = c.get("user");
  if (user?.banned) return c.json({ error: "Account disabled" }, 403);
  let reporter: { reporterKey: string; userId: string | null; guestSessionId: string | null };
  if (user) {
    reporter = { reporterKey: `user:${user.id}`, userId: user.id, guestSessionId: null };
  } else {
    const guest = await resolveGuestSession(
      db,
      c.env.BETTER_AUTH_SECRET,
      c.req.header("x-submission-session") ?? "",
    );
    if (!guest)
      return c.json(
        { error: "Sign in or provide a valid x-submission-session guest token" },
        401,
      );
    reporter = { reporterKey: `guest:${guest.ipHash}`, userId: null, guestSessionId: guest.id };
  }

  if (!(await takeLimit(db, `community-status:${reporter.reporterKey}`, 20, HOUR)))
    return c.json({ error: "Community reporting limit reached; try again later" }, 429);

  const now = new Date();
  const details = body.details?.trim() || null;
  const expiresAt = new Date(now.getTime() + REPORT_TTL_MS);
  // A contributor can update their own report; the unique trip/reporter key prevents vote stuffing.
  await db
    .insert(busStatusReports)
    .values({
      id: crypto.randomUUID(),
      tripId,
      reporterUserId: reporter.userId,
      guestSessionId: reporter.guestSessionId,
      reporterKey: reporter.reporterKey,
      status: body.status,
      details,
      source: "community",
      reportState: "unconfirmed",
      createdAt: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [busStatusReports.tripId, busStatusReports.reporterKey],
      set: {
        reporterUserId: reporter.userId,
        guestSessionId: reporter.guestSessionId,
        status: body.status,
        details,
        createdAt: now,
        expiresAt,
        reportState: "unconfirmed",
      },
    });

  const summary = await recalculateCommunityStatus(db, tripId);
  return c.json(
    {
      accepted: true,
      summary,
      interpretation:
        "Confidence is weighted community agreement, not a verified probability or official operator notice.",
    },
    202,
  );
}

/** GET /v1/trips/:tripId/community-status — rolling consensus plus the latest reports. */
export async function getCommunityStatus(c: AppContext) {
  const tripId = param(c, "tripId");
  const db = c.get("db");
  const [trip] = await db.select({ id: trips.id }).from(trips).where(eq(trips.id, tripId)).limit(1);
  if (!trip) return c.json({ error: "Trip not found" }, 404);
  const summary = await recalculateCommunityStatus(db, tripId);
  const reports = await db
    .select({
      status: busStatusReports.status,
      details: busStatusReports.details,
      createdAt: busStatusReports.createdAt,
      expiresAt: busStatusReports.expiresAt,
    })
    .from(busStatusReports)
    .where(
      and(
        eq(busStatusReports.tripId, tripId),
        gte(busStatusReports.createdAt, new Date(Date.now() - REPORT_TTL_MS)),
      ),
    )
    .orderBy(desc(busStatusReports.createdAt))
    .limit(50);
  return c.json({ summary, reports });
}
