import {
  type AcknowledgementTable,
  acknowledgementTable,
  type TransactionDailyStatsTable,
  type TransactionTable,
  transactionDailyStats,
} from 'db';
import { sql } from 'drizzle-orm';
import type { EventHandlerOptions } from '../index.js';

export async function transactionCompletedHandler(options: EventHandlerOptions) {
  const { logger, db, payload } = options;

  const { transactionData, completedDate } = payload;

  if (transactionData.status !== 'completed') {
    logger.error(
      { transactionId: transactionData.id, status: transactionData.status },
      '[ANALYTICS] Transaction is not completed',
    );

    throw new Error('Transaction is not completed');
  }

  const columnName = buildTransactionTypeCountColumn(transactionData.type);

  await db.transaction(async (tx) => {
    const selectAcknowledgementQuery = sql`select ${acknowledgementTable.transactionId} from ${acknowledgementTable} where ${acknowledgementTable.transactionId} = ${transactionData.id} for update`;
    const [selectAcknowledgement] =
      await tx.execute<Pick<AcknowledgementTable, 'transactionId'>>(selectAcknowledgementQuery);

    if (selectAcknowledgement) {
      logger.info({ transactionId: transactionData.id }, `Transaction event already acknowledged`);
    }

    await db.insert(acknowledgementTable).values({
      transactionId: transactionData.id,
    });

    await tx
      .insert(transactionDailyStats)
      .values({
        date: completedDate,
        totalVolume: transactionData.amount,
        [columnName]: 1,
      })
      .onConflictDoUpdate({
        target: transactionDailyStats.date,
        set: {
          totalVolume: sql`${transactionDailyStats.totalVolume} + ${Number(transactionData.amount)}`,
          [columnName]: sql`${transactionDailyStats[columnName]} + 1`,
        },
      });
  });
}

function buildTransactionTypeCountColumn(
  type: TransactionTable['type'],
): keyof Pick<TransactionDailyStatsTable, 'depositCount' | 'transferCount' | 'withdrawalCount'> {
  switch (type) {
    case 'deposit':
      return 'depositCount';
    case 'transfer':
      return 'transferCount';
    case 'withdrawal':
      return 'withdrawalCount';
    default:
      throw new Error(`Unsupported transaction type: ${type}`);
  }
}
