import cron from 'node-cron';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { reconcileCreatedPayments, retryRefunds } from '../services/payment.js';

let expiring = false;
let reconciling = false;
let refunding = false;
export async function expireHolds() {
  if (expiring) return;
  expiring = true;
  try {
    await prisma.$transaction(async tx => {
      const seats = await tx.$queryRaw<Array<{ id: number; reservedById: string | null }>>(Prisma.sql`SELECT id, "reservedById" FROM "Seat" WHERE status = 'RESERVED' AND "expiresAt" <= clock_timestamp() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 100`);
      if (!seats.length) return;
      await tx.$executeRaw(Prisma.sql`UPDATE "Reservation" SET status = 'EXPIRED', "updatedAt" = clock_timestamp() WHERE "seatId" = ANY(${seats.map(s => s.id)}::int[]) AND status = 'ACTIVE' AND "expiresAt" <= clock_timestamp()`);
      await tx.seat.updateMany({ where: { id: { in: seats.map(s => s.id) }, status: 'RESERVED' }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } finally { expiring = false; }
}
export function startJobs() {
  const runExpiry = () => void expireHolds().catch(() => console.error('hold expiry job failed'));
  runExpiry();
  const runReconciliation = async () => { if (reconciling) return; reconciling = true; try { await reconcileCreatedPayments(); } catch { console.error('payment reconciliation job failed'); } finally { reconciling = false; } };
  void runReconciliation();
  cron.schedule('*/30 * * * * *', runExpiry);
  cron.schedule('* * * * *', () => void runReconciliation());
  cron.schedule('*/30 * * * * *', async () => { if (refunding) return; refunding = true; try { await retryRefunds(); } catch { console.error('refund retry job failed'); } finally { refunding = false; } });
}
