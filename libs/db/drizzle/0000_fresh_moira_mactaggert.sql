CREATE TYPE "public"."ledger_entry_type" AS ENUM('wallet_created', 'funds_deposited', 'funds_withdrawn', 'transfer_initiated', 'transfer_completed', 'transfer_rejected');--> statement-breakpoint
CREATE TYPE "public"."transaction_rejected_reason" AS ENUM('kyc_failed', 'aml_failed', 'wallet_not_active', 'insufficient_funds');--> statement-breakpoint
CREATE TYPE "public"."transaction_status" AS ENUM('initiated', 'completed', 'pending_kyc', 'pending_aml', 'pending_settle', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."transaction_type" AS ENUM('deposit', 'withdrawal', 'transfer');--> statement-breakpoint
CREATE TYPE "public"."wallet_status" AS ENUM('active', 'frozen', 'closed');--> statement-breakpoint
CREATE TABLE "acknowledgements" (
	"transactionId" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"key" uuid PRIMARY KEY NOT NULL,
	"transactionId" uuid NOT NULL,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_transactionId_unique" UNIQUE("transactionId")
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"walletId" text NOT NULL,
	"transactionId" uuid NOT NULL,
	"amount" numeric(12, 2),
	"balanceAfter" numeric(12, 2) NOT NULL,
	"type" "ledger_entry_type" NOT NULL,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "amount_positive" CHECK ("ledger_entries"."amount" IS NULL OR "ledger_entries"."amount" > 0),
	CONSTRAINT "balance_after_non_negative" CHECK ("ledger_entries"."balanceAfter" >= 0)
);
--> statement-breakpoint
CREATE TABLE "transaction_daily_stats" (
	"date" date PRIMARY KEY NOT NULL,
	"totalVolume" numeric(12, 2) DEFAULT '0' NOT NULL,
	"depositCount" integer DEFAULT 0 NOT NULL,
	"withdrawalCount" integer DEFAULT 0 NOT NULL,
	"transferCount" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fromWalletId" text,
	"toWalletId" text,
	"amount" numeric(12, 2) NOT NULL,
	"status" "transaction_status" NOT NULL,
	"type" "transaction_type" NOT NULL,
	"rejectedReason" "transaction_rejected_reason",
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "amount_positive" CHECK ("transactions"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" text PRIMARY KEY NOT NULL,
	"balance" numeric(12, 2) NOT NULL,
	"status" "wallet_status" NOT NULL,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	CONSTRAINT "balance_non_negative" CHECK ("wallets"."balance" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_walletId_wallets_id_fk" FOREIGN KEY ("walletId") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_transactionId_transactions_id_fk" FOREIGN KEY ("transactionId") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_fromWalletId_wallets_id_fk" FOREIGN KEY ("fromWalletId") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_toWalletId_wallets_id_fk" FOREIGN KEY ("toWalletId") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ledger_entries_wallet" ON "ledger_entries" USING btree ("walletId");--> statement-breakpoint
CREATE INDEX "idx_ledger_entries_transaction" ON "ledger_entries" USING btree ("transactionId");--> statement-breakpoint
CREATE INDEX "idx_transactions_from_wallet" ON "transactions" USING btree ("fromWalletId");--> statement-breakpoint
CREATE INDEX "idx_transactions_to_wallet" ON "transactions" USING btree ("toWalletId");