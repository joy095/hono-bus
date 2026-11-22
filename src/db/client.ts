import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as authSchema from "./schema/auth-schema";
import * as platformSchema from "./schema/platform-schema";

/** Convert PostgreSQL bigint IDs to JavaScript numbers; IDs are expected to stay below 2^53. */
const types = {
  bigint: {
    to: 20,
    from: [20],
    serialize: (x: unknown) => String(x),
    parse: (x: string) => Number(x),
  },
};

/**
 * Create a connection per request / DO invocation (Workers must not reuse I/O
 * objects across requests). postgres.js connects lazily and Hyperdrive does the pooling.
 */
// Creates the PostgreSQL connection and Drizzle ORM client from the Hyperdrive binding.
export function connect(env: { HYPERDRIVE: Hyperdrive }) {
  const sql = postgres(env.HYPERDRIVE.connectionString, {
    max: 5,
    fetch_types: false,
    types,
  });
  return {
    sql,
    db: drizzle(sql, { schema: { ...authSchema, ...platformSchema } }),
    close: () => sql.end({ timeout: 1 }).catch(() => {}),
  };
}

export type Db = ReturnType<typeof connect>["db"];
