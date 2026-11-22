import type { MiddlewareHandler } from "hono";
import type { AppEnv, AuthUser } from "../config/env";
import createAuth from "../lib/auth";

/** Resolve the Better Auth session (cookie or `Authorization: Bearer <token>`). */
async function sessionUser(c: Parameters<MiddlewareHandler<AppEnv>>[0]) {
  const session = await createAuth(c.env, c.get("db")).api.getSession({
    headers: c.req.raw.headers,
  });
  if (!session?.user) return null;
  const u = session.user as typeof session.user & { role?: string | null; banned?: boolean | null };
  const user: AuthUser = {
    id: u.id,
    email: u.email,
    role: u.role ?? null,
    banned: u.banned ?? null,
  };
  return user;
}

/**
 * Attach the user if a valid session is present, otherwise continue anonymously.
 * Banned accounts are still attached (with `banned: true`) so a controller can answer 403.
 */
export const optionalAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await sessionUser(c);
  if (user) c.set("user", user);
  await next();
};

/** Require a signed-in, non-banned account; otherwise 401 with `message`. */
export const requireAuth =
  (message = "Unauthorized"): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const user = await sessionUser(c);
    if (!user || user.banned) return c.json({ error: message }, 401);
    c.set("user", user);
    await next();
  };

/** Require one of `roles` (run after `requireAuth`); otherwise 403 with `message`. */
export const requireRole =
  (roles: readonly string[], message = "Permission required"): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const user = c.get("user");
    if (!user || !roles.includes(user.role ?? ""))
      return c.json({ error: message }, 403);
    await next();
  };
