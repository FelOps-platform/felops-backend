import { index, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core';

export const processedWebhookEvents = pgTable(
  'processed_webhook_events',
  {
    eventId: varchar('event_id', { length: 255 }).primaryKey(),
    eventType: varchar('event_type', { length: 100 }).notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_processed_webhook_events_processed_at').on(t.processedAt)],
);
