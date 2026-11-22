import type { Context, Hono } from "hono";
import type { TripLiveHub } from "../live/trip-live-hub";
import type { Db } from "../db/client";
import type { Logger } from "../lib/logger";
import type { guestSubmissionSessions } from "../db/schema/platform-schema";

export type Env = {
  HYPERDRIVE: Hyperdrive;
  TRIP_LIVE: DurableObjectNamespace<TripLiveHub>;
  LOG_LEVEL?: string;
  BETTER_AUTH_SECRET: string; // secret: openssl rand -base64 32
  BETTER_AUTH_URL: string; // public origin of this Worker, e.g. https://api.example.com
  TRUSTED_ORIGINS?: string; // comma-separated web app origins allowed for credentialed requests
  ROUTE_CORRIDOR_M?: string; // optional: max distance (m) from the route a rider may share from (default 10000)
  ADMIN_EMAILS?: string; // comma-separated; accounts created with these emails get the admin role
};

/** The signed-in account attached to a request by the auth middleware. */
export type AuthUser = {
  id: string;
  email: string;
  role?: string | null;
  banned?: boolean | null;
};

export type GuestSession = typeof guestSubmissionSessions.$inferSelect;

export type AppEnv = {
  Bindings: Env;
  Variables: {
    db: Db;
    log: Logger;
    user?: AuthUser;
    guestSession?: GuestSession;
  };
};

export type App = Hono<AppEnv>;
export type AppContext = Context<AppEnv>;

/** Parse a comma-separated environment variable into trimmed non-empty values. */
export const csv = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Build the allow-list of browser origins trusted to send credentialed API requests. */
export const trustedOrigins = (
  env: Pick<Env, "TRUSTED_ORIGINS" | "BETTER_AUTH_URL">,
) => {
  const out = new Set(csv(env.TRUSTED_ORIGINS).map((o) => o.replace(/\/$/, "")));
  try {
    out.add(new URL(env.BETTER_AUTH_URL).origin);
  } catch {
    /* validated at startup by Better Auth */
  }
  return out;
};
