import { walletTable } from 'db';
import { eq } from 'drizzle-orm';
import { type Wallet, WalletSchema } from 'schemas';
import z from 'zod';
import type { Globals } from '../index.js';

export default ({ server, db }: Globals) =>
  server.get(
    '/wallet/:id',
    {
      schema: {
        params: z.object({
          id: WalletSchema.shape.id,
        }),
      },
    },
    async (req, res) => {
      const { id: walletId } = req.params;

      const [wallet] = await db.select().from(walletTable).where(eq(walletTable.id, walletId)).limit(1);

      if (!wallet) {
        return res.status(404).send({ message: 'Wallet not found' });
      }

      const response = WalletSchema.parse({
        ...wallet,
        balance: Number(wallet.balance),
      } satisfies Wallet);

      return res.status(200).send(response);
    },
  );
