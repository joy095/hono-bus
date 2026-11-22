/** Normalize route names consistently for search and duplicate detection. */
export const norm = (s: string) =>
  s.normalize("NFKC").trim().toLocaleLowerCase("en-IN").replace(/\s+/g, " ");

/** Non-empty string within the supplied character limit. */
export const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
