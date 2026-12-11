PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`kind` text DEFAULT 'work' NOT NULL,
	`type` text NOT NULL,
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
	CONSTRAINT "nodes_kind_check" CHECK("__new_nodes"."kind" in ('stage', 'work')),
	CONSTRAINT "nodes_type_check" CHECK("__new_nodes"."type" in ('task', 'milestone', 'decision', 'review', 'artifact', 'stage')),
	CONSTRAINT "nodes_kind_type_check" CHECK(("__new_nodes"."kind" = 'stage' and "__new_nodes"."type" = 'stage') or ("__new_nodes"."kind" = 'work' and "__new_nodes"."type" <> 'stage')),
	CONSTRAINT "nodes_stage_config_check" CHECK(("__new_nodes"."kind" = 'stage' and "__new_nodes"."stage_json" is not null and "__new_nodes"."stage_node_id" is null) or ("__new_nodes"."kind" = 'work' and "__new_nodes"."stage_json" is null)),
	CONSTRAINT "nodes_executor_pair_check" CHECK(("__new_nodes"."executor_platform" is null) = ("__new_nodes"."executor_profile_id" is null)),
	CONSTRAINT "nodes_created_at_check" CHECK("__new_nodes"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_updated_at_check" CHECK("__new_nodes"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_completed_at_check" CHECK("__new_nodes"."completed_at" is null or "__new_nodes"."completed_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
INSERT INTO `__new_nodes`("id", "board_id", "kind", "type", "title", "body", "workflow_state", "stage_node_id", "order", "stage_json", "review_required", "retry_policy_json", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "created_at", "updated_at")
SELECT "id", "board_id", 'stage', 'stage', "name", "description", "workflow_state", NULL, "position",
       json_object(
         'description', "description",
         'guide_markdown', CASE WHEN length("guide_text") > 0 THEN "guide_text" ELSE "name" END,
         'color_token', "color_token",
         'icon', "icon",
         'policy', json("policy_json"),
         'default_executor_profile_id', "default_executor_profile_id",
         'default_reviewer_profile_id', "default_reviewer_profile_id",
         'retry_policy', json("retry_policy_json"),
         'policy_version', "policy_version"
       ),
       0, "retry_policy_json", 0, '[]', 'null', '{}', "created_at", "updated_at"
FROM `columns`;--> statement-breakpoint
INSERT INTO `__new_nodes`("id", "board_id", "kind", "type", "title", "body", "workflow_state", "stage_node_id", "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at") SELECT "id", "board_id", "kind", "type", "title", "body", "workflow_state", COALESCE("stage_node_id", "column_id"), "order", "stage_json", "executor_platform", "executor_profile_id", "model_override", "reviewer_profile_id", "review_required", "retry_policy_json", "workspace_id", "priority", "acceptance_criteria_json", "result_json", "metadata_json", "parent_node_id", "external_ref", "policy_version", "last_run_id", "created_at", "updated_at", "completed_at" FROM `nodes`;--> statement-breakpoint
DROP TABLE `nodes`;--> statement-breakpoint
ALTER TABLE `__new_nodes` RENAME TO `nodes`;--> statement-breakpoint
DROP TABLE `columns`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `nodes_board_state_idx` ON `nodes` (`board_id`,`workflow_state`);--> statement-breakpoint
CREATE INDEX `nodes_board_kind_order_idx` ON `nodes` (`board_id`,`kind`,`order`);--> statement-breakpoint
CREATE INDEX `nodes_stage_node_idx` ON `nodes` (`stage_node_id`);--> statement-breakpoint
CREATE INDEX `nodes_parent_idx` ON `nodes` (`parent_node_id`);--> statement-breakpoint
CREATE TABLE `__new_policy_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`column_id` text,
	`stage_node_id` text,
	`version` integer NOT NULL,
	`policy_json` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`stage_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "policy_versions_version_check" CHECK("__new_policy_versions"."version" >= 1),
	CONSTRAINT "policy_versions_created_at_check" CHECK("__new_policy_versions"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
INSERT INTO `__new_policy_versions`("id", "board_id", "column_id", "stage_node_id", "version", "policy_json", "created_by", "created_at") SELECT "id", "board_id", COALESCE("column_id", "stage_node_id"), COALESCE("stage_node_id", "column_id"), "version", "policy_json", "created_by", "created_at" FROM `policy_versions`;--> statement-breakpoint
DROP TABLE `policy_versions`;--> statement-breakpoint
ALTER TABLE `__new_policy_versions` RENAME TO `policy_versions`;--> statement-breakpoint
CREATE UNIQUE INDEX `policy_versions_scope_unique` ON `policy_versions` (`board_id`,`stage_node_id`,`version`) WHERE `stage_node_id` IS NOT NULL;

--> statement-breakpoint
CREATE TABLE `__new_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text,
	`run_id` integer,
	`type` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "events_actor_type_check" CHECK("actor_type" in ('human', 'orchestrator', 'worker', 'engine')),
	CONSTRAINT "events_created_at_check" CHECK("created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
INSERT INTO `__new_events`("id", "board_id", "node_id", "run_id", "type", "actor_type", "actor_id", "payload_json", "created_at") SELECT "id", "board_id", "node_id", "run_id", "type", "actor_type", "actor_id", "payload_json", "created_at" FROM `events`;--> statement-breakpoint
DROP TABLE `events`;--> statement-breakpoint
ALTER TABLE `__new_events` RENAME TO `events`;--> statement-breakpoint
CREATE INDEX `events_board_id_idx` ON `events` (`board_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_run_id_idx` ON `events` (`run_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_node_id_idx` ON `events` (`node_id`,`id`);--> statement-breakpoint
CREATE TRIGGER `events_no_update` BEFORE UPDATE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;--> statement-breakpoint
CREATE TRIGGER `events_no_delete` BEFORE DELETE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;
