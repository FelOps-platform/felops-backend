CREATE TABLE "processed_webhook_events" (
	"event_id" varchar(255) PRIMARY KEY,
	"event_type" varchar(100) NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_processed_webhook_events_processed_at" ON "processed_webhook_events" ("processed_at");