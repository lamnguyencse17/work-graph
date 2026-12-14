-- The database's own invariants for the runtime tables.
--
-- Each of these is a rule the engine also enforces in code. They are here because
-- code can be bypassed: a repair script, a second engine, or a future module that
-- never read the contract. SQLite is the one writer every path goes through, so a
-- rule written here is the only one that cannot be skipped.
--
-- Three tables are rebuilt because SQLite cannot add a CHECK to an existing table.
-- Their rows are copied by column name, so the values survive the rebuild.

PRAGMA foreign_keys=OFF;--> statement-breakpoint

-- `runs`: the identity of a run is fixed at creation, and the timestamps have to
-- describe a run that started before it ended.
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
	`updated_at` text NOT NULL,
	`provider_version` text,
	`provider_profile` text,
	`provider_name` text,
	`provider_capabilities_json` text,
	`origin_state` text,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`executor_profile_id`) REFERENCES `provider_profiles`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "runs_platform_check" CHECK("__new_runs"."platform" in ('hermes', 'claude', 'openai')),
	CONSTRAINT "runs_role_check" CHECK("__new_runs"."role" in ('worker', 'orchestrator', 'reviewer')),
	CONSTRAINT "runs_attempt_check" CHECK("__new_runs"."attempt" >= 1),
	CONSTRAINT "runs_status_check" CHECK("__new_runs"."status" in ('queued', 'starting', 'running', 'paused', 'waiting_input', 'waiting_approval', 'review', 'completing', 'completed', 'failed', 'cancelled', 'reclaimed')),
	CONSTRAINT "runs_retryability_check" CHECK("__new_runs"."retryability" in ('not_applicable', 'retriable', 'retriable_with_changes', 'non_retriable', 'unknown')),
	CONSTRAINT "runs_created_at_check" CHECK("__new_runs"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_updated_at_check" CHECK("__new_runs"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_lease_expires_at_check" CHECK("__new_runs"."lease_expires_at" is null or "__new_runs"."lease_expires_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_heartbeat_at_check" CHECK("__new_runs"."heartbeat_at" is null or "__new_runs"."heartbeat_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_started_at_check" CHECK("__new_runs"."started_at" is null or "__new_runs"."started_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_ended_at_check" CHECK("__new_runs"."ended_at" is null or "__new_runs"."ended_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "runs_time_order_check" CHECK("__new_runs"."started_at" is null or "__new_runs"."ended_at" is null or "__new_runs"."started_at" <= "__new_runs"."ended_at"),
	CONSTRAINT "runs_reviewed_run_not_self_check" CHECK("__new_runs"."reviewed_run_id" is null or "__new_runs"."reviewed_run_id" <> "__new_runs"."id"),
	CONSTRAINT "runs_review_relation_check" CHECK(("__new_runs"."role" = 'reviewer') = ("__new_runs"."reviewed_run_id" is not null)),
	CONSTRAINT "runs_lineage_not_self_check" CHECK(("__new_runs"."retry_of_run_id" is null or "__new_runs"."retry_of_run_id" <> "__new_runs"."id")
		and ("__new_runs"."continuation_of_run_id" is null or "__new_runs"."continuation_of_run_id" <> "__new_runs"."id"))
);--> statement-breakpoint
INSERT INTO `__new_runs`("id", "node_id", "platform", "model", "executor_profile_id", "policy_version", "role", "attempt", "status", "retryability", "retry_reason", "retry_actions_json", "retry_of_run_id", "continuation_of_run_id", "provider_session_id", "reviewed_run_id", "workspace_id", "lease_owner", "lease_expires_at", "heartbeat_at", "started_at", "ended_at", "exit_reason", "error_json", "usage_json", "created_at", "updated_at", "provider_version", "provider_profile", "provider_name", "provider_capabilities_json", "origin_state")
SELECT "id", "node_id", "platform", "model", "executor_profile_id", "policy_version", "role", "attempt", "status", "retryability", "retry_reason", "retry_actions_json", "retry_of_run_id", "continuation_of_run_id", "provider_session_id", "reviewed_run_id", "workspace_id", "lease_owner", "lease_expires_at", "heartbeat_at", "started_at", "ended_at", "exit_reason", "error_json", "usage_json", "created_at", "updated_at", "provider_version", "provider_profile", "provider_name", "provider_capabilities_json", "origin_state" FROM `runs`;--> statement-breakpoint
DROP TABLE `runs`;--> statement-breakpoint
ALTER TABLE `__new_runs` RENAME TO `runs`;--> statement-breakpoint
CREATE UNIQUE INDEX `runs_one_live_per_node` ON `runs` (`node_id`) WHERE "runs"."status" in ('queued','starting','running','paused','waiting_input','waiting_approval','review','completing');--> statement-breakpoint
CREATE INDEX `runs_node_created_idx` ON `runs` (`node_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `runs_status_lease_idx` ON `runs` (`status`,`lease_expires_at`);--> statement-breakpoint

-- The identity columns say which provider, model, role and profile produced the
-- row. A run that changed them would be a different run under the same id: its
-- events, its lease and its review would all describe work that was never done.
-- The trigger is `BEFORE UPDATE OF`, and the `WHEN` refuses a changed value; a
-- write that sets the same value is a no-op and is allowed, because the repositories
-- write whole rows rather than deltas.
CREATE TRIGGER `runs_identity_immutable` BEFORE UPDATE OF `platform`, `model`, `role`, `executor_profile_id` ON `runs`
WHEN old.`platform` is not new.`platform`
  or old.`model` is not new.`model`
  or old.`role` is not new.`role`
  or old.`executor_profile_id` is not new.`executor_profile_id`
BEGIN
  SELECT RAISE(ABORT, 'runs identity columns are immutable (platform, model, role, executor_profile_id)');
END;--> statement-breakpoint

-- `node_questions`: the JSON columns are read back by the panel and re-parsed, so a
-- row that is not JSON is a row the panel cannot render.
CREATE TABLE `__new_node_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`node_id` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`answer` text,
	`error_json` text,
	`platform` text,
	`model` text,
	`usage_json` text,
	`created_at` text NOT NULL,
	`answered_at` text,
	`escalated_run_id` integer,
	`attachments_json` text,
	CONSTRAINT "node_questions_status_check" CHECK(`status` in ('queued', 'running', 'answered', 'failed', 'cancelled')),
	CONSTRAINT "node_questions_body_check" CHECK(length(trim(`body`)) > 0),
	CONSTRAINT "node_questions_platform_check" CHECK(`platform` is null or `platform` in ('hermes', 'claude')),
	CONSTRAINT "node_questions_created_at_check" CHECK(`created_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "node_questions_answered_at_check" CHECK(`answered_at` is null or `answered_at` glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "node_questions_error_json_check" CHECK(`error_json` is null or json_valid(`error_json`)),
	CONSTRAINT "node_questions_usage_json_check" CHECK(`usage_json` is null or json_valid(`usage_json`)),
	CONSTRAINT "node_questions_attachments_json_check" CHECK(`attachments_json` is null or json_valid(`attachments_json`)),
	CONSTRAINT "node_questions_answer_state_check" CHECK((`status` = 'answered') = (`answer` is not null))
);--> statement-breakpoint
INSERT INTO `__new_node_questions`("id", "node_id", "body", "status", "answer", "error_json", "platform", "model", "usage_json", "created_at", "answered_at", "escalated_run_id", "attachments_json")
SELECT "id", "node_id", "body", "status", "answer", "error_json", "platform", "model", "usage_json", "created_at", "answered_at", "escalated_run_id", "attachments_json" FROM `node_questions`;--> statement-breakpoint
DROP TABLE `node_questions`;--> statement-breakpoint
ALTER TABLE `__new_node_questions` RENAME TO `node_questions`;--> statement-breakpoint
CREATE INDEX `node_questions_node_idx` ON `node_questions` (`node_id`, `created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `node_questions_one_open_idx` ON `node_questions` (`node_id`) WHERE `status` in ('queued', 'running');--> statement-breakpoint

-- `events` and the append-only trigger disagreed with each other.
--
-- The log refuses every delete so a statement about what happened cannot be taken
-- back; `run_id` was declared `ON DELETE cascade`, so deleting a run tried to
-- delete the very rows that refuse to go, and the delete of the *card* failed with
-- "events are append-only". The row is the record, not the run's property: the run
-- goes and the event stays, with no run id to point at.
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
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "events_actor_type_check" CHECK("__new_events"."actor_type" in ('human', 'orchestrator', 'worker', 'engine')),
	CONSTRAINT "events_created_at_check" CHECK("__new_events"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "events_payload_json_check" CHECK(json_valid("__new_events"."payload_json"))
);--> statement-breakpoint
INSERT INTO `__new_events`("id", "board_id", "node_id", "run_id", "type", "actor_type", "actor_id", "payload_json", "created_at")
SELECT "id", "board_id", "node_id", "run_id", "type", "actor_type", "actor_id", "payload_json", "created_at" FROM `events`;--> statement-breakpoint
DROP TABLE `events`;--> statement-breakpoint
ALTER TABLE `__new_events` RENAME TO `events`;--> statement-breakpoint
CREATE INDEX `events_board_id_idx` ON `events` (`board_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_run_id_idx` ON `events` (`run_id`,`id`);--> statement-breakpoint
CREATE INDEX `events_node_id_idx` ON `events` (`node_id`,`id`);--> statement-breakpoint
-- The content of a logged event cannot be rewritten: it is the statement of what
-- happened. The run link is the one field that is allowed to change, and only by
-- clearing — which is what `ON DELETE set null` does when the run row goes. The
-- guard below refuses to relabel a link while its run still exists, so the only
-- way an event loses its run is the run being deleted.
CREATE TRIGGER `events_no_update` BEFORE UPDATE OF `id`, `board_id`, `node_id`, `type`, `actor_type`, `actor_id`, `payload_json`, `created_at` ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;--> statement-breakpoint
CREATE TRIGGER `events_run_link_guard` BEFORE UPDATE OF `run_id` ON `events`
WHEN new.`run_id` is not null
  or (old.`run_id` is not null
      and exists (select 1 from `runs` where `runs`.`id` = old.`run_id`))
BEGIN
  SELECT RAISE(ABORT, 'events run link may only clear when its run is deleted');
END;--> statement-breakpoint
CREATE TRIGGER `events_no_delete` BEFORE DELETE ON `events`
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;--> statement-breakpoint

PRAGMA foreign_keys=ON;
