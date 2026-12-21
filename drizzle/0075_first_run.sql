-- The setup checklist (src/server/setup-status.ts) leaves for good once the organization's first
-- real email was delivered: emails are deleted after a while, so when is kept here.
ALTER TABLE `org_sending` ADD `first_delivered_at` text;
--> statement-breakpoint
-- A brand that sends through Resend or Postmark with no AWS behind it has domains without an SES
-- identity (src/server/provision.ts).
ALTER TABLE `domains` ADD `in_ses` integer DEFAULT 1 NOT NULL;
