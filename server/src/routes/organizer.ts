import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';

export const organizerRouter = Router();
organizerRouter.get('/organizer/metrics', authenticate, requireRole('ORGANIZER'), async (_req, res) => {
  const [metrics] = await prisma.$queryRaw<Array<{ total: number; booked: number; liveHolds: number; checkedIn: number }>>`SELECT (SELECT COUNT(*)::int FROM "Seat") AS total, (SELECT COUNT(*)::int FROM "Seat" WHERE status = 'BOOKED') AS booked, (SELECT COUNT(*)::int FROM "Seat" WHERE status = 'RESERVED' AND "expiresAt" > clock_timestamp()) AS "liveHolds", (SELECT COUNT(*)::int FROM "Ticket" WHERE "checkedIn" = true) AS "checkedIn"`;
  res.json(metrics);
});
organizerRouter.get('/organizer/attendees', authenticate, requireRole('ORGANIZER'), async (req, res) => {
  const q = z.string().trim().max(100).optional().parse(req.query.q);
  const attendees = await prisma.ticket.findMany({ where: q ? { user: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] } } : {}, include: { user: { select: { name: true, email: true } }, seat: { select: { row: true, number: true } }, reservation: { include: { payment: { select: { status: true, amountInPaise: true, razorpayOrderId: true, razorpayPaymentId: true, razorpayRefundId: true } } } } }, orderBy: { createdAt: 'desc' } });
  res.json({ attendees: attendees.map(({ qrToken: _token, ...rest }) => rest) });
});
organizerRouter.get('/organizer/transactions', authenticate, requireRole('ORGANIZER'), async (_req, res) => {
  const transactions = await prisma.payment.findMany({ include: { reservation: { include: { user: { select: { name: true, email: true } }, seat: { select: { row: true, number: true } } } } }, orderBy: { createdAt: 'desc' } });
  res.json({ transactions });
});
organizerRouter.post('/organizer/checkin', authenticate, requireRole('ORGANIZER'), validate(z.object({ qrToken: z.string().uuid() })), async (req, res) => {
  const token = req.body.qrToken;
  const ticket = await prisma.ticket.findUnique({ where: { qrToken: token }, include: { user: { select: { id: true, name: true, email: true } }, seat: { select: { row: true, number: true } } } });
  if (!ticket) { await prisma.scanLog.create({ data: { scannedById: req.user!.id, result: 'INVALID' } }); throw new AppError(404, 'INVALID_TICKET', 'Invalid ticket'); }
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.ticket.updateMany({ where: { qrToken: token, checkedIn: false }, data: { checkedIn: true, checkedInAt: new Date(), checkedInById: req.user!.id } });
    if (updated.count === 1) {
      const checked = await tx.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { checkedInAt: true } });
      await tx.scanLog.create({ data: { ticketId: ticket.id, scannedById: req.user!.id, result: 'ADMITTED' } });
      return { admitted: true, checkedInAt: checked.checkedInAt };
    }
    const current = await tx.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { checkedInAt: true, checkedInBy: { select: { name: true, email: true } } } });
    await tx.scanLog.create({ data: { ticketId: ticket.id, scannedById: req.user!.id, result: 'ALREADY_USED' } });
    return { admitted: false, checkedInAt: current.checkedInAt, checkedInBy: current.checkedInBy };
  });
  if (!result.admitted) throw new AppError(409, 'TICKET_ALREADY_USED', `Ticket already used at ${result.checkedInAt?.toISOString()}`, { holder: ticket.user, seat: ticket.seat, checkedInBy: result.checkedInBy });
  res.json({ admitted: true, holder: ticket.user, seat: ticket.seat, checkedInAt: result.checkedInAt });
});
