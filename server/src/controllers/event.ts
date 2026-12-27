import type { RequestHandler } from 'express';
import { prisma } from '../lib/prisma.js';

export const getEvent: RequestHandler = async (_req, res) => {
  const [counts] = await prisma.$queryRaw<Array<{ booked: number; reserved: number }>>`SELECT COUNT(*) FILTER (WHERE status = 'BOOKED')::int AS booked, COUNT(*) FILTER (WHERE status = 'RESERVED' AND "expiresAt" > clock_timestamp())::int AS reserved FROM "Seat"`;
  res.json({ event: { name: 'AI & Cloud Summit', description: 'Hands-on workshops exploring AI and cloud technologies.', date: 'To be announced', venue: 'College campus', priceInPaise: 19900, currency: 'INR', capacity: 100 }, counts: { booked: counts.booked, liveHolds: counts.reserved, available: 100 - counts.booked - counts.reserved } });
};
