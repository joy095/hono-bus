import { and, eq } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import {
  BODY_LIMIT,
  DAY,
  GUEST_SESSION_TTL_MS,
  HOUR,
  SERVICE_TYPES,
} from "../config/constants";
import {
  guestBusSubmissions,
  guestSubmissionSessions,
  services,
} from "../db/schema/platform-schema";
import { readJsonBody } from "../utils/body";
import { sha256Hex } from "../utils/crypto";
import { clientIp, guestIpHash } from "../utils/identity";
import { takeLimit } from "../utils/rate-limit";
import { signToken } from "../utils/tokens";
import { isText, norm } from "../utils/text";
import { validStops } from "../utils/validators";

/**
 * POST /v1/guest/submission-sessions
 * Create a short-lived anonymous guest session. No request body and no CAPTCHA token
 * is required; abuse is limited by a database-backed per-IP rate limit.
 */
export async function createSubmissionSession(c: AppContext) {
  const secret = c.env.BETTER_AUTH_SECRET;
  const db = c.get("db");
  const ipHash = await guestIpHash(secret, clientIp(c));

  if (!(await takeLimit(db, `guest-session:${ipHash}`, 3, HOUR)))
    return c.json({ error: "Too many attempts. Try again later." }, 429);

  const id = crypto.randomUUID();
  const exp = Date.now() + GUEST_SESSION_TTL_MS;
  const token = await signToken(id, exp, secret);
  await db.insert(guestSubmissionSessions).values({
    id,
    tokenHash: await sha256Hex(token),
    ipHash,
    expiresAt: new Date(exp),
  });
  return c.json(
    { submissionSession: token, expiresAt: new Date(exp).toISOString() },
    201,
  );
}

/**
 * POST /v1/guest/bus-submissions  (requires x-submission-session + Idempotency-Key)
 * Create a pending community bus-service submission with optional ordered stops.
 */
export async function createBusSubmission(c: AppContext) {
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.standard });
  if (!body) return c.json({ error: "Invalid or oversized JSON body" }, 400);

  const db = c.get("db");
  const guestSession = c.get("guestSession")!;

  if (
    !isText(body.name, 160) ||
    !isText(body.origin, 120) ||
    !isText(body.destination, 120) ||
    !isText(body.serviceType, 40) ||
    !validStops(body.stops, { nameMax: 200, optional: true }) ||
    (body.departureTime != null && !isText(body.departureTime, 80)) ||
    (body.sourceUrl != null && !isText(body.sourceUrl, 500)) ||
    (body.evidenceUrl != null && !isText(body.evidenceUrl, 500))
  ) {
    return c.json(
      {
        error:
          "name, origin, destination and serviceType are required; stops must be a valid list of up to 100 entries",
      },
      400,
    );
  }
  if (!SERVICE_TYPES.has(body.serviceType))
    return c.json({ error: "Invalid serviceType" }, 400);
  for (const field of ["sourceUrl", "evidenceUrl"]) {
    if (body[field]) {
      try {
        if (new URL(body[field]).protocol !== "https:") throw new Error();
      } catch {
        return c.json({ error: `${field} must be an HTTPS URL` }, 400);
      }
    }
  }
  const idem = c.req.header("idempotency-key");
  if (!idem || idem.length < 8 || idem.length > 128)
    return c.json({ error: "Idempotency-Key header required" }, 400);

  const ipHash = guestSession.ipHash;
  if (
    !(await takeLimit(db, `guest-cooldown:${ipHash}`, 1, 30_000)) ||
    !(await takeLimit(db, `guest-submit-hour:${ipHash}`, 3, HOUR)) ||
    !(await takeLimit(db, `guest-submit-day:${ipHash}`, 5, DAY))
  )
    return c.json({ error: "Submission limit reached. Please try later." }, 429);

  const name = body.name.trim();
  const origin = body.origin.trim();
  const destination = body.destination.trim();
  const normalisedOrigin = norm(origin);
  const normalisedDestination = norm(destination);
  const candidates = await db
    .select({
      id: services.id,
      name: services.name,
      origin: services.origin,
      destination: services.destination,
    })
    .from(services)
    .where(
      and(
        eq(services.normalisedOrigin, normalisedOrigin),
        eq(services.normalisedDestination, normalisedDestination),
      ),
    )
    .limit(10);

  try {
    const [submission] = await db
      .insert(guestBusSubmissions)
      .values({
        id: crypto.randomUUID(),
        sessionId: guestSession.id,
        name,
        normalisedName: norm(name),
        origin,
        normalisedOrigin,
        destination,
        normalisedDestination,
        serviceType: body.serviceType,
        stops: (body.stops ?? []).map((stop: any) => ({
          ...stop,
          name: stop.name.trim(),
          stopType: stop.stopType ?? "both",
        })),
        departureTime: body.departureTime?.trim() ?? null,
        sourceUrl: body.sourceUrl ?? null,
        evidenceUrl: body.evidenceUrl ?? null,
        duplicateCandidates: candidates.map((x) => x.id),
        ipHash,
        idempotencyKey: idem,
      })
      .onConflictDoNothing()
      .returning({
        id: guestBusSubmissions.id,
        lifecycle: guestBusSubmissions.lifecycle,
        reviewStatus: guestBusSubmissions.reviewStatus,
        createdAt: guestBusSubmissions.createdAt,
      });
    if (!submission) {
      const [existing] = await db
        .select({
          id: guestBusSubmissions.id,
          lifecycle: guestBusSubmissions.lifecycle,
          reviewStatus: guestBusSubmissions.reviewStatus,
          createdAt: guestBusSubmissions.createdAt,
        })
        .from(guestBusSubmissions)
        .where(
          and(
            eq(guestBusSubmissions.ipHash, ipHash),
            eq(guestBusSubmissions.idempotencyKey, idem),
          ),
        )
        .limit(1);
      return c.json({ submission: existing, idempotentReplay: true }, 200);
    }
    return c.json(
      {
        submission,
        duplicateCandidates: candidates,
        message:
          "Community submission received. Other signed-in community members can now verify it.",
      },
      202,
    );
  } catch (err) {
    c.get("log").error("guest submission failed", err instanceof Error ? err : { err });
    return c.json({ error: "Unable to submit right now" }, 503);
  }
}

/**
 * GET /v1/guest/bus-submissions/:id/status  (requires x-submission-session)
 * A guest can check only the submission created with their own session.
 */
export async function getSubmissionStatus(c: AppContext) {
  const guestSession = c.get("guestSession")!;
  const [row] = await c
    .get("db")
    .select({
      id: guestBusSubmissions.id,
      lifecycle: guestBusSubmissions.lifecycle,
      reviewStatus: guestBusSubmissions.reviewStatus,
      createdAt: guestBusSubmissions.createdAt,
    })
    .from(guestBusSubmissions)
    .where(
      and(
        eq(guestBusSubmissions.id, param(c, "id")),
        eq(guestBusSubmissions.sessionId, guestSession.id),
      ),
    )
    .limit(1);
  return row ? c.json(row) : c.json({ error: "Submission not found" }, 404);
}
