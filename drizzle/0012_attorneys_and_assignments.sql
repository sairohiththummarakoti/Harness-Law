CREATE TABLE `attorneys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`status` text NOT NULL,
	`invited_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`activated_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attorneys_email_unique` ON `attorneys` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `attorneys_user_id_unique` ON `attorneys` (`user_id`);
--> statement-breakpoint
CREATE TABLE `attorney_invites` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`attorney_id` text NOT NULL,
	`email` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attorney_invites_attorney` ON `attorney_invites` (`attorney_id`);
--> statement-breakpoint
CREATE TABLE `case_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`assigned_by` text NOT NULL,
	`status` text NOT NULL,
	`admin_note` text,
	`assigned_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `case_assignments_attorney_status` ON `case_assignments` (`attorney_id`,`status`);
--> statement-breakpoint
CREATE INDEX `case_assignments_case_status` ON `case_assignments` (`case_id`,`status`);
--> statement-breakpoint
CREATE TABLE `attorney_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`status` text NOT NULL,
	`note` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attorney_reviews_case` ON `attorney_reviews` (`case_id`,`created_at`);
