import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { authRouter } from './routes/auth.js';
import { eventRouter } from './routes/event.js';
import { seatsRouter } from './routes/seats.js';
import { reservationsRouter } from './routes/reservations.js';
import { paymentsRouter } from './routes/payments.js';
import { ticketsRouter } from './routes/tickets.js';
import { organizerRouter } from './routes/organizer.js';
import { webhooksRouter } from './routes/webhooks.js';
import { errorHandler } from './middleware/error.js';

export const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://checkout.razorpay.com'], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'", 'https://api.razorpay.com'], frameSrc: ['https://api.razorpay.com', 'https://checkout.razorpay.com'], objectSrc: ["'none'"], baseUri: ["'self'"] } } }));
app.use(cors({ origin: env.CLIENT_URL }));
app.use('/api', webhooksRouter); // Raw-body signature validation must precede JSON parsing.
app.use(express.json({ limit: '32kb' }));
const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });
const reservationLimiter = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: req => {
  const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
  try { const sub = token ? (jwt.verify(token, env.JWT_SECRET) as { sub?: string }).sub : undefined; return sub ? `user:${sub}` : ipKeyGenerator(req.ip ?? 'unknown'); }
  catch { return ipKeyGenerator(req.ip ?? 'unknown'); }
}, standardHeaders: 'draft-8', legacyHeaders: false });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/signup', authLimiter);
app.use('/api', (req, res, next) => {
  if (req.path === '/reservations' && req.method === 'POST') return reservationLimiter(req, res, next);
  next();
});
app.use('/api', authRouter, eventRouter, seatsRouter, reservationsRouter, paymentsRouter, ticketsRouter, organizerRouter);
app.get('/api/health', async (_req, res) => { await prisma.$queryRaw`SELECT 1`; res.json({ status: 'ok' }); });
app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
app.use(errorHandler);
