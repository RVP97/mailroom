-- The Dispatcher's claim reads two lanes: everything but broadcasts first, then broadcasts, each
-- by when it's due. One small partial index holds both (only waiting emails are in it).
CREATE INDEX `emails_lane_idx` ON `emails` ((`broadcast_id` IS NOT NULL), `send_at`) WHERE status IN ('queued', 'scheduled');--> statement-breakpoint
-- Claims under way, by when they run out: the ones a dead run left, and interrupted single sends.
CREATE INDEX `emails_sending_idx` ON `emails` (`locked_until`) WHERE status = 'sending';--> statement-breakpoint
-- What checks that a Resend or Postmark webhook is theirs (src/server/transports.ts).
ALTER TABLE `brand_transports` ADD `webhook_secret_encrypted` text;
