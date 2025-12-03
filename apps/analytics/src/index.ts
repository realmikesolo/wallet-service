import { connectDb, type Db, type TransactionTable, transactionTable } from 'db';
import { eq } from 'drizzle-orm';
import { type Logger, logger } from 'logger';
import { connectMq, createDlqEventConsumer, createEventConsumer } from 'mq';
import { TransactionEventSchema } from '../../../libs/schemas/src/index.js';
import { Env } from './env.js';
import { transactionCompletedHandler } from './handlers/transaction-completed.js';

const eventQueue = 'wallet.accounting.events';

const db = connectDb(Env.DATABASE_URL);
const mq = connectMq(logger, Env.AMQP_URL);

createEventConsumer(logger, mq, {
  queue: eventQueue,
  routingKeys: ['wallet.transaction.completed'],
  async handler({ body, routingKey }) {
    const transactionEventResult = TransactionEventSchema.parse(body);
    logger.info({ routingKey, body }, '[ANALYTICS] Event received');

    const { transactionId, completedAt } = transactionEventResult;
    const completedDate = new Date(completedAt).toISOString().split('T')[0];

    if (!completedDate) {
      throw new Error('Invalid completed date');
    }

    const [transaction] = await db
      .select({
        id: transactionTable.id,
        amount: transactionTable.amount,
        type: transactionTable.type,
        status: transactionTable.status,
      })
      .from(transactionTable)
      .where(eq(transactionTable.id, transactionId))
      .limit(1);

    if (!transaction) {
      logger.error({ transactionId }, '[ANALYTICS] Transaction not found for deposit completed event');

      throw new Error('Transaction not found');
    }

    switch (routingKey) {
      case 'wallet.transaction.completed': {
        await transactionCompletedHandler({
          logger,
          db,
          payload: {
            transactionData: transaction,
            completedDate,
          },
        });
        break;
      }
      default: {
        logger.error({ routingKey }, '[ANALYTICS] Unsupported routing key');

        throw new Error('Unsupported routing key');
      }
    }
  },
});

createDlqEventConsumer(mq, {
  queue: `${eventQueue}.dlq`,
  async handler({ body, routingKey }) {
    logger.error({ routingKey, body }, '[DLQ] Dead-lettered message received');
    // alerts
    // logging
  },
});

export type EventHandlerOptions = {
  db: Db;
  logger: Logger;
  payload: {
    transactionData: Pick<TransactionTable, 'id' | 'amount' | 'type' | 'status'>;
    completedDate: string;
  };
};
