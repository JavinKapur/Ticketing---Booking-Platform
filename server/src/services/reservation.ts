import { Prisma } from '@prisma/client';
import { AppError } from '../lib/errors.js';
import { withTransactionRetry } from './transaction.js';

export async function reserveSeat(userId: string, seatId: number) {
  return withTransactionRetry(async tx => {
    const users = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`);
    if (!users.length) throw new AppError(401, 'UNAUTHORIZED', 'User not found');
    if (await tx.ticket.findUnique({ where: { userId }, select: { id: true } })) throw new AppError(409, 'ALREADY_HAS_TICKET', 'You already have a ticket');
    const active = await tx.reservation.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true, seatId: true } });
    const ids = [...new Set([seatId, ...(active ? [active.seatId] : [])])].sort((a, b) => a - b);
    const seats = await tx.$queryRaw<Array<{ id: number; row: string; number: number; priceInPaise: number; status: string; reservedById: string | null; expiresAt: Date | null; dbNow: Date }>>(Prisma.sql`SELECT id, row, number, "priceInPaise", status, "reservedById", "expiresAt", clock_timestamp() AS "dbNow" FROM "Seat" WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`);
    const target = seats.find(s => s.id === seatId);
    if (!target) throw new AppError(404, 'SEAT_NOT_FOUND', 'Seat not found');
    if (active) {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string; expiresAt: Date }>>(Prisma.sql`SELECT id, status, "expiresAt" FROM "Reservation" WHERE id = ${active.id}::uuid FOR UPDATE`);
      const hold = locked[0];
      if (hold?.status === 'ACTIVE' && hold.expiresAt > target.dbNow) {
        if (active.seatId === seatId) return tx.reservation.findUniqueOrThrow({ where: { id: active.id }, include: { seat: true } });
        throw new AppError(409, 'ACTIVE_HOLD_EXISTS', 'You already hold another seat');
      }
      if (hold?.status === 'ACTIVE') {
        await tx.reservation.update({ where: { id: active.id }, data: { status: 'EXPIRED' } });
        await tx.seat.updateMany({ where: { id: active.seatId, status: 'RESERVED', reservedById: userId }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
      }
    }
    const fresh = await tx.seat.findUniqueOrThrow({ where: { id: seatId } });
    if (fresh.status === 'BOOKED' || fresh.status === 'RESERVED' && fresh.expiresAt && fresh.expiresAt > target.dbNow) throw new AppError(409, 'SEAT_UNAVAILABLE', 'That seat is no longer available');
    await tx.reservation.updateMany({ where: { seatId, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
    const reservation = await tx.reservation.create({ data: { userId, seatId, status: 'ACTIVE', expiresAt: new Date(target.dbNow.getTime() + 5 * 60_000) }, include: { seat: true } });
    await tx.seat.update({ where: { id: seatId }, data: { status: 'RESERVED', reservedById: userId, expiresAt: reservation.expiresAt } });
    return reservation;
  });
}

export async function cancelReservation(userId: string, reservationId: string) {
  return withTransactionRetry(async tx => {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`);
    const base = await tx.reservation.findUnique({ where: { id: reservationId }, select: { id: true, userId: true, seatId: true } });
    if (!base || base.userId !== userId) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Seat" WHERE id = ${base.seatId} FOR UPDATE`);
    const [res] = await tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`SELECT status FROM "Reservation" WHERE id = ${reservationId}::uuid FOR UPDATE`);
    const payment = await tx.payment.findUnique({ where: { reservationId }, select: { status: true } });
    if (res?.status !== 'ACTIVE' || payment && payment.status !== 'CREATED') throw new AppError(409, 'RESERVATION_NOT_CANCELLABLE', 'This hold can no longer be cancelled');
    await tx.reservation.update({ where: { id: reservationId }, data: { status: 'CANCELLED' } });
    await tx.seat.updateMany({ where: { id: base.seatId, reservedById: userId, status: 'RESERVED' }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
    return { cancelled: true };
  });
}
