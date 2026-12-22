-- With more than one sending account (an organization's own SES, Resend, Postmark), the Dispatcher
-- claims each account's emails apart, so a slow one never holds the others: each brand's waiting
-- emails, by lane (everything but broadcasts, then broadcasts) and by when they're due.
CREATE INDEX `emails_brand_lane_idx` ON `emails` (`organization_id`, (`broadcast_id` IS NOT NULL), `send_at`) WHERE status IN ('queued', 'scheduled');
