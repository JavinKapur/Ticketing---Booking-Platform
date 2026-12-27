import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';

const retryable = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034' || /deadlock detected|could not serialize/i.test(String(e));
export async function withTransactionRetry<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await prisma.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5000, timeout: 10000 }); }
    catch (error) {
      if (retryable(error) && attempt < 2) continue;
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2024', 'P2028'].includes(error.code) || /timeout/i.test(String(error))) throw new AppError(503, 'RETRYABLE_DATABASE', 'Database temporarily busy; please retry');
      throw error;
    }
  }
  throw new Error('unreachable');
}
