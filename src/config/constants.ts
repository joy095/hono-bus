/** Tunable limits and enumerations shared across controllers and services. */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// ---- Request body limits (bytes) ---------------------------------------------
export const BODY_LIMIT = {
  standard: 16 * 1024,
  tracking: 4 * 1024,
  tripData: 24 * 1024,
  management: 32 * 1024,
} as const;

// ---- Sessions ------------------------------------------------------------------
/** Guest submission session lifetime. */
export const GUEST_SESSION_TTL_MS = 20 * MINUTE;
/** Passenger GPS-sharing session lifetime. */
export const TRIP_SESSION_TTL_MS = 12 * HOUR;

// ---- GPS / live tracking -------------------------------------------------------
export const SAMPLE_FRESH_MS = 90_000;
export const MAX_ACCURACY_M = 100;
export const MAX_SPEED_KMH = 160;

// ---- Route proximity -------------------------------------------------------------
/** A contributor must be within this distance (m) of the trip's route (line through its ordered stops). */
export const ROUTE_CORRIDOR_M = 10_000;
/** How long the Durable Object caches a trip's route geometry in memory. */
export const ROUTE_CACHE_MS = 10 * MINUTE;

// ---- Contributor WebSocket (GPS ingestion) ----------------------------------------
/** Minimum spacing between accepted samples from one session. */
export const MIN_SAMPLE_INTERVAL_MS = 2_000;
/** Close a contributor socket that has sent no location sample for this long. */
export const WS_IDLE_TIMEOUT_MS = 60_000;
/** How often the Durable Object sweeps for idle / expired contributor sockets. */
export const WS_SWEEP_MS = 30_000;
/** Concurrent contributor sockets allowed per trip. */
export const WS_MAX_CONTRIBUTORS = 100;
/** Consecutive rejected messages before the socket is closed. */
export const WS_MAX_STRIKES = 10;
/** Subscriber keepalive hint (client sends text `ping`, the runtime auto-replies `pong`). */
export const WS_PING_MS = 25_000;
/** Subprotocol a browser client offers as ["trip-session", "<token>"] since it cannot set headers. */
export const WS_AUTH_PROTOCOL = "trip-session";
/** A subscriber (viewer) socket is released after this long without a `ping` (≈3 missed pings). */
export const WS_SUBSCRIBER_IDLE_MS = 75_000;
/** Concurrent viewer sockets allowed per trip. */
export const WS_MAX_SUBSCRIBERS = 1000;
/** Consecutive off-route samples before a contributor socket is closed. */
export const WS_MAX_OFF_ROUTE = 3;
/** Application close codes (4000-4999). */
export const WS_CLOSE = {
  normal: 1000,
  badRequest: 4400,
  unauthorized: 4401, // invalid / expired / revoked session
  outsideRoute: 4403, // contributor is not near this trip's route
  idle: 4408,
  replaced: 4409, // a newer connection for the same session took over
  tooLarge: 4413,
  tooManyErrors: 4429,
} as const;
/** Reports expire this long after they are filed. */
export const REPORT_TTL_MS = 6 * HOUR;

// ---- Enumerations ----------------------------------------------------------------
export const SERVICE_TYPES = new Set([
  "ordinary",
  "express",
  "ac",
  "sleeper",
  "volvo",
  "other",
]);

export const STOP_TYPES = new Set(["boarding", "dropping", "both", "pass_through"]);

/** Per-user status report types (POST /v1/trips/:tripId/status-reports). */
export const REPORT_TYPES = new Set([
  "delay",
  "cancelled",
  "breakdown",
  "diverted",
  "not_started",
  "arrived",
  "crowded",
  "other",
]);

/** Community consensus status values (POST /v1/trips/:tripId/community-status). */
export const COMMUNITY_STATUS_VALUES = new Set([
  "running",
  "delayed",
  "cancelled",
  "breakdown",
  "diverted",
  "not_started",
  "arrived",
  "completed",
  "not_running",
]);

export const MODERATOR_ROLES = ["admin", "moderator"] as const;
