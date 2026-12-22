-- Search inside messages (src/server/message-index.ts writes it, src/server/inbox-search.ts reads
-- it). `message_index` has a row for each message that can be found: what was received, replies
-- sent, chat lines and internal notes. Its id is the FTS row's too, and grows with the message's
-- time, so the newest matches are read first and a date is a range of ids.
CREATE TABLE `message_index` (
	`id` integer PRIMARY KEY NOT NULL,
	`ref` text NOT NULL,
	`conversation_id` text NOT NULL,
	`kind` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_index_ref_uidx` ON `message_index` (`ref`);
--> statement-breakpoint
CREATE INDEX `message_index_conversation_idx` ON `message_index` (`conversation_id`);
--> statement-breakpoint
-- What a received email says (its body is in R2), trimmed and without what it quotes: search shows
-- the matching words from here. Other messages' text is already in their own tables.
CREATE TABLE `message_texts` (
	`id` integer PRIMARY KEY NOT NULL,
	`text` text NOT NULL
);
--> statement-breakpoint
-- The words only (contentless). Runs of 4+ digits are in `codes` and nowhere else, except in
-- addresses: someone who sees digits as dots is never searched against that column.
CREATE VIRTUAL TABLE `message_search` USING fts5(scope, subject, sender, recipients, body, codes, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 2");
