import { walletTable } from 'db';
import { eq } from 'drizzle-orm';
import {
  PaymentOperationRequestSchema,
  PaymentOperationResponseSchema,
  WalletSchema,
  type WalletWithdrawCommand,
  WalletWithdrawCommandSchema,
} from 'schemas';
import { uuidv7 } from 'uuidv7';
import z from 'zod';
import { handleIdempotentRequest } from '../helper.js';
import type { Globals } from '../index.js';

export default ({ server, db, commandPublisher }: Globals) =>
  server.post(
    '/wallet/:id/withdraw',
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
        .select({ status: walletTable.status, balance: walletTable.balance })
        .from(walletTable)
        .where(eq(walletTable.id, walletId))
        .limit(1);

      if (!existingWallet) {
        req.log.warn({ walletId }, 'Wallet not found for withdrawal');
        return res.status(404).send({ message: 'Wallet not found' });
      }

      if (existingWallet.status !== 'active') {
        req.log.warn({ walletId, status: existingWallet.status }, 'Cannot withdraw from non-active wallet');
        return res.status(400).send({ message: 'Cannot withdraw from non-active wallet' });
      }

      if (Number(existingWallet.balance) < amount) {
        req.log.warn({ walletId, balance: existingWallet.balance, amount }, 'Insufficient funds for withdrawal');
        return res.status(400).send({ message: 'Insufficient funds' });
      }

      const payload = {
        routingKey: 'wallet.withdraw.requested',
        transactionId,
        walletId,
        amount,
        requestedAt: new Date().toISOString(),
      } satisfies WalletWithdrawCommand;

      const result = WalletWithdrawCommandSchema.parse(payload);

      await commandPublisher.sendCommand(result.routingKey, result);

      req.log.info({ walletId, transactionId, amount }, 'Withdraw command published to wallet.commands');

      const response = PaymentOperationResponseSchema.parse({ transactionId });

      return res.status(200).send(response);
    },
  );
