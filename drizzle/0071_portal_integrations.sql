-- Customer portal: a company's tickets are shared only when a teammate turns it on for that
-- company, and only among the people a teammate included. Off for every company there is, whoever
-- the email domain linked to it.
ALTER TABLE `companies` ADD COLUMN `portal_sharing` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `contacts` ADD COLUMN `portal_company_id` text;
--> statement-breakpoint
CREATE INDEX `contacts_portal_company_idx` ON `contacts` (`portal_company_id`) WHERE portal_company_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `portal_tokens_expires_idx` ON `portal_tokens` (`expires_at`);
--> statement-breakpoint
-- Webhook events already taken (Stripe, Polar, Lemon Squeezy, Slack, WhatsApp, Telegram send some
-- twice). done_at null: being handled; one left behind by a Worker that died is taken again.
CREATE TABLE `webhook_receipts` (
	`key` text PRIMARY KEY NOT NULL,
	`claimed_at` text NOT NULL,
	`done_at` text
);
--> statement-breakpoint
CREATE INDEX `webhook_receipts_claimed_idx` ON `webhook_receipts` (`claimed_at`);
--> statement-breakpoint
-- The Slack thread about a conversation, so a plain reply in it reaches the conversation.
CREATE TABLE `slack_threads` (
	`organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE cascade,
	`channel` text NOT NULL,
	`thread_ts` text NOT NULL,
	`conversation_id` text NOT NULL REFERENCES `conversations`(`id`) ON DELETE cascade,
	`created_at` text NOT NULL,
	PRIMARY KEY (`organization_id`, `channel`, `thread_ts`)
);
--> statement-breakpoint
CREATE INDEX `slack_threads_conversation_idx` ON `slack_threads` (`conversation_id`);

--> statement-breakpoint
-- Billing: Stripe names the customer by id only on a subscription, so the email learned from
-- checkouts, invoices and customers is kept with it.
CREATE TABLE `billing_customers` (
	`connector_id` text NOT NULL REFERENCES `billing_connectors`(`id`) ON DELETE cascade,
	`customer_id` text NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`domain` text,
	`event_at` text NOT NULL,
	PRIMARY KEY (`connector_id`, `customer_id`)
);
--> statement-breakpoint
CREATE INDEX `billing_customers_domain_idx` ON `billing_customers` (`domain`);
--> statement-breakpoint
-- Each subscription as its last event had it: a company's MRR is the sum of its people's.
CREATE TABLE `billing_subscriptions` (
	`connector_id` text NOT NULL REFERENCES `billing_connectors`(`id`) ON DELETE cascade,
	`subscription_id` text NOT NULL,
	`customer_id` text NOT NULL,
	`status` text NOT NULL,
	`plan` text,
	`mrr` real,
	`currency` text,
	`event_at` text NOT NULL,
	PRIMARY KEY (`connector_id`, `subscription_id`)
);
--> statement-breakpoint
CREATE INDEX `billing_subscriptions_customer_idx` ON `billing_subscriptions` (`connector_id`, `customer_id`);
--> statement-breakpoint
-- Events that came before their customer's email was known (a subscription starts before its
-- checkout completes): recorded once it is.
CREATE TABLE `billing_pending` (
	`id` text PRIMARY KEY NOT NULL,
	`connector_id` text NOT NULL REFERENCES `billing_connectors`(`id`) ON DELETE cascade,
	`customer_id` text NOT NULL,
	`event` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `billing_pending_customer_idx` ON `billing_pending` (`connector_id`, `customer_id`);
--> statement-breakpoint
CREATE INDEX `billing_pending_created_idx` ON `billing_pending` (`created_at`);

--> statement-breakpoint
-- A line sent on by WhatsApp or Telegram: how that went. null: a website chat's or the portal's,
-- which its reader gets from here.
ALTER TABLE `chat_messages` ADD COLUMN `delivery` text;
--> statement-breakpoint
ALTER TABLE `chat_messages` ADD COLUMN `delivery_error` text;
--> statement-breakpoint
ALTER TABLE `chat_messages` ADD COLUMN `delivery_at` text;
--> statement-breakpoint
ALTER TABLE `chat_messages` ADD COLUMN `external_id` text;
--> statement-breakpoint
CREATE INDEX `chat_messages_external_idx` ON `chat_messages` (`external_id`) WHERE external_id IS NOT NULL;
