CREATE TABLE IF NOT EXISTS `item_assistance` (
	`item` text PRIMARY KEY NOT NULL,
	`tag_hash` text,
	`tag_box` text,
	`report` text,
	`received` integer,
	`share_hash` text,
	`share_box` text,
	`expires` integer,
	FOREIGN KEY (`item`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `item_assistance_tag_hash_unique` ON `item_assistance` (`tag_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `item_assistance_share_hash_unique` ON `item_assistance` (`share_hash`);