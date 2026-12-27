import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { reserveSeat, cancelReservation } from '../services/reservation.js';
import { prisma } from '../lib/prisma.js';

export const reservationsRouter = Router();
reservationsRouter.post('/reservations', authenticate, requireRole('ATTENDEE'), validate(z.object({ seatId: z.number().int().positive() })), async (req, res) => res.status(201).json({ reservation: await reserveSeat(req.user!.id, req.body.seatId) }));
reservationsRouter.get('/reservations/me', authenticate, requireRole('ATTENDEE'), async (req, res) => {
  const [current] = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Reservation" WHERE "userId" = ${req.user!.id}::uuid AND status = 'ACTIVE' AND "expiresAt" > clock_timestamp() ORDER BY "createdAt" DESC LIMIT 1`;
  const reservation = current ? await prisma.reservation.findUnique({ where: { id: current.id }, include: { seat: { select: { row: true, number: true, priceInPaise: true } }, payment: { select: { status: true, razorpayOrderId: true } } } }) : null;
  res.json({ reservation });
});
reservationsRouter.delete('/reservations/:id', authenticate, requireRole('ATTENDEE'), async (req, res) => res.json(await cancelReservation(req.user!.id, z.string().uuid().parse(req.params.id))));
