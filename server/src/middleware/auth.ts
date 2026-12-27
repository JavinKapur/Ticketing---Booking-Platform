import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';

declare global { namespace Express { interface Request { user?: { id: string; role: 'ATTENDEE' | 'ORGANIZER'; name: string; email: string } } } }

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    const payload = jwt.verify(token, env.JWT_SECRET) as { sub?: string };
    if (!payload.sub) throw new AppError(401, 'UNAUTHORIZED', 'Invalid session');
    const user = await prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true, role: true, name: true, email: true } });
    if (!user) throw new AppError(401, 'UNAUTHORIZED', 'Invalid session');
    req.user = user;
    next();
  } catch (error) { next(error instanceof jwt.JsonWebTokenError ? new AppError(401, 'UNAUTHORIZED', 'Invalid or expired session') : error); }
}

export const requireRole = (role: 'ATTENDEE' | 'ORGANIZER') => (req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.role !== role) return next(new AppError(req.user ? 403 : 401, req.user ? 'FORBIDDEN' : 'UNAUTHORIZED', req.user ? 'Insufficient permissions' : 'Authentication required'));
  next();
};
