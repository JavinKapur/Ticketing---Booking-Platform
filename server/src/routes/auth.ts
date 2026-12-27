import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

export const authRouter = Router();
const credentials = z.object({ email: z.string().trim().email().transform(s => s.toLowerCase()), password: z.string().min(8).refine(s => Buffer.byteLength(s, 'utf8') <= 72, 'Password must be at most 72 bytes') });
authRouter.post('/auth/signup', validate(credentials.extend({ name: z.string().trim().min(1).max(100) })), async (req, res) => {
  const { name, email, password } = req.body;
  let user;
  try { user = await prisma.user.create({ data: { name, email, passwordHash: await bcrypt.hash(password, 12) }, select: { id: true, name: true, email: true, role: true } }); }
  catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new AppError(409, 'EMAIL_IN_USE', 'An account with this email already exists'); throw error; }
  const token = jwt.sign({}, env.JWT_SECRET, { subject: user.id, expiresIn: '12h' });
  res.status(201).json({ token, user });
});
authRouter.post('/auth/login', validate(credentials), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { email: req.body.email } });
  if (!user || !await bcrypt.compare(req.body.password, user.passwordHash)) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  const token = jwt.sign({}, env.JWT_SECRET, { subject: user.id, expiresIn: '12h' });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
authRouter.get('/auth/me', authenticate, (req, res) => res.json({ user: req.user }));
