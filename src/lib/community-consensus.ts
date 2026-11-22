export type CommunityReport = { status: string; createdAt: Date };

export type CommunityConsensus = {
  status: string;
  confidencePercentage: number;
  totalReports: number;
  supportingReports: number;
  opposingReports: number;
  lastReportedAt: Date | null;
};

const ALLOWED_STATUSES = new Set([
  "running", "delayed", "cancelled", "breakdown", "diverted",
  "not_started", "arrived", "completed", "not_running",
]);

/**
 * Pure consensus function, separated from persistence so it can be unit-tested.
 * Weight decays exponentially over three hours and reports older than six hours
 * are ignored. Confidence is agreement between reporters, not truth probability.
 */
export function calculateCommunityConsensus(
  reports: CommunityReport[],
  now = Date.now(),
): CommunityConsensus {
  const weights = new Map<string, number>();
  const counts = new Map<string, number>();
  const eligible = reports.filter((report) =>
    ALLOWED_STATUSES.has(report.status) &&
    Number.isFinite(report.createdAt.getTime()) &&
    report.createdAt.getTime() <= now &&
    now - report.createdAt.getTime() <= 6 * 60 * 60_000,
  );

  for (const report of eligible) {
    const ageMs = now - report.createdAt.getTime();
    const weight = Math.exp(-ageMs / (3 * 60 * 60_000));
    weights.set(report.status, (weights.get(report.status) ?? 0) + weight);
    counts.set(report.status, (counts.get(report.status) ?? 0) + 1);
  }

  const ranked = [...weights.entries()].sort((a, b) => b[1] - a[1]);
  const totalWeight = ranked.reduce((sum, [, weight]) => sum + weight, 0);
  const winner = ranked[0];
  const totalReports = eligible.length;
  const supportingReports = winner ? counts.get(winner[0]) ?? 0 : 0;
  const rawAgreement = totalWeight > 0 && winner ? winner[1] / totalWeight : 0;
  const lastReportedAt = eligible.reduce<Date | null>((latest, report) =>
    !latest || report.createdAt > latest ? report.createdAt : latest, null);

  return {
    // Avoid presenting a definitive-looking status until there are three reports.
    status: totalReports >= 3 && winner ? winner[0] : "unconfirmed",
    confidencePercentage: totalReports >= 3 ? Math.round(rawAgreement * 10_000) / 100 : 0,
    totalReports,
    supportingReports,
    opposingReports: Math.max(0, totalReports - supportingReports),
    lastReportedAt,
  };
}
