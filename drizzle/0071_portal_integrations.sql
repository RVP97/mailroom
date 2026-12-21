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
