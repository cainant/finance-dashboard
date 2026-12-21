-- Tokens da API para clientes externos (`/api/v1`). Só o SHA-256 é gravado; o
-- token aparece uma única vez, na criação. Revogar = apagar a linha.
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_hint` text NOT NULL,
	`scope` text NOT NULL,
	`expires_at` text,
	`last_used_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `api_tokens_user_id_idx` ON `api_tokens` (`user_id`);
--> statement-breakpoint
-- Regras de exclusão: dinheiro que passa pelas contas mas não é do usuário.
-- Cada regra aponta para uma conta inteira ou para um conjunto de palavras.
CREATE TABLE `exclusion_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`label` text NOT NULL,
	`account_id` text,
	`terms_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CHECK ((`account_id` IS NULL) <> (`terms_json` IS NULL))
);
--> statement-breakpoint
CREATE INDEX `exclusion_rules_user_id_idx` ON `exclusion_rules` (`user_id`);
--> statement-breakpoint
-- Decisão manual por lançamento: NULL = segue as regras, 1 = fora dos resumos,
-- 0 = entra mesmo que uma regra case. O sync nunca escreve esta coluna.
ALTER TABLE `transactions` ADD COLUMN `excluded_override` integer;
