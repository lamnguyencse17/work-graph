-- A command approved for a whole board. The row is a standing permission, so it
-- records who gave it and — after revocation — who took it back rather than being
-- deleted, and only live rows take part in a match.
CREATE TABLE `approval_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`pattern` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_by` text,
	`revoked_at` text,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "approval_rules_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `approval_rules_board_idx` ON `approval_rules` (`board_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `approval_rules_live_pattern_idx` ON `approval_rules` (`board_id`,`pattern`) WHERE `revoked_at` is null;
