import { connectDb, type Db, type TransactionTable } from 'db';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { type Logger, logger } from 'logger';
import { connectMq, createCommandsConsumer, createDlqCommandConsumer, createEventPublisher } from 'mq';
import { type TransactionEvent, TransactionEventSchema, WalletCommandSchema } from 'schemas';
import { Env } from './env.js';
import { walletDepositHandler } from './handlers/wallet-deposit.js';
import { walletTransferHandler } from './handlers/wallet-transfer.js';
import { walletWithdrawHandler } from './handlers/wallet-withdraw.js';

const commandQueue = 'wallet.accounting.commands';

const db = connectDb(Env.DATABASE_URL);

await migrate(db, {
  migrationsFolder: './dist/drizzle',
});

logger.info('Migrations applied');

const mq = connectMq(logger, Env.AMQP_URL);

const eventPublisher = createEventPublisher(mq);

logger.info('Event publisher created');

createCommandsConsumer(logger, mq, {
  queue: commandQueue,
  routingKeys: ['wallet.deposit.requested', 'wallet.withdraw.requested', 'wallet.transfer.requested'],
  async handler({ body, routingKey }) {
    const walletCommandResult = WalletCommandSchema.parse(body);

    switch (walletCommandResult.routingKey) {
      case 'wallet.deposit.requested':
        await walletDepositHandler({
          payload: walletCommandResult,
          db,
          logger,
          eventPublisher,
        });
        break;
      case 'wallet.withdraw.requested':
        await walletWithdrawHandler({
          payload: walletCommandResult,
          db,
          logger,
          eventPublisher,
        });
        break;
      case 'wallet.transfer.requested':
        await walletTransferHandler({
          payload: walletCommandResult,
          db,
          logger,
          eventPublisher,
        });
        break;
      default:
        logger.warn({ routingKey, body }, 'Unknown command type');
    }
  },
});

logger.info('Command consumer started');

createDlqCommandConsumer(mq, {
  queue: `${commandQueue}.dlq`,
  async handler({ body, routingKey }) {
    logger.error({ routingKey, body }, '[DLQ] Dead-lettered message received');
    // alerts
    // logging
  },
});

logger.info('DLQ consumer started');

export type CommandHandlerOptions = {
  db: Db;
  logger: Logger;
  eventPublisher: typeof eventPublisher;
};

export async function publishTransactionCompletedEvent(options: {
  type: TransactionTable['type'];
  transactionId: string;
  eventPublisher: CommandHandlerOptions['eventPublisher'];
}) {
  const { type, transactionId, eventPublisher } = options;

  const typeLabel = type.toUpperCase();
  logger.info({ transactionId }, `[${typeLabel}] Transaction completed successfully`);

  const event = {
    transactionId,
    completedAt: new Date().toISOString(),
  } satisfies TransactionEvent;

  const result = TransactionEventSchema.parse(event);

  await eventPublisher.publishEvent('wallet.transaction.completed', result);

  return;
}
