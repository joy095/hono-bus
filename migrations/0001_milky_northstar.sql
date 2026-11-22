ALTER TABLE "bus_live_locations" ADD COLUMN "confidence_percentage" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "trip_location_history" ADD COLUMN "confidence_percentage" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "services_created_by_idx" ON "services" USING btree ("created_by");