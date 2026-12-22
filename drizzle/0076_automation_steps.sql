-- Where each contact went in an automation: one row per step they reached, by the step's own id
-- (kept when steps are added or moved). It answers who is behind each number and a person's path.
CREATE TABLE `automation_visits` (
	`run_id` text NOT NULL REFERENCES `automation_runs`(`id`) ON DELETE cascade,
	`seq` integer NOT NULL,
	`automation_id` text NOT NULL,
	`step_id` text NOT NULL,
	`step_type` text NOT NULL,
	`day` text NOT NULL,
	`entered_at` text NOT NULL,
	`left_at` text,
	`outcome` text,
	`email_id` text,
	PRIMARY KEY(`run_id`, `seq`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX `automation_visits_step_idx` ON `automation_visits` (`automation_id`, `step_id`, `entered_at`, `run_id`, `outcome`);
--> statement-breakpoint
CREATE INDEX `automation_visits_email_idx` ON `automation_visits` (`email_id`) WHERE email_id IS NOT NULL;
--> statement-breakpoint
-- The same, counted by the day the contact reached the step, so the canvas never counts rows.
-- step_id '' is the automation itself: who started that day, and how their run ended.
CREATE TABLE `automation_step_days` (
	`automation_id` text NOT NULL REFERENCES `automations`(`id`) ON DELETE cascade,
	`step_id` text NOT NULL,
	`day` text NOT NULL,
	`entered` integer DEFAULT 0 NOT NULL,
	`went_on` integer DEFAULT 0 NOT NULL,
	`went_no` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`goal` integer DEFAULT 0 NOT NULL,
	`unsubscribed` integer DEFAULT 0 NOT NULL,
	`failed` integer DEFAULT 0 NOT NULL,
	`exited` integer DEFAULT 0 NOT NULL,
	`canceled` integer DEFAULT 0 NOT NULL,
	`deleted` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`automation_id`, `step_id`, `day`)
) WITHOUT ROWID;
--> statement-breakpoint
-- The step that sent an email, and its numbers read from the index alone.
ALTER TABLE `emails` ADD `automation_id` text;
--> statement-breakpoint
ALTER TABLE `emails` ADD `automation_step` text;
--> statement-breakpoint
CREATE INDEX `emails_automation_idx` ON `emails` (`automation_id`, `automation_step`, `created_at`, `status`, `sent_at`, `delivered_at`, `opened_at`, `clicked_at`) WHERE automation_id IS NOT NULL;
--> statement-breakpoint
-- Changes to an automation that's on (or paused), kept apart until someone publishes them.
ALTER TABLE `automations` ADD `draft` text;
--> statement-breakpoint
ALTER TABLE `automations` ADD `draft_at` text;
--> statement-breakpoint
-- Since when its steps are counted (null: always).
ALTER TABLE `automations` ADD `counted_since` text;
--> statement-breakpoint
CREATE INDEX `automation_runs_status_idx` ON `automation_runs` (`automation_id`, `status`, `created_at`);
--> statement-breakpoint
CREATE INDEX `automation_runs_started_idx` ON `automation_runs` (`automation_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `automation_runs_goal_idx` ON `automation_runs` (`automation_id`, `created_at`) WHERE converted_at IS NOT NULL;
--> statement-breakpoint
UPDATE `automations` SET `counted_since` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `id` IN (SELECT `automation_id` FROM `automation_runs`);
--> statement-breakpoint
-- Who's under way now, at the step they're at: 'p' and its index path, the id a step has until it's
-- saved again (src/lib/automation-steps.ts). Waiting, a run already points past its wait: it's at the wait.
INSERT INTO `automation_visits` (`run_id`, `seq`, `automation_id`, `step_id`, `step_type`, `day`, `entered_at`)
SELECT `id`, 0, `automation_id`, 'p' || replace(substr(`place`, 2, length(`place`) - 2), ',', '-'), `type`, substr(`updated_at`, 1, 10), `updated_at`
FROM (
	SELECT `id`, `automation_id`, `updated_at`, `place`, json_extract(`steps`, '$[' || replace(substr(`place`, 2, length(`place`) - 2), ',', '].no[') || '].type') AS `type`
	FROM (
		SELECT `id`, `automation_id`, `updated_at`, `steps`,
			CASE WHEN `next_at` > `updated_at` AND `before` IS NOT NULL AND json_extract(`steps`, '$[' || replace(substr(`before`, 2, length(`before`) - 2), ',', '].no[') || '].type') = 'wait' THEN `before` ELSE `at` END AS `place`
		FROM (
			SELECT `r`.`id`, `r`.`automation_id`, `r`.`updated_at`, `r`.`next_at`, `a`.`steps`,
				coalesce(`r`.`path`, json_array(`r`.`step`)) AS `at`,
				CASE WHEN json_extract(coalesce(`r`.`path`, json_array(`r`.`step`)), '$[#-1]') > 0 THEN json_set(coalesce(`r`.`path`, json_array(`r`.`step`)), '$[#-1]', json_extract(coalesce(`r`.`path`, json_array(`r`.`step`)), '$[#-1]') - 1) END AS `before`
			FROM `automation_runs` `r` JOIN `automations` `a` ON `a`.`id` = `r`.`automation_id`
			WHERE `r`.`status` = 'active'
		)
	)
)
WHERE `type` IS NOT NULL;
--> statement-breakpoint
INSERT INTO `automation_step_days` (`automation_id`, `step_id`, `day`, `entered`)
SELECT `automation_id`, `step_id`, `day`, COUNT(*) FROM `automation_visits` GROUP BY `automation_id`, `step_id`, `day`;
--> statement-breakpoint
-- Every run so far, by the day it started (in UTC) and how it ended.
INSERT INTO `automation_step_days` (`automation_id`, `step_id`, `day`, `entered`, `went_on`, `goal`, `unsubscribed`, `failed`, `exited`, `canceled`, `deleted`)
SELECT `automation_id`, '', substr(`created_at`, 1, 10), COUNT(*),
	SUM(`status` = 'done' AND (`converted_at` IS NULL OR `converted_at` <> `updated_at`)),
	SUM(`status` = 'done' AND `converted_at` IS NOT NULL AND `converted_at` = `updated_at`),
	SUM(`status` = 'exited' AND coalesce(`error`, '') = 'The contact unsubscribed'),
	SUM(`status` = 'failed'),
	SUM(`status` = 'exited' AND coalesce(`error`, '') NOT IN ('The contact unsubscribed', 'The contact was deleted')),
	SUM(`status` = 'canceled'),
	SUM(`status` = 'exited' AND coalesce(`error`, '') = 'The contact was deleted')
FROM `automation_runs` WHERE `automation_id` IN (SELECT `id` FROM `automations`) GROUP BY `automation_id`, substr(`created_at`, 1, 10);
