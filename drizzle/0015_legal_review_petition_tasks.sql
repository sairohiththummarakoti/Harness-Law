CREATE TABLE `criterion_assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`criterion` text NOT NULL,
	`review_status` text NOT NULL,
	`assessment_notes` text NOT NULL,
	`strengths` text NOT NULL,
	`weaknesses` text NOT NULL,
	`missing_evidence` text NOT NULL,
	`legal_authorities` text NOT NULL,
	`checklist_json` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `criterion_assessments_case_criterion` ON `criterion_assessments` (`case_id`,`criterion`);
--> statement-breakpoint
CREATE TABLE `final_merits_assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`determination_status` text NOT NULL,
	`sustained_acclaim` text NOT NULL,
	`overall_impact` text NOT NULL,
	`totality_assessment` text NOT NULL,
	`top_of_field_conclusion` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `final_merits_case` ON `final_merits_assessments` (`case_id`);
--> statement-breakpoint
CREATE TABLE `petition_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`attorney_id` text NOT NULL,
	`doc_kind` text NOT NULL,
	`title` text NOT NULL,
	`version` integer NOT NULL,
	`approval_status` text NOT NULL,
	`sections_json` text NOT NULL,
	`metadata_json` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `petition_drafts_case_kind_version` ON `petition_drafts` (`case_id`,`doc_kind`,`version`);
--> statement-breakpoint
ALTER TABLE `attorney_tasks` ADD COLUMN `assigned_to` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `attorney_tasks` ADD COLUMN `related_object_id` text;
--> statement-breakpoint
ALTER TABLE `attorney_tasks` ADD COLUMN `comments_json` text NOT NULL DEFAULT '[]';
