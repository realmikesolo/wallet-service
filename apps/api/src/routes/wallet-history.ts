import { transactionTable } from 'db';
import { and, desc, eq, lt, or } from 'drizzle-orm';
import { type Transaction, TransactionSchema, WalletSchema } from 'schemas';
import z from 'zod';
import type { Globals } from '../index.js';

export default ({ server, db }: Globals) =>
  server.get(
    '/wallet/:id/history',
    {
      schema: {
        params: z.object({
          id: WalletSchema.shape.id,
        }),
        querystring: z.object({
          cursor: TransactionSchema.shape.id.optional(),
          limit: z.coerce.number().min(1).max(100).default(20),
        }),
      },
    },
    async (req, res) => {
      const { id } = req.params;
      const { cursor, limit } = req.query;

      const commonWhereCondition = or(eq(transactionTable.toWalletId, id), eq(transactionTable.fromWalletId, id));

      const transactionList = await db
        .select()
        .from(transactionTable)
        .where(and(commonWhereCondition, cursor ? lt(transactionTable.id, cursor) : undefined))
        .limit(limit)
        .orderBy(desc(transactionTable.id));

      const lastTransaction = transactionList.length > 0 ? transactionList[transactionList.length - 1] : null;
      const nextCursor = transactionList.length === limit && lastTransaction ? lastTransaction.id : null;

      const response = ResponseSchema.parse({
        transactions: transactionList.map(
          (transaction): Transaction => ({
            ...transaction,
            amount: Number(transaction.amount),
          }),
        ),
        nextCursor,
      }) satisfies z.infer<typeof ResponseSchema>;

      return res.status(200).send(response);
    },
  );

const ResponseSchema = z.object({
  transactions: TransactionSchema.array(),
  nextCursor: z.string().nullable(),
});
