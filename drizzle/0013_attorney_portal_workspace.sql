CREATE TABLE `attorney_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`attorney_id` text NOT NULL,
	`case_id` text,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`due_at` text,
	`priority` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attorney_tasks_attorney_status` ON `attorney_tasks` (`attorney_id`,`status`);
--> statement-breakpoint
CREATE TABLE `client_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`sender_role` text NOT NULL,
	`sender_id` text NOT NULL,
	`sender_name` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `client_messages_case_created` ON `client_messages` (`case_id`,`created_at`);
