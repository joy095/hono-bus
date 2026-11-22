import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env";
import { connect } from "../db/client";

/** Open one Postgres connection per request and close it after the response. */
export const database: MiddlewareHandler<AppEnv> = async (c, next) => {
  const conn = connect(c.env);
  c.set("db", conn.db);
  try {
    await next();
  } finally {
    c.executionCtx.waitUntil(conn.close());
  }
};
