import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';

export const getSeats: RequestHandler = async (req, res) => {
  let userId: string | undefined;
  try { const token = req.header('authorization')?.replace(/^Bearer\s+/i, ''); if (token) userId = (jwt.verify(token, env.JWT_SECRET) as { sub?: string }).sub; } catch { /* public availability remains available */ }
  const [seats, clock] = await Promise.all([
    prisma.seat.findMany({ orderBy: [{ row: 'asc' }, { number: 'asc' }], select: { id: true, row: true, number: true, status: true, reservedById: true, expiresAt: true, priceInPaise: true } }),
    prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`,
  ]);
  const now = clock[0].now;
  res.json({ serverTime: now, seats: seats.map(({ reservedById, expiresAt, ...seat }) => ({ ...seat, status: seat.status === 'RESERVED' && (!expiresAt || expiresAt <= now) ? 'AVAILABLE' : seat.status, mine: Boolean(userId && reservedById === userId && expiresAt && expiresAt > now) })) });
};
