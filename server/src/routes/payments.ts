import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { createPaymentOrder, verifyCheckout } from '../services/payment.js';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';

export const paymentsRouter = Router();
paymentsRouter.post('/payments/order', authenticate, requireRole('ATTENDEE'), validate(z.object({ reservationId: z.string().uuid() })), async (req, res) => res.json(await createPaymentOrder(req.user!.id, req.body.reservationId)));
paymentsRouter.post('/payments/verify', authenticate, requireRole('ATTENDEE'), validate(z.object({ orderId: z.string().min(1), paymentId: z.string().min(1), signature: z.string().min(1) })), async (req, res) => res.json(await verifyCheckout(req.user!.id, req.body.orderId, req.body.paymentId, req.body.signature)));
paymentsRouter.get('/payments/:orderId', authenticate, requireRole('ATTENDEE'), async (req, res) => {
  const orderId = z.string().min(1).parse(req.params.orderId);
  const payment = await prisma.payment.findFirst({ where: { razorpayOrderId: orderId, reservation: { userId: req.user!.id } }, include: { reservation: { include: { ticket: { include: { seat: true } } } } } });
  if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment order not found');
  res.json({ status: payment.status, ticket: payment.reservation.ticket });
});
