import type { AppContext } from "../config/env";

type Options = {
  maxBytes: number;
  /** Reject requests whose Content-Type is not application/json. Default true. */
  requireJsonContentType?: boolean;
};

/** Read a bounded JSON object body. Returns null if missing, oversized or malformed. */
export async function readJsonBody(
  c: AppContext,
  { maxBytes, requireJsonContentType = true }: Options,
): Promise<Record<string, any> | null> {
  if (requireJsonContentType) {
    const ct = c.req.header("content-type") ?? "";
    if (!ct.toLowerCase().includes("application/json")) return null;
  }
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > maxBytes) return null;
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
