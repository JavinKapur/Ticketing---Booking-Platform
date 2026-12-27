import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { prisma } from '../lib/prisma.js';

export const ticketsRouter = Router();
ticketsRouter.get('/tickets/me', authenticate, requireRole('ATTENDEE'), async (req, res) => {
  const tickets = await prisma.ticket.findMany({ where: { userId: req.user!.id }, include: { seat: { select: { row: true, number: true } } } });
  res.json({ tickets });
});
