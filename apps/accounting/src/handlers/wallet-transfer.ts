import { ledgerEntriesTable, type TransactionTable, transactionTable, type WalletTable, walletTable } from 'db';
import { eq, sql } from 'drizzle-orm';
import type { WalletTransferCommand } from 'schemas';
import { type CommandHandlerOptions, publishTransactionCompletedEvent } from '../index.js';
import { checkAML, checkKYC } from '../services.js';

export async function walletTransferHandler(options: { payload: WalletTransferCommand } & CommandHandlerOptions) {
  const { payload, db, logger, eventPublisher } = options;
  const { toWalletId, fromWalletId, amount, transactionId } = payload;
  logger.info(payload, '[TRANSFER] Received transfer command');

  let transactionStatus = await db.transaction(async (tx) => {
    const selectTransactionQuery = sql`select ${transactionTable.status} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
    const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

    if (selectTransaction) {
      logger.info({ transactionId }, '[TRANSFER] Transaction already exists, skipping processing');
      return selectTransaction.status;
    }

    const selectOwnerWalletQuery = sql`select ${walletTable.status}, ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${fromWalletId} for update`;
    const selectTargetWalletQuery = sql`select ${walletTable.status} from ${walletTable} where ${walletTable.id} = ${toWalletId} for update`;

    const [[selectOwnerWallet], [selectTargetWallet]] = await Promise.all([
      tx.execute<Pick<WalletTable, 'status' | 'balance'>>(selectOwnerWalletQuery),
      tx.execute<Pick<WalletTable, 'status'>>(selectTargetWalletQuery),
    ]);

    if (!selectOwnerWallet || !selectTargetWallet) {
      throw new Error('Wallet not found during processing');
    }

    const areWalletsActive = selectOwnerWallet.status === 'active' && selectTargetWallet.status === 'active';
    const ownerHasSufficientFunds = Number(selectOwnerWallet.balance) >= amount;

    const [insertTransaction] = await tx
      .insert(transactionTable)
      .values({
        id: transactionId,
        type: 'transfer',
        amount: amount.toString(),
        status: areWalletsActive && ownerHasSufficientFunds ? 'initiated' : 'rejected',
        ...(!areWalletsActive && {
          rejectedReason: 'wallet_not_active',
        }),
        ...(!ownerHasSufficientFunds && {
          rejectedReason: 'insufficient_funds',
        }),
        fromWalletId: fromWalletId,
        toWalletId: toWalletId,
      })
      .returning({ transactionStatus: transactionTable.status });

    if (!insertTransaction) {
      throw new Error('Failed to create transaction');
    }

    if (insertTransaction.transactionStatus !== 'initiated') {
      logger.info(
        { transactionId, status: insertTransaction.transactionStatus },
        '[TRANSFER] Transaction could not be initiated',
      );

      await tx.insert(ledgerEntriesTable).values({
        walletId: fromWalletId,
        amount: amount.toString(),
        transactionId,
        balanceAfter: selectOwnerWallet.balance,
        type: 'transfer_rejected',
      });

      return insertTransaction.transactionStatus;
    }

    const [updateOwnerWallet] = await tx
      .update(walletTable)
      .set({
        balance: sql`${walletTable.balance} - ${amount}`,
      })
      .where(eq(walletTable.id, fromWalletId))
      .returning({
        balance: walletTable.balance,
      });

    if (!updateOwnerWallet) {
      throw new Error('Failed to update owner wallet balance during transfer initiation');
    }

    await tx.insert(ledgerEntriesTable).values({
      walletId: fromWalletId,
      amount: amount.toString(),
      transactionId,
      balanceAfter: updateOwnerWallet.balance,
      type: 'transfer_initiated',
    });

    return insertTransaction.transactionStatus;
  });

  logger.info({ transactionId, transactionStatus }, '[TRANSFER] Initial transaction status:');

  if (transactionStatus === 'initiated') {
    transactionStatus = await db.transaction(async (tx) => {
      const selectTransactionQuery = sql`select ${transactionTable.status} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'initiated') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[TRANSFER] Transaction already processed, skipping',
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
      const selectTransactionQuery = sql`select ${transactionTable.status}, ${transactionTable.amount} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status' | 'amount'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'pending_kyc') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[TRANSFER] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!kycResult.kycPassed) {
        const selectOwnerWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${fromWalletId} for update`;

        const [selectOwnerWallet] = await tx.execute<Pick<WalletTable, 'balance'>>(selectOwnerWalletQuery);

        if (!selectOwnerWallet) {
          throw new Error('Owner wallet not found during KYC rollback');
        }

        const [updateOwnerWallet] = await tx
          .update(walletTable)
          .set({
            balance: sql`${walletTable.balance} + ${Number(selectTransaction.amount)}`,
          })
          .where(eq(walletTable.id, fromWalletId))
          .returning({
            balance: walletTable.balance,
          });

        if (!updateOwnerWallet) {
          throw new Error('Failed to rollback owner wallet balance during KYC failure');
        }

        await tx.insert(ledgerEntriesTable).values({
          walletId: fromWalletId,
          transactionId,
          amount: selectTransaction.amount,
          balanceAfter: updateOwnerWallet.balance,
          type: 'transfer_rejected',
        });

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
      const selectTransactionQuery = sql`select ${transactionTable.status}, ${transactionTable.amount} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status' | 'amount'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during processing');
      }

      if (selectTransaction.status !== 'pending_aml') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[TRANSFER] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!amlResult.amlPassed) {
        const selectOwnerWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${fromWalletId} for update`;
        const [selectOwnerWallet] = await tx.execute<Pick<WalletTable, 'balance'>>(selectOwnerWalletQuery);

        if (!selectOwnerWallet) {
          throw new Error('Owner wallet not found during AML rollback');
        }

        const [updateOwnerWallet] = await tx
          .update(walletTable)
          .set({
            balance: sql`${walletTable.balance} + ${Number(selectTransaction.amount)}`,
          })
          .where(eq(walletTable.id, fromWalletId))
          .returning({
            balance: walletTable.balance,
          });

        if (!updateOwnerWallet) {
          throw new Error('Failed to rollback owner wallet balance during AML failure');
        }

        await tx.insert(ledgerEntriesTable).values({
          walletId: fromWalletId,
          transactionId,
          amount: selectTransaction.amount,
          balanceAfter: updateOwnerWallet.balance,
          type: 'transfer_rejected',
        });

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
      const selectTransactionQuery = sql`select ${transactionTable.toWalletId}, ${transactionTable.amount}, ${transactionTable.status}, ${transactionTable.fromWalletId} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] =
        await tx.execute<Pick<TransactionTable, 'toWalletId' | 'fromWalletId' | 'amount' | 'status'>>(
          selectTransactionQuery,
        );

      if (!selectTransaction) {
        throw new Error('Transaction not found during final processing');
      }

      if (selectTransaction.status !== 'pending_settle') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[TRANSFER] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      const { toWalletId, amount, fromWalletId } = selectTransaction;
      if (!toWalletId || !fromWalletId) {
        throw new Error('toWalletId or fromWalletId is null during final processing');
      }

      const selectTargetWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${toWalletId} for update`;
      const selectOwnerWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${fromWalletId} for update`;

      const [[selectTargetWallet], [selectOwnerWallet]] = await Promise.all([
        tx.execute<Pick<WalletTable, 'balance'>>(selectTargetWalletQuery),
        tx.execute<Pick<WalletTable, 'balance'>>(selectOwnerWalletQuery),
      ]);

      if (!selectTargetWallet || !selectOwnerWallet) {
        throw new Error('Wallet not found during final processing');
      }

      const [updateTargetWallet] = await tx
        .update(walletTable)
        .set({
          balance: sql`${walletTable.balance} + ${Number(amount)}`,
        })
        .where(eq(walletTable.id, toWalletId))
        .returning({
          balance: walletTable.balance,
        });

      if (!updateTargetWallet) {
        throw new Error('Failed to update wallet balance during final processing');
      }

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

      await Promise.all([
        tx.insert(ledgerEntriesTable).values({
          walletId: toWalletId,
          transactionId,
          amount: selectTransaction.amount,
          balanceAfter: updateTargetWallet.balance,
          type: 'funds_deposited',
        }),
        tx.insert(ledgerEntriesTable).values({
          walletId: fromWalletId,
          transactionId,
          amount: selectTransaction.amount,
          balanceAfter: selectOwnerWallet.balance,
          type: 'transfer_completed',
        }),
      ]);

      return updateTransaction.transactionStatus;
    });
  }

  if (transactionStatus === 'completed') {
    await publishTransactionCompletedEvent({
      type: 'transfer',
      transactionId,
      eventPublisher,
    });

    return;
  }

  if (transactionStatus === 'rejected') {
    logger.info({ transactionId }, `[TRANSFER] Transaction rejected`);

    return;
  }

  throw new Error(`Unhandled transaction status: ${transactionStatus}`);
}
