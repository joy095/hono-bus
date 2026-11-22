import { Hono } from "hono";
import type { AppEnv } from "./config/env";
import createAuth from "./lib/auth";
import { apiCors } from "./middleware/cors";
import { database } from "./middleware/database";
import { notFound, onError } from "./middleware/error-handler";
import { requestContext } from "./middleware/request-context";
import { apiRoutes } from "./routes";

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use("*", requestContext);
  app.use("/api/*", apiCors);
  app.use("/api/*", database);

  // Better Auth: /api/auth/* (sign-up, sign-in, sessions, admin plugin).
  // Mobile clients read the `set-auth-token` response header and send it as `Authorization: Bearer <token>`.
  app.on(["GET", "POST"], "/api/auth/*", (c) =>
    createAuth(c.env, c.get("db")).handler(c.req.raw),
  );

  app.route("/api", apiRoutes);

  app.get("/health", (c) => c.json({ status: "ok", service: "bus-tracking" }));

  app.notFound(notFound);
  app.onError(onError);
  return app;
}
