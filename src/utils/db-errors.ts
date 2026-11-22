/** True for a PostgreSQL unique-constraint violation (SQLSTATE 23505). */
export const isUniqueViolation = (err: unknown) =>
  ((err as any)?.code ?? (err as any)?.cause?.code) === "23505";
