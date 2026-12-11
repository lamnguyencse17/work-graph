ALTER TABLE `nodes` ADD `kind` text DEFAULT 'work' NOT NULL CONSTRAINT `nodes_kind_check` CHECK(`kind` in ('stage', 'work'));--> statement-breakpoint
ALTER TABLE `nodes` ADD `stage_node_id` text REFERENCES `nodes`(`id`);--> statement-breakpoint
ALTER TABLE `nodes` ADD `order` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `nodes` ADD `stage_json` text;--> statement-breakpoint
CREATE INDEX `nodes_board_kind_order_idx` ON `nodes` (`board_id`,`kind`,`order`);--> statement-breakpoint
CREATE INDEX `nodes_stage_node_idx` ON `nodes` (`stage_node_id`);
