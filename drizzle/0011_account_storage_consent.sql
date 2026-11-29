CREATE TABLE `account_storage_consents` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`policy_version` text NOT NULL,
	`accepted_at` text,
	`recorded_at` text NOT NULL,
	`revoked_at` text,
	`source` text NOT NULL
);
