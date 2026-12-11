PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`kind` text DEFAULT 'work' NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`workflow_state` text NOT NULL,
	`column_id` text,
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
	FOREIGN KEY (`column_id`) REFERENCES `columns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`stage_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewer_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "nodes_kind_check" CHECK("__new_nodes"."kind" in ('stage', 'work')),
	CONSTRAINT "nodes_type_check" CHECK("__new_nodes"."type" in ('task', 'milestone', 'decision', 'review', 'artifact', 'stage')),
	CONSTRAINT "nodes_kind_type_check" CHECK(("__new_nodes"."kind" = 'stage' and "__new_nodes"."type" = 'stage') or ("__new_nodes"."kind" = 'work' and "__new_nodes"."type" <> 'stage')),
	CONSTRAINT "nodes_stage_config_check" CHECK(("__new_nodes"."kind" = 'stage' and "__new_nodes"."stage_json" is not null and "__new_nodes"."stage_node_id" is null) or ("__new_nodes"."kind" = 'work' and "__new_nodes"."stage_json" is null)),
	CONSTRAINT "nodes_executor_pair_check" CHECK(("__new_nodes"."executor_platform" is null) = ("__new_nodes"."executor_profile_id" is null)),
	CONSTRAINT "nodes_created_at_check" CHECK("__new_nodes"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_updated_at_check" CHECK("__new_nodes"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_completed_at_check" CHECK("__new_nodes"."completed_at" is null or "__new_nodes"."completed_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
INSERT INTO `__new_nodes`("id", "board_id", "kind", "type", "title", "body", "workflow_state", "column_id", "stage_node_id", "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at") SELECT "id", "board_id", "kind", "type", "title", "body", "workflow_state", "column_id", "stage_node_id", "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at" FROM `nodes`;--> statement-breakpoint
DROP TABLE `nodes`;--> statement-breakpoint
ALTER TABLE `__new_nodes` RENAME TO `nodes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `nodes_board_state_idx` ON `nodes` (`board_id`,`workflow_state`);--> statement-breakpoint
CREATE INDEX `nodes_board_kind_order_idx` ON `nodes` (`board_id`,`kind`,`order`);--> statement-breakpoint
CREATE INDEX `nodes_column_idx` ON `nodes` (`column_id`);--> statement-breakpoint
CREATE INDEX `nodes_stage_node_idx` ON `nodes` (`stage_node_id`);--> statement-breakpoint
CREATE INDEX `nodes_parent_idx` ON `nodes` (`parent_node_id`);--> statement-breakpoint
ALTER TABLE `policy_versions` ADD `stage_node_id` text REFERENCES nodes(id) ON DELETE CASCADE;
