-- Every version of a file a run left, not just the newest.
--
-- `artifacts` stays one row per (node, name) — that is what a reader opens — but a
-- second run that rewrites `REVIEW.txt` moves that row to itself and the first
-- run's copy became unreachable through the API even though it is still on disk in
-- that run's workspace. A version row keeps one entry per (run, name) so the
-- Output tab can show which run produced which copy and open an older one.
CREATE TABLE `artifact_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`node_id` text NOT NULL,
	`run_id` integer NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "artifact_versions_size_check" CHECK(`size_bytes` >= 0),
	CONSTRAINT "artifact_versions_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
-- One entry per run and name: re-registering the same run's file updates the row
-- rather than writing a second version of it.
CREATE UNIQUE INDEX `artifact_versions_run_name_idx` ON `artifact_versions` (`run_id`, `name`);--> statement-breakpoint
CREATE INDEX `artifact_versions_node_name_idx` ON `artifact_versions` (`node_id`, `name`, `created_at`);
