import { ledgerEntriesTable, type TransactionTable, transactionTable, type WalletTable, walletTable } from 'db';
import { eq, sql } from 'drizzle-orm';
import type { WalletDepositCommand } from 'schemas';
import { type CommandHandlerOptions, publishTransactionCompletedEvent } from '../index.js';
import { checkAML, checkKYC } from '../services.js';

export async function walletDepositHandler(options: { payload: WalletDepositCommand } & CommandHandlerOptions) {
  const { payload, db, logger, eventPublisher } = options;
  const { walletId, amount, transactionId } = payload;
  logger.info(payload, '[DEPOSIT] Received deposit command');

  let transactionStatus = await db.transaction(async (tx) => {
    const selectTransactionQuery = sql`select status from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
    const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

    if (selectTransaction) {
      logger.info({ transactionId }, '[DEPOSIT] Transaction already exists, skipping processing');
      return selectTransaction.status;
    }

    const selectWalletQuery = sql`select status from ${walletTable} where ${walletTable.id} = ${walletId} for update`;
    const [selectWallet] = await tx.execute<Pick<WalletTable, 'status'>>(selectWalletQuery);

    let walletStatus: WalletTable['status'];

    if (!selectWallet) {
      const [insertWallet] = await tx
        .insert(walletTable)
        .values({
          id: walletId,
          balance: '0',
          status: 'active',
        })
        .returning({
          status: walletTable.status,
        });

      if (!insertWallet) {
        throw new Error('Failed to create wallet');
      }

      walletStatus = insertWallet.status;
    } else {
      walletStatus = selectWallet.status;
    }

    const isWalletActive = walletStatus === 'active';

    const [insertTransaction] = await tx
      .insert(transactionTable)
      .values({
        id: transactionId,
        type: 'deposit',
        amount: amount.toString(),
        status: isWalletActive ? 'initiated' : 'rejected',
        ...(!isWalletActive && {
          rejectedReason: 'wallet_not_active',
        }),
        toWalletId: walletId,
      })
      .returning({ transactionStatus: transactionTable.status });

    if (!insertTransaction) {
      throw new Error('Failed to create transaction');
    }

    await tx.insert(ledgerEntriesTable).values({
      walletId,
      transactionId,
      amount: amount.toString(),
      balanceAfter: '0',
      type: 'wallet_created',
    });

    return insertTransaction.transactionStatus;
  });

  logger.info({ transactionId, transactionStatus }, '[DEPOSIT] Initial transaction status:');

  if (transactionStatus === 'initiated') {
    transactionStatus = await db.transaction(async (tx) => {
      const selectTransactionQuery = sql`select status from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'initiated') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[DEPOSIT] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      const [updateTransaction] = await tx
        .update(transactionTable)
        .set({ status: 'pending_kyc' })
        .where(eq(transactionTable.id, transactionId))
        .returning({
          transactionStatus: transactionTable.status,
        });

      if (!updateTransaction) {
        throw new Error('Failed to update transaction status to pending_kyc');
      }

      return updateTransaction.transactionStatus;
    });
  }

  if (transactionStatus === 'pending_kyc') {
    const kycResult = await checkKYC(logger, amount);

    transactionStatus = await db.transaction(async (tx) => {
      const selectTransactionQuery = sql`select status from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'pending_kyc') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[DEPOSIT] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!kycResult.kycPassed) {
        const [updateTransaction] = await tx
          .update(transactionTable)
          .set({ status: 'rejected', rejectedReason: 'kyc_failed' })
          .where(eq(transactionTable.id, transactionId))
          .returning({ transactionStatus: transactionTable.status });

        if (!updateTransaction) {
          throw new Error('Failed to update transaction status to rejected');
        }

        return updateTransaction.transactionStatus;
      } else {
        const [updateTransaction] = await tx
          .update(transactionTable)
          .set({ status: 'pending_aml' })
          .where(eq(transactionTable.id, transactionId))
          .returning({
            transactionStatus: transactionTable.status,
          });

        if (!updateTransaction) {
          throw new Error('Failed to update transaction status to pending_aml');
        }

        return updateTransaction.transactionStatus;
      }
    });
  }

  if (transactionStatus === 'pending_aml') {
    const amlResult = await checkAML(logger, amount);

    transactionStatus = await db.transaction(async (tx) => {
      const selectTransactionQuery = sql`select status from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'pending_aml') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[DEPOSIT] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!amlResult.amlPassed) {
        const [updateTransaction] = await tx
          .update(transactionTable)
          .set({ status: 'rejected', rejectedReason: 'aml_failed' })
          .where(eq(transactionTable.id, transactionId))
          .returning({ transactionStatus: transactionTable.status });

        if (!updateTransaction) {
          throw new Error('Failed to update transaction status to rejected');
        }

        return updateTransaction.transactionStatus;
      } else {
        const [updateTransaction] = await tx
          .update(transactionTable)
          .set({ status: 'pending_settle' })
          .where(eq(transactionTable.id, transactionId))
          .returning({
            transactionStatus: transactionTable.status,
          });

        if (!updateTransaction) {
          throw new Error('Failed to update transaction status to pending_settle');
        }

        return updateTransaction.transactionStatus;
      }
    });
  }

  if (transactionStatus === 'pending_settle') {
    transactionStatus = await db.transaction(async (tx) => {
      const selectTransactionQuery = sql`select ${transactionTable.toWalletId}, ${transactionTable.amount}, ${transactionTable.status} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] =
        await tx.execute<Pick<TransactionTable, 'toWalletId' | 'amount' | 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during final processing');
      }

      if (selectTransaction.status !== 'pending_settle') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[DEPOSIT] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      const { toWalletId, amount } = selectTransaction;
      if (!toWalletId) {
        throw new Error('toWalletId is null during final processing');
      }

      const selectWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${toWalletId} for update`;
      const [selectWallet] = await tx.execute<Pick<WalletTable, 'balance'>>(selectWalletQuery);

      if (!selectWallet) {
        throw new Error('Wallet not found during final processing');
      }

      const [updateWallet] = await tx
        .update(walletTable)
        .set({
          balance: sql`${walletTable.balance} + ${Number(amount)}`,
        })
        .where(eq(walletTable.id, toWalletId))
        .returning({
          balance: walletTable.balance,
        });

      if (!updateWallet) {
        throw new Error('Failed to update wallet balance during final processing');
      }

      await tx.insert(ledgerEntriesTable).values({
        walletId: toWalletId,
        balanceAfter: updateWallet.balance,
        transactionId,
        amount: amount.toString(),
        type: 'funds_deposited',
      });

      const [updateTransaction] = await tx
        .update(transactionTable)
        .set({ status: 'completed' })
        .where(eq(transactionTable.id, transactionId))
        .returning({
          transactionStatus: transactionTable.status,
        });

      if (!updateTransaction) {
        throw new Error('Failed to update transaction status to completed');
      }

      return updateTransaction.transactionStatus;
    });
  }

  if (transactionStatus === 'completed') {
    await publishTransactionCompletedEvent({
      type: 'deposit',
      transactionId,
      eventPublisher,
    });

    return;
  }

  if (transactionStatus === 'rejected') {
    logger.info({ transactionId }, '[DEPOSIT] Transaction rejected');

    return;
  }

  throw new Error(`Unhandled transaction status: ${transactionStatus}`);
}
