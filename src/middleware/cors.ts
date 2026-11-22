import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import { trustedOrigins, type AppEnv } from "../config/env";

/**
 * Credentialed CORS for trusted *browser* origins only.
 * Native mobile apps do not use CORS, so they are unaffected by this list.
 */
export const apiCors: MiddlewareHandler<AppEnv> = (c, next) =>
  cors({
    origin: (origin) => (trustedOrigins(c.env).has(origin) ? origin : null),
    credentials: true,
    allowHeaders: [
      "content-type",
      "authorization",
      "x-request-id",
      "idempotency-key",
      "x-submission-session",
      "x-trip-session",
    ],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    exposeHeaders: ["set-auth-token", "x-request-id"],
    maxAge: 600,
  })(c, next);
