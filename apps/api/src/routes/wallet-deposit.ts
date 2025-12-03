import { walletTable } from 'db';
import { eq } from 'drizzle-orm';
import {
  PaymentOperationRequestSchema,
  PaymentOperationResponseSchema,
  type WalletDepositCommand,
  WalletDepositCommandSchema,
  WalletSchema,
} from 'schemas';
import { uuidv7 } from 'uuidv7';
import z from 'zod';
import { handleIdempotentRequest } from '../helper.js';
import type { Globals } from '../index.js';

export default ({ server, commandPublisher, db }: Globals) =>
  server.post(
    '/wallet/:id/deposit',
    {
      schema: {
        params: z.object({
          id: WalletSchema.shape.id,
        }),
        body: PaymentOperationRequestSchema,
      },
    },

    async (req, res) => {
      const { id: walletId } = req.params;
      const { amount, idempotencyKey } = req.body;
      const generatedTransactionId = uuidv7();

      const { transactionId, isDuplicate } = await handleIdempotentRequest(db, {
        idempotencyKey,
        transactionId: generatedTransactionId,
      });

      if (isDuplicate) {
        req.log.info({ walletId, transactionId }, 'Idempotent deposit request');
        const response = PaymentOperationResponseSchema.parse({ transactionId });

        return res.status(200).send(response);
      }

      const [existingWallet] = await db
        .select({ status: walletTable.status })
        .from(walletTable)
        .where(eq(walletTable.id, walletId))
        .limit(1);

      if (existingWallet && existingWallet.status !== 'active') {
        req.log.warn({ walletId }, 'Wallet is not active');
        return res.status(404).send({ message: 'Wallet is not active' });
      }

      const payload = {
        routingKey: 'wallet.deposit.requested',
        transactionId,
        walletId,
        amount,
        requestedAt: new Date().toISOString(),
      } satisfies WalletDepositCommand;

      const result = WalletDepositCommandSchema.parse(payload);

      await commandPublisher.sendCommand(result.routingKey, result);

      req.log.info({ walletId, transactionId, amount }, 'Deposit command published to wallet.commands');

      const response = PaymentOperationResponseSchema.parse({ transactionId });

      return res.status(200).send(response);
    },
  );
