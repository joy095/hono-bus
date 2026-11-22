import type { ErrorHandler, NotFoundHandler } from "hono";
import type { AppEnv } from "../config/env";

export const notFound: NotFoundHandler<AppEnv> = (c) =>
  c.json({ error: "Not found" }, 404);

export const onError: ErrorHandler<AppEnv> = (err, c) => {
  c.get("log")?.error("request failed", err);
  return c.json({ error: "Internal server error" }, 500);
};
