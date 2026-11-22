/** YYYY-MM-DD that is a real calendar date. */
export const isServiceDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
};

/** ISO timestamp that carries an explicit timezone (Z or ±hh:mm). */
export const isZonedDateTime = (value: unknown): value is string =>
  typeof value === "string" &&
  /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
  Number.isFinite(Date.parse(value));

/**
 * Parse an optional zoned timestamp: null/undefined input -> null,
 * invalid input -> undefined, valid input -> Date. A timezone is required so a
 * Worker's runtime timezone can never silently shift a timetable.
 */
export const parseZonedTimestamp = (value: unknown): Date | null | undefined => {
  if (value == null) return null;
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value))
    return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : undefined;
};

/** Valid from <= to range of YYYY-MM-DD dates spanning at most `maxDays`. */
export const isValidDateRange = (
  from: string | undefined,
  to: string | undefined,
  maxDays = 31,
): boolean => {
  if (!isServiceDate(from) || !isServiceDate(to) || from > to) return false;
  return (
    Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) <=
    maxDays * 86_400_000
  );
};
