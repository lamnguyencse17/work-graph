-- The run whose summary a comment carries.
--
-- A run's answer belongs in the card's thread beside the request that led to it,
-- but it is not a request: the brief quotes human requests only, so an agent entry
-- must be impossible to confuse with one. Naming the run makes that explicit and
-- makes the write idempotent — one summary per run, whatever a retry does.
ALTER TABLE `node_comments` ADD COLUMN `run_id` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `node_comments_run_idx` ON `node_comments` (`run_id`) WHERE `run_id` is not null;
