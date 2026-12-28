-- An endpoint can skip a customer message's retries once they no longer matter: the team replied,
-- the conversation is resolved, or a newer message covers it (src/server/webhook-stale.ts).
ALTER TABLE `webhooks` ADD `skip_stale_retries` integer DEFAULT false NOT NULL;
--> statement-breakpoint
-- Why a delivery with status 'skipped' wasn't sent: 'replied' | 'resolved' | 'newer_message'.
ALTER TABLE `webhook_deliveries` ADD `skip_reason` text;
