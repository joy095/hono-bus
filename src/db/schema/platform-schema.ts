import {
  pgTable,
  text,
  bigint,
  timestamp,
  date,
  integer,
  doublePrecision,
  real,
  jsonb,
  index,
  unique,
  primaryKey,
} from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { sql } from "drizzle-orm";

export const services = pgTable(
  "services",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    normalisedName: text("normalised_name").notNull(),
    origin: text("origin").notNull(),
    normalisedOrigin: text("normalised_origin").notNull(),
    destination: text("destination").notNull(),
    normalisedDestination: text("normalised_destination").notNull(),
    serviceType: text("service_type").notNull(),
    departureTime: text("departure_time"),
    direction: text("direction"),
    lifecycle: text("lifecycle").notNull().default("active"),
    verificationStatus: text("verification_status")
      .notNull()
      .default("unverified"),
    source: text("source").notNull().default("community"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("services_route_lookup_idx").on(
      t.normalisedOrigin,
      t.normalisedDestination,
    ),
    unique("services_route_identity_uq").on(t.normalisedName, t.normalisedOrigin, t.normalisedDestination),
    index("services_name_idx").on(t.normalisedName),
    index("services_created_by_idx").on(t.createdBy),
  ],
);

export const trips = pgTable(
  "trips",
  {
    id: text("id").primaryKey(),
    serviceId: text("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    scheduledDeparture: timestamp("scheduled_departure", {
      withTimezone: true,
    }),
    scheduledArrival: timestamp("scheduled_arrival", { withTimezone: true }),
    // Service date is the local operating date, not necessarily UTC calendar date.
    serviceDate: date("service_date", { mode: "string" }).notNull().default(sql`CURRENT_DATE`),
    status: text("status").notNull().default("scheduled"),
    source: text("source").notNull().default("community"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("trips_service_departure_idx").on(t.serviceId, t.scheduledDeparture),
    index("trips_service_date_idx").on(t.serviceId, t.serviceDate, t.scheduledDeparture),
  ],
);

export const guestSubmissionSessions = pgTable(
  "guest_submission_sessions",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    ipHash: text("ip_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("guest_sessions_expiry_idx").on(t.expiresAt)],
);

export const guestBusSubmissions = pgTable(
  "guest_bus_submissions",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").references(() => guestSubmissionSessions.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    normalisedName: text("normalised_name").notNull(),
    origin: text("origin").notNull(),
    normalisedOrigin: text("normalised_origin").notNull(),
    destination: text("destination").notNull(),
    normalisedDestination: text("normalised_destination").notNull(),
    serviceType: text("service_type").notNull(),
    stops: jsonb("stops").$type<Array<{ name: string; latitude?: number | null; longitude?: number | null; stopType?: string }>>().notNull().default([]),
    departureTime: text("departure_time"),
    evidenceUrl: text("evidence_url"),
    sourceUrl: text("source_url"),
    lifecycle: text("lifecycle").notNull().default("pending"),
    reviewStatus: text("review_status").notNull().default("pending"),
    duplicateCandidates: jsonb("duplicate_candidates")
      .$type<string[]>()
      .notNull()
      .default([]),
    ipHash: text("ip_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("guest_submission_idempotency_uq").on(t.ipHash, t.idempotencyKey),
    index("guest_submission_review_idx").on(t.reviewStatus, t.createdAt),
    index("guest_submission_route_idx").on(
      t.normalisedOrigin,
      t.normalisedDestination,
    ),
  ],
);

/** One vote per signed-in community member prevents repeat votes on a submission. */
export const communitySubmissionVotes = pgTable(
  "community_submission_votes",
  {
    submissionId: text("submission_id")
      .notNull()
      .references(() => guestBusSubmissions.id, { onDelete: "cascade" }),
    reviewerId: text("reviewer_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.submissionId, t.reviewerId] }), index("community_submission_votes_submission_idx").on(t.submissionId)],
);

/** Ordered stops attached to a community-verified service route. */
export const serviceStops = pgTable(
  "service_stops",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    serviceId: text("service_id").notNull().references(() => services.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    sequence: integer("sequence").notNull(),
    stopType: text("stop_type").notNull().default("both"),
  },
  (t) => [unique("service_stops_service_sequence_uq").on(t.serviceId, t.sequence), index("service_stops_service_idx").on(t.serviceId)],
);

export const passengerTripSessions = pgTable(
  "passenger_trip_sessions",
  {
    id: text("id").primaryKey(),
    tripId: text("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    tokenHash: text("token_hash").notNull().unique(),
    contributorHash: text("contributor_hash").notNull(),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("passenger_trip_sessions_trip_idx").on(t.tripId, t.expiresAt)],
);

export const gpsUpdates = pgTable(
  "gps_updates",
  {
    id: text("id").primaryKey(),
    tripId: text("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => passengerTripSessions.id, { onDelete: "cascade" }),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracyM: real("accuracy_m").notNull(),
    speedKmh: real("speed_kmh"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("gps_updates_trip_time_idx").on(t.tripId, t.recordedAt),
    index("gps_updates_session_time_idx").on(t.sessionId, t.recordedAt),
  ],
);

export const busLiveLocations = pgTable("bus_live_locations", {
  tripId: text("trip_id")
    .primaryKey()
    .references(() => trips.id, { onDelete: "cascade" }),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  accuracyM: real("accuracy_m"),
  confidence: text("confidence").notNull(),
  confidencePercentage: real("confidence_percentage").notNull().default(0),
  contributorBand: text("contributor_band").notNull(),
  lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }).notNull(),
});

export const busStatusReports = pgTable(
  "bus_status_reports",
  {
    id: text("id").primaryKey(),
    tripId: text("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    reporterUserId: text("reporter_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Guest reports are tied to a short-lived guest submission session.
    guestSessionId: text("guest_session_id").references(() => guestSubmissionSessions.id, { onDelete: "set null" }),
    // Stable pseudonymous identity used to enforce one current report per contributor/trip.
    reporterKey: text("reporter_key").notNull(),
    status: text("status").notNull(),
    details: text("details"),
    source: text("source").notNull().default("community"),
    reportState: text("report_state").notNull().default("unconfirmed"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    index("status_reports_trip_time_idx").on(t.tripId, t.createdAt),
    unique("status_reports_trip_reporter_uq").on(t.tripId, t.reporterKey),
  ],
);

export const statusConfirmations = pgTable(
  "status_confirmations",
  {
    reportId: text("report_id")
      .notNull()
      .references(() => busStatusReports.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    decision: text("decision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.reportId, t.userId] })],
);

/** Per-trip timetable. Route geometry lives in service_stops; this table stores only trip-specific times. */
export const tripStopTimes = pgTable(
  "trip_stop_times",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tripId: text("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
    serviceStopId: bigint("service_stop_id", { mode: "number" }).notNull().references(() => serviceStops.id, { onDelete: "cascade" }),
    scheduledArrivalAt: timestamp("scheduled_arrival_at", { withTimezone: true }),
    scheduledDepartureAt: timestamp("scheduled_departure_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("trip_stop_times_trip_stop_uq").on(t.tripId, t.serviceStopId),
    index("trip_stop_times_trip_idx").on(t.tripId),
  ],
);

/** Actual stop events are derived only from validated, aggregated GPS coordinates. */
export const tripStopEvents = pgTable(
  "trip_stop_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tripId: text("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
    serviceStopId: bigint("service_stop_id", { mode: "number" }).notNull().references(() => serviceStops.id, { onDelete: "cascade" }),
    actualArrivalAt: timestamp("actual_arrival_at", { withTimezone: true }),
    actualDepartureAt: timestamp("actual_departure_at", { withTimezone: true }),
    arrivalMethod: text("arrival_method").notNull().default("gps_geofence"),
    confidence: real("confidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("trip_stop_events_trip_stop_uq").on(t.tripId, t.serviceStopId),
    index("trip_stop_events_trip_idx").on(t.tripId),
  ],
);

/** Public-safe location snapshots. Individual passenger coordinates are never returned by history APIs. */
export const tripLocationHistory = pgTable(
  "trip_location_history",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tripId: text("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
    latitude: doublePrecision("latitude").notNull(),
    longitude: doublePrecision("longitude").notNull(),
    accuracyM: real("accuracy_m"),
    confidence: text("confidence").notNull(),
    confidencePercentage: real("confidence_percentage").notNull().default(0),
    contributorBand: text("contributor_band").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("trip_location_history_trip_time_idx").on(t.tripId, t.observedAt)],
);

/** Cached community consensus; it is deliberately separate from trips.status and GPS position. */
export const tripStatusSummaries = pgTable("trip_status_summaries", {
  tripId: text("trip_id").primaryKey().references(() => trips.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("unconfirmed"),
  confidencePercentage: real("confidence_percentage").notNull().default(0),
  totalReports: integer("total_reports").notNull().default(0),
  supportingReports: integer("supporting_reports").notNull().default(0),
  opposingReports: integer("opposing_reports").notNull().default(0),
  lastReportedAt: timestamp("last_reported_at", { withTimezone: true }),
  calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  bucketKey: text("bucket_key").primaryKey(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  count: integer("count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    reason: text("reason"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("audit_logs_entity_idx").on(t.entityType, t.entityId, t.createdAt),
  ],
);

