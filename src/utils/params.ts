import type { AppContext } from "../config/env";

/** Path parameter that the router has already guaranteed to exist. */
export const param = (c: AppContext, name: string): string =>
  c.req.param(name) as string;
