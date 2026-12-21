-- Opens and clicks by a person apart from the ones a machine made (src/server/human.ts). Columns
-- only, with constant defaults: SQLite adds them without rewriting a row. Emails and days from
-- before keep 0 automatic ones, so they count exactly as they did.
ALTER TABLE `emails` ADD `human_opened_at` text;--> statement-breakpoint
ALTER TABLE `emails` ADD `human_clicked_at` text;--> statement-breakpoint
ALTER TABLE `emails` ADD `auto_open_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `emails` ADD `auto_click_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `email_events` ADD `actor` text;--> statement-breakpoint
ALTER TABLE `email_events` ADD `actor_reason` text;--> statement-breakpoint
ALTER TABLE `daily_stats` ADD `auto_opened` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `daily_stats` ADD `auto_clicked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `domain_stats` ADD `auto_opened` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `domain_stats` ADD `auto_clicked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `provider_stats` ADD `auto_opened` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- When the split starts, which the dashboard says next to the numbers.
INSERT OR IGNORE INTO `app_settings` (`key`, `value`, `updated_at`) VALUES ('human_split_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
