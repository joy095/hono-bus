import { and, eq, gte } from "drizzle-orm";
import type { Db } from "../db/client";
import { REPORT_TTL_MS } from "../config/constants";
import { busStatusReports, tripStatusSummaries } from "../db/schema/platform-schema";
import { calculateCommunityConsensus } from "../lib/community-consensus";

/**
 * Recalculate a time-decayed consensus from the latest report per contributor.
 * The percentage measures community agreement, NOT the probability that a report is true.
 */
export async function recalculateCommunityStatus(db: Db, tripId: string) {
  const cutoff = new Date(Date.now() - REPORT_TTL_MS);
  const reports = await db
    .select({
      status: busStatusReports.status,
      createdAt: busStatusReports.createdAt,
    })
    .from(busStatusReports)
    .where(and(eq(busStatusReports.tripId, tripId), gte(busStatusReports.createdAt, cutoff)));
  const consensus = calculateCommunityConsensus(reports);
  const summary = { tripId, ...consensus, calculatedAt: new Date() };
  await db
    .insert(tripStatusSummaries)
    .values(summary)
    .onConflictDoUpdate({
      target: tripStatusSummaries.tripId,
      set: {
        status: summary.status,
        confidencePercentage: summary.confidencePercentage,
        totalReports: summary.totalReports,
        supportingReports: summary.supportingReports,
        opposingReports: summary.opposingReports,
        lastReportedAt: summary.lastReportedAt,
        calculatedAt: summary.calculatedAt,
      },
    });
  return summary;
}
