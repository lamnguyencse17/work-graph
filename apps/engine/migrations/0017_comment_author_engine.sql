-- The thread has to be able to say a run ended without answering.
--
-- `author` allowed only 'human' and 'agent', which made the engine's own record —
-- "run #24 ended without an answer: Engine restarted." — impossible to store, so a
-- reclaimed or killed run simply disappeared from the thread and the card looked
-- like it was still thinking. SQLite cannot widen a CHECK in place, so the table is
-- rebuilt with the same columns, indexes and append-only triggers, and the existing
-- rows are copied across unchanged.
--
-- Foreign keys are deferred to the end of the transaction: `comment_reads` points at
-- this table, and both sides of the rebuild are consistent only once the rename has
-- happened.
PRAGMA defer_foreign_keys = ON;--> statement-breakpoint
DROP TRIGGER `node_comments_no_update`;--> statement-breakpoint
DROP TRIGGER `node_comments_no_delete`;--> statement-breakpoint
CREATE TABLE `node_comments_new` (
	`id` text PRIMARY KEY NOT NULL,
	`node_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`run_id` integer,
	CONSTRAINT "node_comments_author_check" CHECK(`author` in ('human', 'agent', 'engine')),
	CONSTRAINT "node_comments_body_check" CHECK(length(trim(`body`)) > 0),
	CONSTRAINT "node_comments_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
INSERT INTO `node_comments_new` (`id`, `node_id`, `author`, `body`, `created_at`, `run_id`)
	SELECT `id`, `node_id`, `author`, `body`, `created_at`, `run_id` FROM `node_comments`;--> statement-breakpoint
DROP TABLE `node_comments`;--> statement-breakpoint
ALTER TABLE `node_comments_new` RENAME TO `node_comments`;--> statement-breakpoint
CREATE INDEX `node_comments_node_idx` ON `node_comments` (`node_id`, `created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `node_comments_run_idx` ON `node_comments` (`run_id`) WHERE `run_id` is not null;--> statement-breakpoint
CREATE TRIGGER `node_comments_no_update` BEFORE UPDATE ON `node_comments`
BEGIN
  SELECT RAISE(ABORT, 'comments are append-only');
END;--> statement-breakpoint
CREATE TRIGGER `node_comments_no_delete` BEFORE DELETE ON `node_comments`
BEGIN
  SELECT RAISE(ABORT, 'comments are append-only');
END;
