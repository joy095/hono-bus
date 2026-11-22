import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  auditLogs,
  guestBusSubmissions,
  serviceStops,
  services,
} from "../db/schema/platform-schema";
import { isUniqueViolation } from "../utils/db-errors";

type Submission = typeof guestBusSubmissions.$inferSelect;

const approve = (db: Pick<Db, "update">, submissionId: string) =>
  db
    .update(guestBusSubmissions)
    .set({ lifecycle: "active", reviewStatus: "approved" })
    .where(
      and(
        eq(guestBusSubmissions.id, submissionId),
        eq(guestBusSubmissions.reviewStatus, "pending"),
      ),
    );

/**
 * Publish a community-verified submission as an active service with its ordered stops.
 * Runs in a transaction so concurrent final votes cannot create duplicate services/stops.
 * Returns the resulting service id (null if another request already resolved it).
 */
export async function publishVerifiedSubmission(
  db: Db,
  submission: Submission,
  actorId: string,
  tally: { confirmations: number; disputes: number },
): Promise<string | null> {
  let serviceId: string | null = null;
  try {
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(guestBusSubmissions)
        .where(eq(guestBusSubmissions.id, submission.id))
        .limit(1);
      if (!current || current.reviewStatus !== "pending") return;
      const [duplicate] = await tx
        .select({ id: services.id })
        .from(services)
        .where(
          and(
            eq(services.normalisedOrigin, current.normalisedOrigin),
            eq(services.normalisedDestination, current.normalisedDestination),
            eq(services.normalisedName, current.normalisedName),
          ),
        )
        .limit(1);
      if (duplicate) {
        serviceId = duplicate.id;
        await tx
          .update(services)
          .set({ lifecycle: "active", verificationStatus: "community_verified" })
          .where(eq(services.id, duplicate.id));
      } else {
        serviceId = crypto.randomUUID();
        await tx.insert(services).values({
          id: serviceId,
          name: current.name,
          normalisedName: current.normalisedName,
          origin: current.origin,
          normalisedOrigin: current.normalisedOrigin,
          destination: current.destination,
          normalisedDestination: current.normalisedDestination,
          serviceType: current.serviceType,
          departureTime: current.departureTime,
          lifecycle: "active",
          verificationStatus: "community_verified",
          source: "community",
        });
      }
      if (current.stops?.length) {
        const [existingStop] = await tx
          .select({ id: serviceStops.id })
          .from(serviceStops)
          .where(eq(serviceStops.serviceId, serviceId))
          .limit(1);
        // Never append a second stop sequence to an existing route; later corrections
        // should be reviewed as a new revision.
        if (!existingStop) {
          const sid = serviceId;
          await tx.insert(serviceStops).values(
            current.stops.map((stop, index) => ({
              serviceId: sid,
              name: stop.name,
              latitude: stop.latitude ?? null,
              longitude: stop.longitude ?? null,
              sequence: index + 1,
              stopType: stop.stopType ?? "both",
            })),
          );
        }
      }
      await approve(tx, submission.id);
      await tx.insert(auditLogs).values({
        id: crypto.randomUUID(),
        actorUserId: actorId,
        action: "community.submission_verified",
        entityType: "guest_bus_submission",
        entityId: submission.id,
        metadata: { serviceId, ...tally },
      });
    });
  } catch (error) {
    // A concurrent submission may win the unique route-identity insert; reuse that canonical service.
    if (!isUniqueViolation(error)) throw error;
    const [existing] = await db
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.normalisedName, submission.normalisedName),
          eq(services.normalisedOrigin, submission.normalisedOrigin),
          eq(services.normalisedDestination, submission.normalisedDestination),
        ),
      )
      .limit(1);
    if (!existing) throw error;
    serviceId = existing.id;
    await approve(db, submission.id);
  }
  return serviceId;
}
