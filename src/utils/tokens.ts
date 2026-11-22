import { hmacSha256Hex, timingSafeEqualHex } from "./crypto";

/**
 * Short-lived signed bearer tokens: `<id>.<expiryMs>.<hmac>`.
 * Used for guest submission sessions and passenger GPS-sharing sessions.
 */
export async function signToken(id: string, exp: number, secret: string) {
  const payload = `${id}.${exp}`;
  return `${payload}.${await hmacSha256Hex(payload, secret)}`;
}

/** Validate signature and expiry; returns the claims or null. */
export async function verifyToken(token: string, secret: string) {
  const [id, expRaw, mac, ...extra] = token.split(".");
  const exp = Number(expRaw);
  if (
    !id ||
    !mac ||
    extra.length ||
    !Number.isSafeInteger(exp) ||
    exp <= Date.now()
  )
    return null;
  const expected = await hmacSha256Hex(`${id}.${exp}`, secret);
  return timingSafeEqualHex(mac, expected) ? { id, exp } : null;
}
