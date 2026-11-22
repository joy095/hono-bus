CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "rate_limit_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_user_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"reason" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bus_live_locations" (
	"trip_id" text PRIMARY KEY NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_m" real,
	"confidence" text NOT NULL,
	"contributor_band" text NOT NULL,
	"last_updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bus_status_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"reporter_user_id" text,
	"guest_session_id" text,
	"reporter_key" text NOT NULL,
	"status" text NOT NULL,
	"details" text,
	"source" text DEFAULT 'community' NOT NULL,
	"report_state" text DEFAULT 'unconfirmed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "status_reports_trip_reporter_uq" UNIQUE("trip_id","reporter_key")
);
--> statement-breakpoint
CREATE TABLE "community_submission_votes" (
	"submission_id" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_submission_votes_submission_id_reviewer_id_pk" PRIMARY KEY("submission_id","reviewer_id")
);
--> statement-breakpoint
CREATE TABLE "gps_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"session_id" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_m" real NOT NULL,
	"speed_kmh" real,
	"recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guest_bus_submissions" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text,
	"name" text NOT NULL,
	"normalised_name" text NOT NULL,
	"origin" text NOT NULL,
	"normalised_origin" text NOT NULL,
	"destination" text NOT NULL,
	"normalised_destination" text NOT NULL,
	"service_type" text NOT NULL,
	"stops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"departure_time" text,
	"evidence_url" text,
	"source_url" text,
	"lifecycle" text DEFAULT 'pending' NOT NULL,
	"review_status" text DEFAULT 'pending' NOT NULL,
	"duplicate_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ip_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_submission_idempotency_uq" UNIQUE("ip_hash","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "guest_submission_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"ip_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "guest_submission_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "passenger_trip_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"trip_id" text NOT NULL,
	"user_id" text,
	"token_hash" text NOT NULL,
	"contributor_hash" text NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "passenger_trip_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"bucket_key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_stops" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_stops_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"service_id" text NOT NULL,
	"name" text NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"sequence" integer NOT NULL,
	"stop_type" text DEFAULT 'both' NOT NULL,
	CONSTRAINT "service_stops_service_sequence_uq" UNIQUE("service_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"normalised_name" text NOT NULL,
	"origin" text NOT NULL,
	"normalised_origin" text NOT NULL,
	"destination" text NOT NULL,
	"normalised_destination" text NOT NULL,
	"service_type" text NOT NULL,
	"departure_time" text,
	"direction" text,
	"lifecycle" text DEFAULT 'active' NOT NULL,
	"verification_status" text DEFAULT 'unverified' NOT NULL,
	"source" text DEFAULT 'community' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "services_route_identity_uq" UNIQUE("normalised_name","normalised_origin","normalised_destination")
);
--> statement-breakpoint
CREATE TABLE "status_confirmations" (
	"report_id" text NOT NULL,
	"user_id" text NOT NULL,
	"decision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "status_confirmations_report_id_user_id_pk" PRIMARY KEY("report_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "trip_location_history" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "trip_location_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"trip_id" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_m" real,
	"confidence" text NOT NULL,
	"contributor_band" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trip_status_summaries" (
	"trip_id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'unconfirmed' NOT NULL,
	"confidence_percentage" real DEFAULT 0 NOT NULL,
	"total_reports" integer DEFAULT 0 NOT NULL,
	"supporting_reports" integer DEFAULT 0 NOT NULL,
	"opposing_reports" integer DEFAULT 0 NOT NULL,
	"last_reported_at" timestamp with time zone,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trip_stop_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "trip_stop_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"trip_id" text NOT NULL,
	"service_stop_id" bigint NOT NULL,
	"actual_arrival_at" timestamp with time zone,
	"actual_departure_at" timestamp with time zone,
	"arrival_method" text DEFAULT 'gps_geofence' NOT NULL,
	"confidence" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_stop_events_trip_stop_uq" UNIQUE("trip_id","service_stop_id")
);
--> statement-breakpoint
CREATE TABLE "trip_stop_times" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "trip_stop_times_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"trip_id" text NOT NULL,
	"service_stop_id" bigint NOT NULL,
	"scheduled_arrival_at" timestamp with time zone,
	"scheduled_departure_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_stop_times_trip_stop_uq" UNIQUE("trip_id","service_stop_id")
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" text PRIMARY KEY NOT NULL,
	"service_id" text NOT NULL,
	"scheduled_departure" timestamp with time zone,
	"scheduled_arrival" timestamp with time zone,
	"service_date" date DEFAULT CURRENT_DATE NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"source" text DEFAULT 'community' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bus_live_locations" ADD CONSTRAINT "bus_live_locations_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bus_status_reports" ADD CONSTRAINT "bus_status_reports_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bus_status_reports" ADD CONSTRAINT "bus_status_reports_reporter_user_id_user_id_fk" FOREIGN KEY ("reporter_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bus_status_reports" ADD CONSTRAINT "bus_status_reports_guest_session_id_guest_submission_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_submission_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_submission_votes" ADD CONSTRAINT "community_submission_votes_submission_id_guest_bus_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."guest_bus_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_submission_votes" ADD CONSTRAINT "community_submission_votes_reviewer_id_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gps_updates" ADD CONSTRAINT "gps_updates_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gps_updates" ADD CONSTRAINT "gps_updates_session_id_passenger_trip_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."passenger_trip_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_bus_submissions" ADD CONSTRAINT "guest_bus_submissions_session_id_guest_submission_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."guest_submission_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passenger_trip_sessions" ADD CONSTRAINT "passenger_trip_sessions_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passenger_trip_sessions" ADD CONSTRAINT "passenger_trip_sessions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_stops" ADD CONSTRAINT "service_stops_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_confirmations" ADD CONSTRAINT "status_confirmations_report_id_bus_status_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."bus_status_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_confirmations" ADD CONSTRAINT "status_confirmations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_location_history" ADD CONSTRAINT "trip_location_history_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_status_summaries" ADD CONSTRAINT "trip_status_summaries_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_stop_events" ADD CONSTRAINT "trip_stop_events_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_stop_events" ADD CONSTRAINT "trip_stop_events_service_stop_id_service_stops_id_fk" FOREIGN KEY ("service_stop_id") REFERENCES "public"."service_stops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_stop_times" ADD CONSTRAINT "trip_stop_times_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_stop_times" ADD CONSTRAINT "trip_stop_times_service_stop_id_service_stops_id_fk" FOREIGN KEY ("service_stop_id") REFERENCES "public"."service_stops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "status_reports_trip_time_idx" ON "bus_status_reports" USING btree ("trip_id","created_at");--> statement-breakpoint
CREATE INDEX "community_submission_votes_submission_idx" ON "community_submission_votes" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "gps_updates_trip_time_idx" ON "gps_updates" USING btree ("trip_id","recorded_at");--> statement-breakpoint
CREATE INDEX "gps_updates_session_time_idx" ON "gps_updates" USING btree ("session_id","recorded_at");--> statement-breakpoint
CREATE INDEX "guest_submission_review_idx" ON "guest_bus_submissions" USING btree ("review_status","created_at");--> statement-breakpoint
CREATE INDEX "guest_submission_route_idx" ON "guest_bus_submissions" USING btree ("normalised_origin","normalised_destination");--> statement-breakpoint
CREATE INDEX "guest_sessions_expiry_idx" ON "guest_submission_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "passenger_trip_sessions_trip_idx" ON "passenger_trip_sessions" USING btree ("trip_id","expires_at");--> statement-breakpoint
CREATE INDEX "service_stops_service_idx" ON "service_stops" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "services_route_lookup_idx" ON "services" USING btree ("normalised_origin","normalised_destination");--> statement-breakpoint
CREATE INDEX "services_name_idx" ON "services" USING btree ("normalised_name");--> statement-breakpoint
CREATE INDEX "trip_location_history_trip_time_idx" ON "trip_location_history" USING btree ("trip_id","observed_at");--> statement-breakpoint
CREATE INDEX "trip_stop_events_trip_idx" ON "trip_stop_events" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "trip_stop_times_trip_idx" ON "trip_stop_times" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "trips_service_departure_idx" ON "trips" USING btree ("service_id","scheduled_departure");--> statement-breakpoint
CREATE INDEX "trips_service_date_idx" ON "trips" USING btree ("service_id","service_date","scheduled_departure");