import { sql } from 'drizzle-orm';
import { check, date, index, integer, numeric, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const walletStatusEnum = pgEnum('wallet_status', ['active', 'frozen', 'closed']);

export const ledgerEntryTypeEnum = pgEnum('ledger_entry_type', [
  'wallet_created',
  'funds_deposited',
  'funds_withdrawn',
  'transfer_initiated',
  'transfer_completed',
  'transfer_rejected',
]);

export const transactionStatusEnum = pgEnum('transaction_status', [
  'initiated',
  'completed',
  'pending_kyc',
  'pending_aml',
  'pending_settle',
  'rejected',
]);

export const transactionRejectedReasonEnum = pgEnum('transaction_rejected_reason', [
  'kyc_failed',
  'aml_failed',
  'wallet_not_active',
  'insufficient_funds',
]);

export const transactionTypeEnum = pgEnum('transaction_type', ['deposit', 'withdrawal', 'transfer']);

const moneyColumn = (name: string) => numeric(name, { precision: 12, scale: 2 });

const generatedDateColumns = {
  createdAt: timestamp('created_at', { mode: 'string', precision: 3 }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { mode: 'string', precision: 3 })
    .$onUpdate(() => new Date().toISOString())
    .notNull()
    .defaultNow(),
};

export const walletTable = pgTable(
  'wallets',
  {
    id: text().primaryKey(),
    balance: moneyColumn('balance').notNull(),
    status: walletStatusEnum().notNull(),
    ...generatedDateColumns,
  },
  (table) => [check('balance_non_negative', sql`${table.balance} >= 0`)],
);

export type WalletTable = typeof walletTable.$inferSelect;

export const transactionTable = pgTable(
  'transactions',
  {
    id: uuid().primaryKey(),
    fromWalletId: text().references(() => walletTable.id),
    toWalletId: text().references(() => walletTable.id),
    amount: moneyColumn('amount').notNull(),
    status: transactionStatusEnum().notNull(),
    type: transactionTypeEnum().notNull(),
    rejectedReason: transactionRejectedReasonEnum(),
    ...generatedDateColumns,
  },
  (table) => [
    check('amount_positive', sql`${table.amount} > 0`),
    index('idx_transactions_from_wallet').on(table.fromWalletId),
    index('idx_transactions_to_wallet').on(table.toWalletId),
  ],
);

export type TransactionTable = typeof transactionTable.$inferSelect;

export const ledgerEntriesTable = pgTable(
  'ledger_entries',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    walletId: text()
      .notNull()
      .references(() => walletTable.id),
    transactionId: uuid()
      .notNull()
      .references(() => transactionTable.id),
    amount: moneyColumn('amount'),
    balanceAfter: moneyColumn('balanceAfter').notNull(),
    type: ledgerEntryTypeEnum().notNull(),
    createdAt: generatedDateColumns['createdAt'],
  },
  (table) => [
    check('amount_positive', sql`${table.amount} IS NULL OR ${table.amount} > 0`),
    check('balance_after_non_negative', sql`${table.balanceAfter} >= 0`),
    index('idx_ledger_entries_wallet').on(table.walletId),
    index('idx_ledger_entries_transaction').on(table.transactionId),
  ],
);

export type LedgerEntryTable = typeof ledgerEntriesTable.$inferSelect;

export const idempotencyKeysTable = pgTable('idempotency_keys', {
  key: uuid().primaryKey(),
  transactionId: uuid().notNull().unique(),
  createdAt: generatedDateColumns['createdAt'],
});

export type IdempotencyKeyTable = typeof idempotencyKeysTable.$inferSelect;

export const transactionDailyStats = pgTable('transaction_daily_stats', {
  date: date({ mode: 'string' }).primaryKey(),
  totalVolume: moneyColumn('totalVolume').notNull().default('0'),
  depositCount: integer().notNull().default(0),
  withdrawalCount: integer().notNull().default(0),
  transferCount: integer().notNull().default(0),
  updatedAt: generatedDateColumns['updatedAt'],
});

export type TransactionDailyStatsTable = typeof transactionDailyStats.$inferSelect;

export const acknowledgementTable = pgTable('acknowledgements', {
  transactionId: uuid().primaryKey(),
});

export type AcknowledgementTable = typeof acknowledgementTable.$inferSelect;
