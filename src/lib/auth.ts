import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, anonymous, bearer, openAPI } from "better-auth/plugins";
import type { Db } from "../db/client";
import { csv, trustedOrigins, type Env } from "../config/env";
import * as authSchema from "../db/schema/auth-schema";
import { expo } from "@better-auth/expo";

/**
 * Accounts are optional for public browsing and guest submissions. Signed-in users can
 * verify community submissions and contribute consent-based trip locations. Admin roles
 * are reserved for platform abuse moderation; they do not represent bus ownership.
 */
export default function createAuth(env: Env, db: Db) {
  const admins = new Set(csv(env.ADMIN_EMAILS).map((e) => e.toLowerCase()));

  const secure = env.BETTER_AUTH_URL.startsWith("https://");

  return betterAuth({
    appName: "Bus Tracking",
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [...trustedOrigins(env)],
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: true,
    },

    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24, // sliding refresh once a day
      // No cookieCache: bans / revoked sessions must take effect immediately.
    },

    // Isolates don't share memory, so limits live in Postgres (rate_limit table).
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimit",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 3600, max: 5 },
        "/forget-password": { window: 3600, max: 3 },
      },
    },

    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, secure, sameSite: "lax" },
    },

    databaseHooks: {
      user: {
        create: {
          before: async (u) => ({
            data: {
              ...u,
              role: admins.has(u.email.toLowerCase()) ? "admin" : "user",
            },
          }),
        },
      },
    },

    plugins: [
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      bearer(),
      expo(),
      anonymous({
        generateName: () => `Guest-${crypto.randomUUID().slice(0, 8)}`,

        onLinkAccount: async ({ anonymousUser, newUser }) => {
          // Migrate guest-owned bus tracking data here.
          // Example: GPS history, reports, preferences.
          console.info(
            `Linking guest ${anonymousUser.user.id} to ${newUser.user.id}`,
          );
        },
      }),
      openAPI(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
