import type { AppContext } from "../config/env";
import { sha256Hex } from "./crypto";

/** Client IP as seen by Cloudflare. */
export const clientIp = (c: AppContext) =>
  c.req.header("cf-connecting-ip") ?? "unknown";

/** Privacy-preserving IP hash for guest sessions, submissions and rate limits. */
export const guestIpHash = (secret: string, ip: string) =>
  sha256Hex(`${secret}:${ip}`);

/** Privacy-preserving contributor hash so guests count once per network, not once per session. */
export const contributorHash = (secret: string, ip: string) =>
  sha256Hex(`${secret}:gps-contributor:${ip}`);
