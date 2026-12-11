-- One node kind: a node is a stage or work, never a type.
--
-- `type` carried five values that no row ever used (the live graph held tasks and
-- stages only), and the edges it justified — `reviews` and `produces` — went with
-- it, along with the `review_decisions` table those edges fed. SQLite cannot drop
-- a column that a CHECK constraint names, so both tables are rebuilt.
--
-- CHECK constraints name columns without a table prefix: SQLite cannot rewrite a
-- qualified reference when the rebuilt table is renamed into place.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`kind` text DEFAULT 'work' NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`workflow_state` text NOT NULL,
	`stage_node_id` text,
	`order` integer DEFAULT 0 NOT NULL,
	`stage_json` text,
	`executor_platform` text,
	`executor_profile_id` text,
	`model_override` text,
	`reviewer_profile_id` text,
	`review_required` integer DEFAULT false NOT NULL,
	`retry_policy_json` text NOT NULL,
	`workspace_id` text,
	`priority` integer DEFAULT 0 NOT NULL,
	`acceptance_criteria_json` text DEFAULT '[]' NOT NULL,
	`result_json` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`parent_node_id` text,
	`external_ref` text,
	`policy_version` integer,
	`last_run_id` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`stage_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewer_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "nodes_kind_check" CHECK(kind in ('stage', 'work')),
	CONSTRAINT "nodes_stage_config_check" CHECK(("kind" = 'stage' and "stage_json" is not null and "stage_node_id" is null) or ("kind" = 'work' and "stage_json" is null)),
	CONSTRAINT "nodes_executor_pair_check" CHECK(("executor_platform" is null) = ("executor_profile_id" is null)),
	CONSTRAINT "nodes_created_at_check" CHECK("created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_updated_at_check" CHECK("updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_completed_at_check" CHECK("completed_at" is null or "completed_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
INSERT INTO `__new_nodes`("id", "board_id", "kind", "title", "body", "workflow_state", "stage_node_id", "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at")
SELECT "id", "board_id", "kind", "title", "body", "workflow_state", "stage_node_id", "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at" FROM `nodes`;--> statement-breakpoint
DROP TABLE `nodes`;--> statement-breakpoint
ALTER TABLE `__new_nodes` RENAME TO `nodes`;--> statement-breakpoint
CREATE TABLE `__new_edges` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`source_node_id` text NOT NULL,
	`target_node_id` text NOT NULL,
	`type` text NOT NULL,
	`required` integer NOT NULL,
	`label` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "edges_type_check" CHECK("type" in ('blocks', 'decomposes', 'informs', 'follows', 'relates')),
	CONSTRAINT "edges_not_self_check" CHECK("source_node_id" <> "target_node_id"),
	CONSTRAINT "edges_created_at_check" CHECK("created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
INSERT INTO `__new_edges`("id", "board_id", "source_node_id", "target_node_id", "type", "required", "label", "metadata_json", "created_at")
SELECT "id", "board_id", "source_node_id", "target_node_id", "type", "required", "label", "metadata_json", "created_at" FROM `edges`
WHERE "type" in ('blocks', 'decomposes', 'informs', 'follows', 'relates');--> statement-breakpoint
DROP TABLE `edges`;--> statement-breakpoint
ALTER TABLE `__new_edges` RENAME TO `edges`;--> statement-breakpoint
DROP TABLE IF EXISTS `review_decisions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `nodes_board_state_idx` ON `nodes` (`board_id`,`workflow_state`);--> statement-breakpoint
CREATE INDEX `nodes_board_kind_order_idx` ON `nodes` (`board_id`,`kind`,`order`);--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_stage_order_unique` ON `nodes` (`board_id`, `order`) WHERE `kind` = 'stage';--> statement-breakpoint
CREATE INDEX `nodes_stage_node_idx` ON `nodes` (`stage_node_id`);--> statement-breakpoint
CREATE INDEX `nodes_parent_idx` ON `nodes` (`parent_node_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `edges_source_target_type_unique` ON `edges` (`source_node_id`,`target_node_id`,`type`);--> statement-breakpoint
CREATE INDEX `edges_target_type_idx` ON `edges` (`target_node_id`,`type`);
