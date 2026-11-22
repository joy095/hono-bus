import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env";
import { createLogger, parseLevel } from "../lib/logger";

const SLOW_MS = 1000;

/** Attach a request id + structured logger, and log every request on completion. */
export const requestContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const start = performance.now();
  const reqId = (c.req.header("x-request-id") ?? crypto.randomUUID()).slice(0, 128);
  const url = new URL(c.req.url);
  const log = createLogger(parseLevel(c.env.LOG_LEVEL), {
    reqId,
    ip: c.req.header("cf-connecting-ip"),
  });
  c.set("log", log);

  await next();

  // Rebuild the response only if a runtime response has immutable headers.
  if (c.res.status !== 101) {
    try {
      c.res.headers.set("x-request-id", reqId);
    } catch {
      c.res = new Response(c.res.body, c.res);
      c.res.headers.set("x-request-id", reqId);
    }
  }
  const ms = Math.round((performance.now() - start) * 100) / 100;
  const status = c.res.status;
  const level =
    status >= 500 ? "error" : status >= 400 || ms > SLOW_MS ? "warn" : "info";
  const quiet = url.pathname === "/health";

  if (!(level === "info" && quiet)) {
    log[level](`${c.req.method} ${url.pathname}`, {
      status,
      ms,
      ua: c.req.header("user-agent"),
    });
  }
};
