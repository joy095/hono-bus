import { desc, eq } from "drizzle-orm";
import type { AppContext } from "../config/env";
import { param } from "../utils/params";
import { BODY_LIMIT, HOUR } from "../config/constants";
import {
  communitySubmissionVotes,
  guestBusSubmissions,
} from "../db/schema/platform-schema";
import { publishVerifiedSubmission } from "../services/submission-publish.service";
import { readJsonBody } from "../utils/body";
import { takeLimit } from "../utils/rate-limit";

/** GET /v1/community/submissions — pending submissions awaiting community verification. */
export async function listPendingSubmissions(c: AppContext) {
  const rows = await c
    .get("db")
    .select({
      id: guestBusSubmissions.id,
      name: guestBusSubmissions.name,
      origin: guestBusSubmissions.origin,
      destination: guestBusSubmissions.destination,
      serviceType: guestBusSubmissions.serviceType,
      stops: guestBusSubmissions.stops,
      evidenceUrl: guestBusSubmissions.evidenceUrl,
      sourceUrl: guestBusSubmissions.sourceUrl,
      duplicateCandidates: guestBusSubmissions.duplicateCandidates,
      createdAt: guestBusSubmissions.createdAt,
    })
    .from(guestBusSubmissions)
    .where(eq(guestBusSubmissions.reviewStatus, "pending"))
    .orderBy(desc(guestBusSubmissions.createdAt))
    .limit(100);
  return c.json({ data: rows });
}

/**
 * POST /v1/community/submissions/:id/vote  (signed-in)
 * Three distinct confirmations with at least a 2:1 confirm:dispute ratio publish
 * the route and its ordered stops. No operator account or admin approval is needed.
 */
export async function voteOnSubmission(c: AppContext) {
  const actor = c.get("user")!;
  const body = await readJsonBody(c, { maxBytes: BODY_LIMIT.standard });
  if (!body || !["confirm", "dispute"].includes(body.decision))
    return c.json({ error: "decision must be confirm or dispute" }, 400);

  const db = c.get("db");
  if (!(await takeLimit(db, `community-vote:${actor.id}`, 30, HOUR)))
    return c.json({ error: "Community voting limit reached" }, 429);

  const submissionId = param(c, "id");
  const [submission] = await db
    .select()
    .from(guestBusSubmissions)
    .where(eq(guestBusSubmissions.id, submissionId))
    .limit(1);
  if (!submission) return c.json({ error: "Submission not found" }, 404);
  if (submission.reviewStatus !== "pending")
    return c.json({ error: "Submission is already resolved" }, 409);

  // The composite primary key allows one current vote per account; repeat votes update that vote.
  await db
    .insert(communitySubmissionVotes)
    .values({ submissionId, reviewerId: actor.id, decision: body.decision })
    .onConflictDoUpdate({
      target: [communitySubmissionVotes.submissionId, communitySubmissionVotes.reviewerId],
      set: { decision: body.decision, createdAt: new Date() },
    });

  const votes = await db
    .select({ decision: communitySubmissionVotes.decision })
    .from(communitySubmissionVotes)
    .where(eq(communitySubmissionVotes.submissionId, submissionId));
  const confirmations = votes.filter((v) => v.decision === "confirm").length;
  const disputes = votes.filter((v) => v.decision === "dispute").length;
  const status =
    disputes >= confirmations && disputes > 0
      ? "disputed"
      : confirmations >= 3 && confirmations >= disputes * 2
        ? "community_verified"
        : "pending";

  const serviceId =
    status === "community_verified"
      ? await publishVerifiedSubmission(db, submission, actor.id, { confirmations, disputes })
      : null;

  return c.json({ submissionId, status, confirmations, disputes, serviceId });
}
