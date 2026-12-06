CREATE TABLE `evidence_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`object_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`review_status` text NOT NULL,
	`role_tier` text NOT NULL,
	`associated_criteria_json` text NOT NULL,
	`ai_suggestion_status` text NOT NULL,
	`extracted_verified` integer NOT NULL,
	`weaknesses` text NOT NULL,
	`missing_proof` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_reviews_case_object` ON `evidence_reviews` (`case_id`,`object_id`);
--> statement-breakpoint
CREATE TABLE `evidence_annotations` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`object_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`page` integer NOT NULL,
	`color` text NOT NULL,
	`kind` text NOT NULL,
	`quote` text NOT NULL,
	`comment` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `evidence_annotations_case_object` ON `evidence_annotations` (`case_id`,`object_id`,`created_at`);
