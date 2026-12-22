-- The AI support agent (src/server/ai-agent.ts): how it writes and when it hands over, what it
-- searches, what it did in each conversation, and tests on past conversations.
ALTER TABLE `org_ai_settings` ADD `tone` text;
--> statement-breakpoint
ALTER TABLE `org_ai_settings` ADD `handover_rules` text;
--> statement-breakpoint
-- What the customer is told when a person will answer; null: nothing.
ALTER TABLE `org_ai_settings` ADD `handover_message` text;
--> statement-breakpoint
-- US dollars per million tokens, for a model Mailroom doesn't know the price of.
ALTER TABLE `org_ai_settings` ADD `price_input` real;
--> statement-breakpoint
ALTER TABLE `org_ai_settings` ADD `price_output` real;
--> statement-breakpoint
-- The model that refused tools: it's asked without them from then on.
ALTER TABLE `org_ai_settings` ADD `no_tools_model` text;
--> statement-breakpoint
-- An action that changes something runs on its own only once the organization says so.
ALTER TABLE `ai_actions` ADD `run_alone` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- What it answers is public: it may run for a customer whose identity isn't verified.
ALTER TABLE `ai_actions` ADD `public_data` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `ai_chunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE cascade,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`version` text NOT NULL,
	`position` integer NOT NULL,
	`locale` text,
	`title` text NOT NULL,
	`heading` text,
	`url` text,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_chunks_ref_idx` ON `ai_chunks` (`organization_id`, `kind`, `ref_id`, `version`);
--> statement-breakpoint
CREATE VIRTUAL TABLE `ai_chunks_fts` USING fts5(scope, title, body, tokenize='unicode61');
--> statement-breakpoint
CREATE TABLE `ai_tests` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE cascade,
	`rerun_of` text,
	`status` text NOT NULL,
	`stopped_why` text,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`price_input` real NOT NULL,
	`price_output` real NOT NULL,
	`limit_usd` real NOT NULL,
	`estimate_usd` real NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_tests_org_idx` ON `ai_tests` (`organization_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `ai_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE cascade,
	`conversation_id` text NOT NULL REFERENCES `conversations`(`id`) ON DELETE cascade,
	`message_id` text,
	`test_id` text REFERENCES `ai_tests`(`id`) ON DELETE cascade,
	`position` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`claimed_at` text,
	`outcome` text,
	`cause` text,
	`reason` text,
	`question` text,
	`person_answer` text,
	`reply` text,
	`item_id` text,
	`told_customer` integer DEFAULT 0 NOT NULL,
	`sources` text,
	`steps` text,
	`model` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`ms` integer,
	`mark` text,
	`mark_note` text,
	`marked_by` text,
	`gap` text,
	`gap_closed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_runs_conversation_idx` ON `ai_runs` (`conversation_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `ai_runs_test_idx` ON `ai_runs` (`test_id`, `position`) WHERE test_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `ai_runs_told_idx` ON `ai_runs` (`organization_id`, `created_at`) WHERE told_customer = 1;
--> statement-breakpoint
CREATE INDEX `ai_runs_gap_idx` ON `ai_runs` (`organization_id`, `created_at`) WHERE gap IS NOT NULL AND gap_closed_at IS NULL;
