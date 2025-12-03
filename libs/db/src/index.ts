import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

export function connectDb(url: string) {
  const queryClient = postgres(url);
  return drizzle({ client: queryClient });
}

export type Db = ReturnType<typeof connectDb>;

export * from './schema.js';
