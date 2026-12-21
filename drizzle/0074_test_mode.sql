-- Test API keys (mr_test_…): their emails are kept here, apart from real ones, and never reach SES.
ALTER TABLE `api_keys` ADD `test` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `test_emails` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE cascade,
	`api_key_id` text,
	`from` text NOT NULL,
	`to` text NOT NULL,
	`cc` text,
	`bcc` text,
	`reply_to` text,
	`subject` text NOT NULL,
	`content` blob NOT NULL,
	`tags` text,
	`unsubscribe_group` text,
	`status` text NOT NULL,
	`last_event` text,
	`error` text,
	`dropped` text,
	`events` text,
	`send_at` text,
	`idempotency_key` text,
	`request_hash` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `test_emails_org_idx` ON `test_emails` (`organization_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `test_emails_created_idx` ON `test_emails` (`created_at`);
--> statement-breakpoint
CREATE INDEX `test_emails_due_idx` ON `test_emails` (`send_at`) WHERE status IN ('queued', 'scheduled');
--> statement-breakpoint
CREATE UNIQUE INDEX `test_emails_idempotency_uidx` ON `test_emails` (`organization_id`, `idempotency_key`);
