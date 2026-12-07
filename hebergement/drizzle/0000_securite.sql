CREATE TABLE `challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`tenant` text NOT NULL,
	`owner` text NOT NULL,
	`challenge` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`tenant` text NOT NULL,
	`pub` text NOT NULL,
	`counter` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `items` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text,
	`name` text,
	`kind` text NOT NULL,
	`claim` text,
	`writer` text,
	`fix` text,
	`measured` real,
	`lost` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `items_claim_unique` ON `items` (`claim`);--> statement-breakpoint
CREATE UNIQUE INDEX `items_writer_unique` ON `items` (`writer`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant` text NOT NULL,
	`owner` text NOT NULL,
	`expires` integer NOT NULL,
	`guest` integer NOT NULL
);
