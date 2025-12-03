import { walletTable } from 'db';
import { eq } from 'drizzle-orm';
import {
  PaymentOperationRequestSchema,
  PaymentOperationResponseSchema,
  WalletSchema,
  type WalletTransferCommand,
  WalletTransferCommandSchema,
} from 'schemas';
import { uuidv7 } from 'uuidv7';
import z from 'zod';
import { handleIdempotentRequest } from '../helper.js';
import type { Globals } from '../index.js';

export default ({ server, db, commandPublisher }: Globals) =>
  server.post(
    '/wallet/:id/transfer',
    {
      schema: {
        params: z.object({
          id: WalletSchema.shape.id,
        }),
        body: z.object({
          toWalletId: WalletSchema.shape.id,
          ...PaymentOperationRequestSchema.shape,
        }),
      },
    },
    async (req, res) => {
      const { id: fromWalletId } = req.params;
      const { toWalletId, amount, idempotencyKey } = req.body;

      if (fromWalletId === toWalletId) {
        req.log.warn({ fromWalletId, toWalletId }, 'Cannot transfer to the same wallet');
        return res.status(400).send({ message: 'Cannot transfer to the same wallet' });
      }

      const generatedTransactionId = uuidv7();

      const { transactionId, isDuplicate } = await handleIdempotentRequest(db, {
        idempotencyKey,
        transactionId: generatedTransactionId,
      });

      if (isDuplicate) {
        req.log.info({ fromWalletId, transactionId }, 'Idempotent transfer request');
        const response = PaymentOperationResponseSchema.parse({ transactionId });

        return res.status(200).send(response);
      }

      const [[selectOwnerWallet], [selectTargetWallet]] = await Promise.all([
        db
          .select({ status: walletTable.status, balance: walletTable.balance })
          .from(walletTable)
          .where(eq(walletTable.id, fromWalletId))
          .limit(1),
        db.select({ status: walletTable.status }).from(walletTable).where(eq(walletTable.id, toWalletId)).limit(1),
      ]);

      if (!selectOwnerWallet) {
        req.log.warn({ fromWalletId }, 'From wallet not found for transfer');
        return res.status(404).send({ message: 'From wallet not found' });
      }

      if (selectOwnerWallet.status !== 'active') {
        req.log.warn({ fromWalletId, status: selectOwnerWallet.status }, 'Cannot transfer from non-active wallet');
        return res.status(400).send({ message: 'Cannot transfer from non-active wallet' });
      }

      if (Number(selectOwnerWallet.balance) < amount) {
        req.log.warn({ fromWalletId, balance: selectOwnerWallet.balance, amount }, 'Insufficient funds for transfer');
        return res.status(400).send({ message: 'Insufficient funds' });
      }

      if (!selectTargetWallet) {
        req.log.warn({ toWalletId }, 'To wallet not found for transfer');
        return res.status(404).send({ message: 'To wallet not found' });
      }

      if (selectTargetWallet.status !== 'active') {
        req.log.warn({ toWalletId, status: selectTargetWallet.status }, 'Cannot transfer to non-active wallet');
        return res.status(400).send({ message: 'Cannot transfer to non-active wallet' });
      }

      const payload = {
        routingKey: 'wallet.transfer.requested',
        transactionId,
        fromWalletId,
        toWalletId,
        amount,
        requestedAt: new Date().toISOString(),
      } satisfies WalletTransferCommand;

      const result = WalletTransferCommandSchema.parse(payload);

      await commandPublisher.sendCommand(result.routingKey, result);

      req.log.info(
        { fromWalletId, toWalletId, transactionId, amount },
        'Transfer command published to wallet.commands',
      );

      const response = PaymentOperationResponseSchema.parse({ transactionId });

      return res.status(200).send(response);
    },
  );
