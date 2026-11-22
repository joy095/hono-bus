import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env";
import { resolveGuestSession } from "../services/guest-session.service";

/** Require a valid `x-submission-session` guest token; attaches the session row. */
export const requireGuestSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await resolveGuestSession(
    c.get("db"),
    c.env.BETTER_AUTH_SECRET,
    c.req.header("x-submission-session") ?? "",
  );
  if (!session)
    return c.json({ error: "Invalid or expired submission session" }, 401);
  c.set("guestSession", session);
  await next();
};
