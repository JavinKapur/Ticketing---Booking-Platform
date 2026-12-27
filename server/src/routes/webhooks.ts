import crypto from 'node:crypto';
import express, { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { confirmPayment } from '../services/payment.js';
import { fetchRazorpayOrderPayments } from '../lib/razorpay.js';

export const webhooksRouter = Router();
webhooksRouter.post('/webhooks/razorpay', express.raw({ type: 'application/json', limit: '64kb' }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: { code: 'INVALID_BODY', message: 'Raw webhook body required' } });
    const signature = req.header('x-razorpay-signature') ?? '';
    const expected = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(req.body).digest();
    const supplied = Buffer.from(signature, 'hex');
    if (!signature || supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) return res.status(400).json({ error: { code: 'INVALID_SIGNATURE', message: 'Webhook signature is invalid' } });
    const eventId = req.header('x-razorpay-event-id');
    if (!eventId) return res.status(400).json({ error: { code: 'MISSING_EVENT_ID', message: 'Event id is required' } });
    const payload = JSON.parse(req.body.toString('utf8')) as { event?: string; payload?: { payment?: { entity?: { id?: string; order_id?: string; error_description?: string; error_reason?: string } }; order?: { entity?: { id?: string } } } };
    const eventType = payload.event ?? 'unknown';
    const stored = await prisma.webhookEvent.upsert({ where: { eventId }, create: { eventId, eventType, payload: payload as never }, update: {} });
    if (stored.processedAt) return res.sendStatus(200);
    const entity = payload.payload?.payment?.entity;
    const orderId = entity?.order_id ?? payload.payload?.order?.entity?.id;
    const processing = (async () => {
      if (eventType === 'payment.captured' || eventType === 'order.paid') {
        if (orderId && await prisma.payment.findUnique({ where: { razorpayOrderId: orderId }, select: { id: true } })) {
          if (entity?.id) await confirmPayment(orderId, entity.id);
          else { const payments = await fetchRazorpayOrderPayments(orderId) as { items?: Array<{ id: string; status: string }> }; for (const p of payments.items ?? []) if (p.status === 'captured') await confirmPayment(orderId, p.id); }
        }
      } else if (eventType === 'payment.failed' && entity?.order_id) {
        await prisma.payment.updateMany({ where: { razorpayOrderId: entity.order_id, status: 'CREATED' }, data: { failureReason: entity.error_description ?? entity.error_reason ?? 'Payment failed' } });
      }
      await prisma.webhookEvent.update({ where: { eventId }, data: { processedAt: new Date() } });
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let outcome: 'processed' | 'timeout';
    try { outcome = await Promise.race([processing.then(() => 'processed' as const), new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), 4500); })]); }
    finally { if (timer) clearTimeout(timer); }
    if (outcome === 'timeout') return res.sendStatus(503);
    res.sendStatus(200);
  } catch (error) { next(error); }
});
