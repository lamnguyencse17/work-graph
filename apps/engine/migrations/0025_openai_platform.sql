-- The durable platform vocabulary gains `openai`, the endpoint adapter the
-- provider registry registers alongside Hermes and Claude.
--
-- `platform` is durable data: a run row and a provider-profile row carry it, and
-- SQLite is what refuses a value the contract does not know. Widening the allowed
-- set means rebuilding the two tables that constrain it, because SQLite cannot
-- alter a CHECK in place. The rebuild is the shape earlier migrations use for
-- `nodes`: create the replacement, copy every column by name, drop the original,
-- rename, and re-create the indexes the original owned.
--
-- Nothing else changes: no column is added, dropped or retyped, and every row is
-- copied verbatim.

PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_provider_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`name` text NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`models_json` text NOT NULL,
	`role_defaults_json` text NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`tool_permissions_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL, `effort` text, `role_efforts_json` text NOT NULL DEFAULT '{"worker":null,"orchestrator":null,"reviewer":null}',
	CONSTRAINT "provider_profiles_platform_check" CHECK("__new_provider_profiles"."platform" in ('hermes', 'claude', 'openai')),
	CONSTRAINT "provider_profiles_created_at_check" CHECK("__new_provider_profiles"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "provider_profiles_updated_at_check" CHECK("__new_provider_profiles"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
INSERT INTO `__new_provider_profiles`("id", "platform", "name", "config_json", "models_json", "role_defaults_json", "capabilities_json", "tool_permissions_json", "created_at", "updated_at", "effort", "role_efforts_json") SELECT "id", "platform", "name", "config_json", "models_json", "role_defaults_json", "capabilities_json", "tool_permissions_json", "created_at", "updated_at", "effort", "role_efforts_json" FROM `provider_profiles`;--> statement-breakpoint
DROP TABLE `provider_profiles`;--> statement-breakpoint
ALTER TABLE `__new_provider_profiles` RENAME TO `provider_profiles`;--> statement-breakpoint
CREATE TABLE `__new_runs` (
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
	`updated_at` text NOT NULL, `provider_version` text, `provider_profile` text, `provider_name` text, `provider_capabilities_json` text, `origin_state` text,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "runs_platform_check" CHECK("__new_runs"."platform" in ('hermes', 'claude', 'openai')),
	CONSTRAINT "runs_role_check" CHECK("__new_runs"."role" in ('worker', 'orchestrator', 'reviewer')),
	CONSTRAINT "runs_attempt_check" CHECK("__new_runs"."attempt" >= 1),
	CONSTRAINT "runs_status_check" CHECK("__new_runs"."status" in ('queued', 'starting', 'running', 'paused', 'waiting_input', 'waiting_approval', 'review', 'completing', 'completed', 'failed', 'cancelled', 'reclaimed')),
	CONSTRAINT "runs_created_at_check" CHECK("__new_runs"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_updated_at_check" CHECK("__new_runs"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_lease_expires_at_check" CHECK("__new_runs"."lease_expires_at" is null or "__new_runs"."lease_expires_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_started_at_check" CHECK("__new_runs"."started_at" is null or "__new_runs"."started_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_ended_at_check" CHECK("__new_runs"."ended_at" is null or "__new_runs"."ended_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);--> statement-breakpoint
INSERT INTO `__new_runs`("id", "node_id", "platform", "model", "executor_profile_id", "policy_version", "role", "attempt", "status", "retryability", "retry_reason", "retry_actions_json", "retry_of_run_id", "continuation_of_run_id", "provider_session_id", "reviewed_run_id", "workspace_id", "lease_owner", "lease_expires_at", "heartbeat_at", "started_at", "ended_at", "exit_reason", "error_json", "usage_json", "created_at", "updated_at", "provider_version", "provider_profile", "provider_name", "provider_capabilities_json", "origin_state") SELECT "id", "node_id", "platform", "model", "executor_profile_id", "policy_version", "role", "attempt", "status", "retryability", "retry_reason", "retry_actions_json", "retry_of_run_id", "continuation_of_run_id", "provider_session_id", "reviewed_run_id", "workspace_id", "lease_owner", "lease_expires_at", "heartbeat_at", "started_at", "ended_at", "exit_reason", "error_json", "usage_json", "created_at", "updated_at", "provider_version", "provider_profile", "provider_name", "provider_capabilities_json", "origin_state" FROM `runs`;--> statement-breakpoint
DROP TABLE `runs`;--> statement-breakpoint
ALTER TABLE `__new_runs` RENAME TO `runs`;--> statement-breakpoint
CREATE UNIQUE INDEX `runs_one_live_per_node` ON `runs` (`node_id`) WHERE "runs"."status" in ('queued','starting','running','paused','waiting_input','waiting_approval','review','completing');--> statement-breakpoint
CREATE INDEX `runs_node_created_idx` ON `runs` (`node_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `runs_status_lease_idx` ON `runs` (`status`,`lease_expires_at`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
