import type { Env } from "../config/env";
import type { PublicLocation } from "../live/trip-live-hub";

/** Where an aggregate position is pushed. The Worker uses the DO stub; the DO itself broadcasts directly. */
export type LiveSink = {
  publish(location: PublicLocation): Promise<void> | void;
  unavailable(tripId: string): Promise<void> | void;
};

/** Durable Object stub for a trip (one hub per trip). */
const hub = (env: Env, tripId: string) =>
  env.TRIP_LIVE.get(env.TRIP_LIVE.idFromName(tripId));

/** Publish an aggregated trip location to its trip-scoped Durable Object. */
export async function publishLocation(env: Env, location: PublicLocation) {
  await hub(env, location.tripId).fetch("https://trip-live.internal/publish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(location),
  });
}

/** Tell subscribers the trip no longer has a live position. */
export async function markLocationUnavailable(env: Env, tripId: string) {
  await hub(env, tripId).fetch("https://trip-live.internal/unavailable", {
    method: "POST",
  });
}

/** Sink that reaches the hub through its stub (use from the Worker, never from inside the DO). */
export const hubSink = (env: Env): LiveSink => ({
  publish: (location) => publishLocation(env, location),
  unavailable: (tripId) => markLocationUnavailable(env, tripId),
});

/** Open the read-only WebSocket subscription for a trip. */
export function openSubscriberSocket(env: Env, tripId: string) {
  return hub(env, tripId).fetch(
    `https://trip-live.internal/ws?tripId=${encodeURIComponent(tripId)}`,
    { headers: { upgrade: "websocket" } },
  );
}

/**
 * Open the contributor (GPS upload) WebSocket. The session was already verified by the Worker;
 * the hub trusts these headers because only the Worker can reach the stub.
 */
export function openContributorSocket(
  env: Env,
  tripId: string,
  session: { id: string; expiresAt: Date },
  offeredProtocols: string | null,
) {
  const headers: Record<string, string> = {
    upgrade: "websocket",
    "x-session-id": session.id,
    "x-session-exp": String(session.expiresAt.getTime()),
  };
  if (offeredProtocols) headers["sec-websocket-protocol"] = offeredProtocols;
  return hub(env, tripId).fetch(
    `https://trip-live.internal/contribute?tripId=${encodeURIComponent(tripId)}`,
    { headers },
  );
}

/** Close any open contributor socket for a session (e.g. after it is stopped over HTTP). */
export async function closeContributorSockets(env: Env, tripId: string, sessionId: string) {
  await hub(env, tripId).fetch(
    `https://trip-live.internal/disconnect?sessionId=${encodeURIComponent(sessionId)}`,
    { method: "POST" },
  );
}
