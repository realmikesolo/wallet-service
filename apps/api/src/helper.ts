import { idempotencyKeysTable } from 'db';
import { eq } from 'drizzle-orm';
import type { Globals } from './index.js';

export async function handleIdempotentRequest(
  db: Globals['db'],
  payload: { idempotencyKey: string; transactionId: string },
): Promise<{ isDuplicate: boolean; transactionId: string }> {
  const { idempotencyKey, transactionId } = payload;

  const [insertIdempotencyKey] = await db
    .insert(idempotencyKeysTable)
    .values({
      key: idempotencyKey,
      transactionId,
    })
    .onConflictDoNothing()
    .returning({ transactionId: idempotencyKeysTable.transactionId });

  if (!insertIdempotencyKey) {
    const [selectIdempotencyKey] = await db
      .select({ transactionId: idempotencyKeysTable.transactionId })
      .from(idempotencyKeysTable)
      .where(eq(idempotencyKeysTable.key, idempotencyKey))
      .limit(1);

    if (!selectIdempotencyKey) {
      throw new Error('Idempotency key conflict but no record found');
    }

    return { isDuplicate: true, transactionId: selectIdempotencyKey.transactionId };
  }

  return { isDuplicate: false, transactionId: insertIdempotencyKey.transactionId };
}
