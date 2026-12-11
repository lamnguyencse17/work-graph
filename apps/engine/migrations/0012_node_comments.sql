-- A card's requests. Editing the card's goal to ask for a change rewrites the
-- scope the earlier runs were given, so the record of what was asked is lost;
-- a comment is appended instead, and the run that read it is recorded beside it.
--
-- Comments are append-only by trigger for that reason, and a comment carries no
-- foreign key to `nodes` for the same reason events do not: the row outlives the
-- card it describes rather than disappearing with it.
CREATE TABLE `node_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`node_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "node_comments_author_check" CHECK(`author` in ('human', 'agent')),
	CONSTRAINT "node_comments_body_check" CHECK(length(trim(`body`)) > 0),
	CONSTRAINT "node_comments_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
CREATE INDEX `node_comments_node_idx` ON `node_comments` (`node_id`, `created_at`);--> statement-breakpoint
-- One row per comment: the first run whose brief carried it owns the read. A
-- second run does not re-read it, which is what makes "since the last run" true.
CREATE TABLE `comment_reads` (
	`comment_id` text PRIMARY KEY NOT NULL,
	`run_id` integer NOT NULL,
	`read_at` text NOT NULL,
	CONSTRAINT "comment_reads_read_at_check" CHECK(`read_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	FOREIGN KEY (`comment_id`) REFERENCES `node_comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `comment_reads_run_idx` ON `comment_reads` (`run_id`);--> statement-breakpoint
CREATE TRIGGER `node_comments_no_update` BEFORE UPDATE ON `node_comments`
BEGIN
  SELECT RAISE(ABORT, 'comments are append-only');
END;--> statement-breakpoint
CREATE TRIGGER `node_comments_no_delete` BEFORE DELETE ON `node_comments`
BEGIN
  SELECT RAISE(ABORT, 'comments are append-only');
END;
