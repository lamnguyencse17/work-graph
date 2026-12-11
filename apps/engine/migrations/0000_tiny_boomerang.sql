CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text NOT NULL,
	`run_id` integer,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "artifacts_size_check" CHECK("artifacts"."size_bytes" >= 0),
	CONSTRAINT "artifacts_status_check" CHECK("artifacts"."status" in ('available', 'unavailable')),
	CONSTRAINT "artifacts_created_at_check" CHECK("artifacts"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_node_name_unique` ON `artifacts` (`node_id`,`name`);--> statement-breakpoint
CREATE TABLE `boards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`goal` text NOT NULL,
	`default_executor_profile_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`default_executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "boards_created_at_check" CHECK("boards"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "boards_updated_at_check" CHECK("boards"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE TABLE `check_results` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text NOT NULL,
	`run_id` integer NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`evidence_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "check_results_status_check" CHECK("check_results"."status" in ('passed', 'failed', 'skipped')),
	CONSTRAINT "check_results_created_at_check" CHECK("check_results"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `check_results_run_name_unique` ON `check_results` (`run_id`,`name`);--> statement-breakpoint
CREATE TABLE `columns` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`guide_text` text NOT NULL,
	`position` integer NOT NULL,
	`color_token` text,
	`icon` text,
	`workflow_state` text NOT NULL,
	`policy_json` text NOT NULL,
	`default_executor_profile_id` text,
	`default_reviewer_profile_id` text,
	`retry_policy_json` text DEFAULT '{}' NOT NULL,
	`policy_version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`default_executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`default_reviewer_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "columns_created_at_check" CHECK("columns"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "columns_updated_at_check" CHECK("columns"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `columns_board_state_unique` ON `columns` (`board_id`,`workflow_state`);--> statement-breakpoint
CREATE UNIQUE INDEX `columns_board_position_unique` ON `columns` (`board_id`,`position`);--> statement-breakpoint
CREATE TABLE `edges` (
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
	CONSTRAINT "edges_type_check" CHECK("edges"."type" in ('blocks', 'decomposes', 'reviews', 'produces', 'informs', 'follows', 'relates')),
	CONSTRAINT "edges_not_self_check" CHECK("edges"."source_node_id" <> "edges"."target_node_id"),
	CONSTRAINT "edges_created_at_check" CHECK("edges"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `edges_source_target_type_unique` ON `edges` (`source_node_id`,`target_node_id`,`type`);--> statement-breakpoint
CREATE INDEX `edges_target_type_idx` ON `edges` (`target_node_id`,`type`);--> statement-breakpoint
CREATE TABLE `events` (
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
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "events_actor_type_check" CHECK("events"."actor_type" in ('human', 'orchestrator', 'worker', 'engine')),
	CONSTRAINT "events_created_at_check" CHECK("events"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `events_board_id_idx` ON `events` (`board_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_run_id_idx` ON `events` (`run_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_node_id_idx` ON `events` (`node_id`,`id`);--> statement-breakpoint
CREATE TABLE `interactions` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text NOT NULL,
	`run_id` integer NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`request_json` text NOT NULL,
	`response_json` text,
	`answered_at` text,
	`approver_kind` text,
	`approver_run_id` integer,
	`approver_node_id` text,
	`stale_at` text,
	`stale_reason` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approver_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`approver_node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "interactions_type_check" CHECK("interactions"."type" in ('question', 'approval', 'steer')),
	CONSTRAINT "interactions_status_check" CHECK("interactions"."status" in ('waiting', 'answered', 'approved', 'rejected', 'expired', 'cancelled', 'stale')),
	CONSTRAINT "interactions_created_at_check" CHECK("interactions"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `interactions_node_status_idx` ON `interactions` (`node_id`,`status`);--> statement-breakpoint
CREATE INDEX `interactions_run_idx` ON `interactions` (`run_id`);--> statement-breakpoint
CREATE TABLE `nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`workflow_state` text NOT NULL,
	`column_id` text NOT NULL,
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
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewer_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "nodes_type_check" CHECK("nodes"."type" in ('task', 'milestone', 'decision', 'review', 'artifact')),
	CONSTRAINT "nodes_executor_pair_check" CHECK(("nodes"."executor_platform" is null) = ("nodes"."executor_profile_id" is null)),
	CONSTRAINT "nodes_created_at_check" CHECK("nodes"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_updated_at_check" CHECK("nodes"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "nodes_completed_at_check" CHECK("nodes"."completed_at" is null or "nodes"."completed_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `nodes_board_state_idx` ON `nodes` (`board_id`,`workflow_state`);--> statement-breakpoint
CREATE INDEX `nodes_column_idx` ON `nodes` (`column_id`);--> statement-breakpoint
CREATE INDEX `nodes_parent_idx` ON `nodes` (`parent_node_id`);--> statement-breakpoint
CREATE TABLE `policy_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`column_id` text,
	`version` integer NOT NULL,
	`policy_json` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`column_id`) REFERENCES `columns`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "policy_versions_version_check" CHECK("policy_versions"."version" >= 1),
	CONSTRAINT "policy_versions_created_at_check" CHECK("policy_versions"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `policy_versions_scope_unique` ON `policy_versions` (`board_id`,`column_id`,`version`);--> statement-breakpoint
CREATE TABLE `provider_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`name` text NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`models_json` text NOT NULL,
	`role_defaults_json` text NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`tool_permissions_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "provider_profiles_platform_check" CHECK("provider_profiles"."platform" in ('hermes', 'claude')),
	CONSTRAINT "provider_profiles_created_at_check" CHECK("provider_profiles"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "provider_profiles_updated_at_check" CHECK("provider_profiles"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE TABLE `review_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text NOT NULL,
	`edge_id` text NOT NULL,
	`approved` integer NOT NULL,
	`reviewed_run_id` integer NOT NULL,
	`reviewer_run_id` integer NOT NULL,
	`stale_at` text,
	`stale_reason` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`edge_id`) REFERENCES `edges`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reviewed_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reviewer_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "review_decisions_approved_check" CHECK("review_decisions"."approved" in (0, 1)),
	CONSTRAINT "review_decisions_stale_check" CHECK(("review_decisions"."stale_at" is null and "review_decisions"."stale_reason" is null) or ("review_decisions"."stale_at" is not null and "review_decisions"."stale_reason" is not null and length(trim("review_decisions"."stale_reason")) > 0)),
	CONSTRAINT "review_decisions_created_at_check" CHECK("review_decisions"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "review_decisions_stale_at_check" CHECK("review_decisions"."stale_at" is null or "review_decisions"."stale_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `review_decisions_board_idx` ON `review_decisions` (`board_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `review_decisions_edge_idx` ON `review_decisions` (`edge_id`);--> statement-breakpoint
CREATE TABLE `run_retry_links` (
	`run_id` integer NOT NULL,
	`related_run_id` integer NOT NULL,
	`relation` text NOT NULL,
	PRIMARY KEY(`run_id`, `relation`),
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`related_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "run_retry_links_not_self_check" CHECK("run_retry_links"."run_id" <> "run_retry_links"."related_run_id"),
	CONSTRAINT "run_retry_links_relation_check" CHECK("run_retry_links"."relation" in ('retry_of', 'continuation_of', 'reviewed'))
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`node_id` text NOT NULL,
	`platform` text NOT NULL,
	`model` text NOT NULL,
	`executor_profile_id` text NOT NULL,
	`policy_version` integer NOT NULL,
	`role` text NOT NULL,
	`attempt` integer NOT NULL,
	`status` text NOT NULL,
	`retryability` text NOT NULL,
	`retry_reason` text,
	`retry_actions_json` text DEFAULT '[]' NOT NULL,
	`retry_of_run_id` integer,
	`continuation_of_run_id` integer,
	`provider_session_id` text,
	`reviewed_run_id` integer,
	`workspace_id` text,
	`lease_owner` text,
	`lease_expires_at` text,
	`heartbeat_at` text,
	`started_at` text,
	`ended_at` text,
	`exit_reason` text,
	`error_json` text,
	`usage_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "runs_platform_check" CHECK("runs"."platform" in ('hermes', 'claude')),
	CONSTRAINT "runs_role_check" CHECK("runs"."role" in ('worker', 'orchestrator', 'reviewer')),
	CONSTRAINT "runs_attempt_check" CHECK("runs"."attempt" >= 1),
	CONSTRAINT "runs_status_check" CHECK("runs"."status" in ('queued', 'starting', 'running', 'paused', 'waiting_input', 'waiting_approval', 'review', 'completing', 'completed', 'failed', 'cancelled', 'reclaimed')),
	CONSTRAINT "runs_created_at_check" CHECK("runs"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_updated_at_check" CHECK("runs"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_lease_expires_at_check" CHECK("runs"."lease_expires_at" is null or "runs"."lease_expires_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_started_at_check" CHECK("runs"."started_at" is null or "runs"."started_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_ended_at_check" CHECK("runs"."ended_at" is null or "runs"."ended_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runs_one_live_per_node` ON `runs` (`node_id`) WHERE "runs"."status" in ('queued','starting','running','paused','waiting_input','waiting_approval','review','completing');--> statement-breakpoint
CREATE INDEX `runs_node_created_idx` ON `runs` (`node_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `runs_status_lease_idx` ON `runs` (`status`,`lease_expires_at`);--> statement-breakpoint
CREATE TABLE `transitions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text NOT NULL,
	`run_id` integer NOT NULL,
	`from_state` text NOT NULL,
	`to_state` text NOT NULL,
	`proposal_json` text NOT NULL,
	`validation_json` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "transitions_actor_type_check" CHECK("transitions"."actor_type" in ('human', 'orchestrator', 'worker', 'engine')),
	CONSTRAINT "transitions_created_at_check" CHECK("transitions"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE INDEX `transitions_node_created_idx` ON `transitions` (`node_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`node_id` text,
	`path` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "workspaces_status_check" CHECK("workspaces"."status" in ('active', 'paused', 'archived')),
	CONSTRAINT "workspaces_created_at_check" CHECK("workspaces"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "workspaces_updated_at_check" CHECK("workspaces"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_node_unique` ON `workspaces` (`node_id`);--> statement-breakpoint
CREATE TRIGGER `events_no_update` BEFORE UPDATE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;--> statement-breakpoint
CREATE TRIGGER `events_no_delete` BEFORE DELETE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;