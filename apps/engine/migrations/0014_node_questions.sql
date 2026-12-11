-- A question asked beside the card.
--
-- It is not a request and it is not a run: nothing here is read by the brief
-- compiler, so a question cannot change what the card is or what its next run is
-- told. That is the whole reason for a separate table rather than a run row or a
-- comment — a run would appear in the card's history and its lane counts, and a
-- comment would be quoted into the next brief.
--
-- Like comments, the row carries no foreign key to `nodes`: a question asked
-- about a card outlives the card, and deleting a card does not have to delete the
-- reasoning that was done on it.
CREATE TABLE `node_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`node_id` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`answer` text,
	`error_json` text,
	`platform` text,
	`model` text,
	`usage_json` text,
	`created_at` text NOT NULL,
	`answered_at` text,
	CONSTRAINT "node_questions_status_check" CHECK(`status` in ('queued', 'running', 'answered', 'failed', 'cancelled')),
	CONSTRAINT "node_questions_body_check" CHECK(length(trim(`body`)) > 0),
	CONSTRAINT "node_questions_platform_check" CHECK(`platform` is null or `platform` in ('hermes', 'claude')),
	CONSTRAINT "node_questions_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "node_questions_answered_at_check" CHECK(`answered_at` is null or `answered_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
CREATE INDEX `node_questions_node_idx` ON `node_questions` (`node_id`, `created_at`);--> statement-breakpoint
-- One open question per card: two answers in flight would both be written against
-- the same snapshot, and the operator can only read one at a time anyway.
CREATE UNIQUE INDEX `node_questions_one_open_idx` ON `node_questions` (`node_id`) WHERE `status` in ('queued', 'running');
