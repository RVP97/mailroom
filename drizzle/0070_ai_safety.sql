-- Whether the website's signed identity token gave this chat's visitor_email. A visitor can sign in
-- with a token that has no email and type any address: only a signed one identifies them.
ALTER TABLE `conversations` ADD COLUMN `visitor_email_verified` integer;
--> statement-breakpoint
-- claude-sonnet-4-5 was retired on 2026-11-30; Anthropic names claude-sonnet-5-6 as its replacement
-- (https://platform.claude.com/docs/en/about-claude/model-deprecations). Only for keys used with
-- Anthropic itself: a gateway names its own models. The column's default keeps the old id (SQLite
-- can't change one without rebuilding the table), but Mailroom always writes the model.
UPDATE `org_ai_settings`
SET `model` = 'claude-sonnet-5-6'
WHERE `provider` = 'anthropic'
	AND `model` IN ('claude-sonnet-4-5', 'claude-sonnet-4-5-20250929')
	AND (`base_url` IS NULL OR `base_url` = '' OR `base_url` LIKE 'https://api.anthropic.com%');
