import { ledgerEntriesTable, type TransactionTable, transactionTable, type WalletTable, walletTable } from 'db';
import { eq, sql } from 'drizzle-orm';
import type { WalletWithdrawCommand } from 'schemas';
import { type CommandHandlerOptions, publishTransactionCompletedEvent } from '../index.js';
import { checkAML, checkKYC } from '../services.js';

export async function walletWithdrawHandler(options: { payload: WalletWithdrawCommand } & CommandHandlerOptions) {
  const { payload, db, logger, eventPublisher } = options;
  const { walletId, amount, transactionId } = payload;
  logger.info(payload, '[WITHDRAWAL] Received withdraw command');

  let transactionStatus = await db.transaction(async (tx) => {
    const selectTransactionQuery = sql`select status from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
    const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

    if (selectTransaction) {
      logger.info({ transactionId }, '[WITHDRAWAL] Transaction already exists, skipping processing');
      return selectTransaction.status;
    }

    const selectWalletQuery = sql`select ${walletTable.status}, ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${walletId} for update`;
    const [selectWallet] = await tx.execute<Pick<WalletTable, 'status' | 'balance'>>(selectWalletQuery);

    if (!selectWallet) {
      logger.info({ walletId }, '[WITHDRAWAL] Wallet not found during withdrawal processing');
      throw new Error('Wallet not found');
    }

    const isWalletActive = selectWallet.status === 'active';
    const hasSufficientFunds = Number(selectWallet.balance) >= amount;

    const [insertTransaction] = await tx
      .insert(transactionTable)
      .values({
        id: transactionId,
        type: 'withdrawal',
        amount: amount.toString(),
        status: isWalletActive && hasSufficientFunds ? 'initiated' : 'rejected',
        ...(!isWalletActive && {
          rejectedReason: 'wallet_not_active',
        }),
        ...(!hasSufficientFunds && {
          rejectedReason: 'insufficient_funds',
        }),
        toWalletId: walletId,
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

      return insertTransaction.transactionStatus;
    }

    const [updateWallet] = await tx
      .update(walletTable)
      .set({
        balance: sql`${walletTable.balance} - ${amount}`,
      })
      .where(eq(walletTable.id, walletId))
      .returning({
        balanceAfter: walletTable.balance,
      });

    if (!updateWallet) {
      throw new Error('Failed to update wallet balance during withdrawal');
    }

    await tx.insert(ledgerEntriesTable).values({
      walletId,
      balanceAfter: updateWallet.balanceAfter,
      transactionId,
      amount: amount.toString(),
      type: 'funds_withdrawn',
    });

    return insertTransaction.transactionStatus;
  });

  logger.info({ transactionId, transactionStatus }, '[WITHDRAWAL] Initial transaction status:');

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
          '[WITHDRAWAL] Transaction already processed, skipping',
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
          '[WITHDRAWAL] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!kycResult.kycPassed) {
        const selectWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${walletId} for update`;
        const [selectWallet] = await tx.execute<Pick<WalletTable, 'balance'>>(selectWalletQuery);

        if (!selectWallet) {
          throw new Error('Wallet not found during KYC failure processing');
        }

        await tx
          .update(walletTable)
          .set({
            balance: sql`${walletTable.balance} + ${Number(selectTransaction.amount)}`,
          })
          .where(eq(walletTable.id, walletId));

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
          '[WITHDRAWAL] Transaction already processed, skipping',
        );
        return selectTransaction.status;
      }

      if (!amlResult.amlPassed) {
        const selectWalletQuery = sql`select ${walletTable.balance} from ${walletTable} where ${walletTable.id} = ${walletId} for update`;
        const [selectWallet] = await tx.execute<Pick<WalletTable, 'balance'>>(selectWalletQuery);

        if (!selectWallet) {
          throw new Error('Wallet not found during AML failure processing');
        }

        await tx
          .update(walletTable)
          .set({
            balance: sql`${walletTable.balance} + ${Number(selectTransaction.amount)}`,
          })
          .where(eq(walletTable.id, walletId));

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
      const selectTransactionQuery = sql`select ${transactionTable.status} from ${transactionTable} where ${transactionTable.id} = ${transactionId} for update`;
      const [selectTransaction] = await tx.execute<Pick<TransactionTable, 'status'>>(selectTransactionQuery);

      if (!selectTransaction) {
        throw new Error('Transaction not found during final processing');
      }

      if (selectTransaction.status !== 'pending_settle') {
        logger.info(
          { transactionId, status: selectTransaction.status },
          '[WITHDRAWAL] Transaction already processed, skipping',
        );
        return selectTransaction.status;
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

      return updateTransaction.transactionStatus;
    });
  }

  if (transactionStatus === 'completed') {
    await publishTransactionCompletedEvent({
      type: 'withdrawal',
      transactionId,
      eventPublisher,
    });

    return;
  }

  if (transactionStatus === 'rejected') {
    logger.info({ transactionId }, '[WITHDRAWAL] Transaction rejected');

    return;
  }

  throw new Error(`Unhandled transaction status: ${transactionStatus}`);
}
