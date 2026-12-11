CREATE TABLE `run_commands` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` integer NOT NULL,
	`kind` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`payload_json` text NOT NULL,
	`state` text DEFAULT 'accepted' NOT NULL,
	`error_code` text,
	`claimed_at` text,
	`claimed_by` text,
	`applied_at` text,
	`rejected_at` text,
	`expired_at` text,
	`abandoned_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "run_commands_kind_check" CHECK("run_commands"."kind" in ('interrupt','steer','answer')),
	CONSTRAINT "run_commands_state_check" CHECK("run_commands"."state" in ('accepted','claimed','applied','rejected','expired','abandoned')),
	CONSTRAINT "run_commands_idempotency_key_check" CHECK(length("run_commands"."idempotency_key") between 1 and 128
        and "run_commands"."idempotency_key" not glob '*[^A-Za-z0-9._:-]*'),
	CONSTRAINT "run_commands_payload_json_check" CHECK(json_valid("run_commands"."payload_json")),
	CONSTRAINT "run_commands_state_times_check" CHECK((
        ("run_commands"."state" = 'accepted'
          and "run_commands"."claimed_at" is null
          and "run_commands"."claimed_by" is null
          and "run_commands"."applied_at" is null
          and "run_commands"."rejected_at" is null
          and "run_commands"."expired_at" is null
          and "run_commands"."abandoned_at" is null
          and "run_commands"."error_code" is null)
        or ("run_commands"."state" = 'claimed'
          and "run_commands"."claimed_at" is not null
          and "run_commands"."claimed_by" is not null
          and "run_commands"."applied_at" is null
          and "run_commands"."rejected_at" is null
          and "run_commands"."expired_at" is null
          and "run_commands"."abandoned_at" is null
          and "run_commands"."error_code" is null)
        or ("run_commands"."state" = 'applied'
          and "run_commands"."claimed_at" is not null
          and "run_commands"."claimed_by" is not null
          and "run_commands"."applied_at" is not null
          and "run_commands"."rejected_at" is null
          and "run_commands"."expired_at" is null
          and "run_commands"."abandoned_at" is null
          and "run_commands"."error_code" is null)
        or ("run_commands"."state" = 'rejected'
          and "run_commands"."claimed_at" is not null
          and "run_commands"."claimed_by" is not null
          and "run_commands"."applied_at" is null
          and "run_commands"."rejected_at" is not null
          and "run_commands"."expired_at" is null
          and "run_commands"."abandoned_at" is null
          and "run_commands"."error_code" is not null)
        or ("run_commands"."state" = 'expired'
          and "run_commands"."claimed_at" is not null
          and "run_commands"."claimed_by" is not null
          and "run_commands"."applied_at" is null
          and "run_commands"."rejected_at" is null
          and "run_commands"."expired_at" is not null
          and "run_commands"."abandoned_at" is null
          and "run_commands"."error_code" = 'COMMAND_LEASE_EXPIRED')
        or ("run_commands"."state" = 'abandoned'
          and "run_commands"."claimed_at" is null
          and "run_commands"."claimed_by" is null
          and "run_commands"."applied_at" is null
          and "run_commands"."rejected_at" is null
          and "run_commands"."expired_at" is null
          and "run_commands"."abandoned_at" is not null
          and "run_commands"."error_code" = 'RUN_TERMINAL')
      )),
	CONSTRAINT "run_commands_claimed_by_check" CHECK("run_commands"."claimed_by" is null or (
        length(trim("run_commands"."claimed_by")) between 1 and 256
        and "run_commands"."claimed_by" not glob '*[^A-Za-z0-9._:-]*'
      )),
	CONSTRAINT "run_commands_error_code_check" CHECK("run_commands"."error_code" is null or (
        length("run_commands"."error_code") between 1 and 64
        and "run_commands"."error_code" glob '[A-Z]*'
        and "run_commands"."error_code" not glob '*[^A-Z0-9_]*'
      )),
	CONSTRAINT "run_commands_created_at_check" CHECK("run_commands"."created_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_updated_at_check" CHECK("run_commands"."updated_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_claimed_at_check" CHECK("run_commands"."claimed_at" is null or "run_commands"."claimed_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_applied_at_check" CHECK("run_commands"."applied_at" is null or "run_commands"."applied_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_rejected_at_check" CHECK("run_commands"."rejected_at" is null or "run_commands"."rejected_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_expired_at_check" CHECK("run_commands"."expired_at" is null or "run_commands"."expired_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
	CONSTRAINT "run_commands_abandoned_at_check" CHECK("run_commands"."abandoned_at" is null or "run_commands"."abandoned_at" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `run_commands_idempotency_unique` ON `run_commands` (`run_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `run_commands_run_state_idx` ON `run_commands` (`run_id`,`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `run_commands_claim_recovery_idx` ON `run_commands` (`state`,`claimed_at`);