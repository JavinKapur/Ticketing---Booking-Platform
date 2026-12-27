import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';

vi.mock('../src/lib/razorpay.js', () => ({
  createRazorpayOrder: vi.fn(), fetchRazorpayPayment: vi.fn(), fetchRazorpayOrderPayments: vi.fn(),
  fetchRazorpayRefunds: vi.fn(), createRazorpayRefund: vi.fn(),
}));

import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { fetchRazorpayPayment, fetchRazorpayOrderPayments, fetchRazorpayRefunds, createRazorpayRefund } from '../src/lib/razorpay.js';
import { confirmPayment, reconcileCreatedPayments, processRefund } from '../src/services/payment.js';
import { app } from '../src/app.js';

const users: string[] = []; const seats: number[] = [];
const captured = (id: string, order: string, amount = 19900) => ({ id, order_id: order, status: 'captured', amount, currency: 'INR' });
async function fixture() {
  const userId = randomUUID();
  const user = await prisma.user.create({ data: { id: userId, name: 'Payment test', email: `${userId}@example.invalid`, passwordHash: 'test-only' } });
  users.push(userId);
  const seat = await prisma.seat.findFirst({ where: { status: 'AVAILABLE' }, orderBy: { id: 'asc' } });
  if (!seat) throw new Error('Seed an available seat in the dedicated test database');
  seats.push(seat.id);
  const reservation = await prisma.reservation.create({ data: { userId, seatId: seat.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 5 * 60_000) } });
  await prisma.seat.update({ where: { id: seat.id }, data: { status: 'RESERVED', reservedById: userId, expiresAt: reservation.expiresAt } });
  const orderId = `order_${randomUUID()}`; const paymentId = `pay_${randomUUID()}`;
  const payment = await prisma.payment.create({ data: { reservationId: reservation.id, razorpayOrderId: orderId, amountInPaise: 19900 } });
  return { user, seat, reservation, payment, orderId, paymentId };
}
beforeEach(() => { users.length = 0; seats.length = 0; vi.clearAllMocks(); vi.mocked(fetchRazorpayRefunds).mockResolvedValue({ entity: 'collection', count: 0, items: [] } as never); vi.mocked(createRazorpayRefund).mockResolvedValue({ id: `rfnd_${randomUUID()}`, amount: 19900, status: 'processed' } as never); });
afterEach(async () => {
  if (!users.length) return;
  await prisma.scanLog.deleteMany({ where: { OR: [{ scannedById: { in: users } }, { ticket: { userId: { in: users } } }] } });
  await prisma.ticket.deleteMany({ where: { userId: { in: users } } });
  await prisma.payment.deleteMany({ where: { reservation: { userId: { in: users } } } });
  await prisma.reservation.deleteMany({ where: { userId: { in: users } } });
  await prisma.seat.updateMany({ where: { id: { in: seats } }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
  await prisma.webhookEvent.deleteMany({ where: { eventId: { startsWith: 'test-' } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
});

describe('payment recovery and idempotency (dedicated PostgreSQL database, Razorpay mocked)', () => {
  it('T5: issues a ticket from a captured payment after the browser is gone', async () => {
    const f = await fixture(); vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    const result = await confirmPayment(f.orderId, f.paymentId);
    expect(result.kind).toBe('TICKET');
    expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(1);
  });
  it('T6: concurrent confirmations and repeats produce one ticket', async () => {
    const f = await fixture(); vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    await Promise.all([confirmPayment(f.orderId, f.paymentId), confirmPayment(f.orderId, f.paymentId), confirmPayment(f.orderId, f.paymentId)]);
    expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(1);
  });
  it('T7: reconciliation finds a missed captured webhook', async () => {
    const f = await fixture(); await prisma.payment.update({ where: { id: f.payment.id }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    vi.mocked(fetchRazorpayOrderPayments).mockResolvedValue({ entity: 'collection', count: 1, items: [{ id: f.paymentId, status: 'captured' }] } as never);
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    await reconcileCreatedPayments();
    expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(1);
  });
  it('T8: honors a late captured payment when the expired seat is still free', async () => {
    const f = await fixture();
    await prisma.reservation.update({ where: { id: f.reservation.id }, data: { status: 'EXPIRED' } });
    await prisma.seat.update({ where: { id: f.seat.id }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    const result = await confirmPayment(f.orderId, f.paymentId);
    expect(result.kind).toBe('TICKET');
  });
  it('T9: starts a refund when a late payment loses the seat', async () => {
    const f = await fixture(); const otherId = randomUUID();
    await prisma.user.create({ data: { id: otherId, name: 'Other holder', email: `${otherId}@example.invalid`, passwordHash: 'test-only' } });
    users.push(otherId);
    await prisma.reservation.update({ where: { id: f.reservation.id }, data: { status: 'EXPIRED' } });
    const otherHold = await prisma.reservation.create({ data: { userId: otherId, seatId: f.seat.id, status: 'ACTIVE', expiresAt: new Date(Date.now() + 5 * 60_000) } });
    await prisma.seat.update({ where: { id: f.seat.id }, data: { status: 'RESERVED', reservedById: otherId, expiresAt: otherHold.expiresAt } });
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    vi.mocked(createRazorpayRefund).mockResolvedValue({ id: 'rfnd_pending', amount: 19900, status: 'pending' } as never);
    const result = await confirmPayment(f.orderId, f.paymentId);
    expect(result.kind).toBe('REFUND_PENDING');
    expect(await prisma.ticket.count({ where: { userId: f.user.id } })).toBe(0);
    expect(createRazorpayRefund).toHaveBeenCalledOnce();
    vi.mocked(fetchRazorpayRefunds).mockResolvedValue({ entity: 'collection', count: 1, items: [{ id: 'rfnd_pending', amount: 19900, status: 'pending' }] } as never);
    await processRefund(f.payment.id);
    expect(createRazorpayRefund).toHaveBeenCalledOnce();
  });
  it('T10: rejects a forged signature and a captured payment with the wrong amount', async () => {
    const f = await fixture();
    const valid = crypto.createHmac('sha256', env.RAZORPAY_KEY_SECRET).update(`${f.orderId}|${f.paymentId}`).digest('hex');
    const bad = `${valid[0] === '0' ? '1' : '0'}${valid.slice(1)}`;
    const { verifyCheckout } = await import('../src/services/payment.js');
    await expect(verifyCheckout(f.user.id, f.orderId, f.paymentId, bad)).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId, 500) as never);
    await expect(confirmPayment(f.orderId, f.paymentId)).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_MISMATCH' });
    expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(0);
  });
  it('T11: a recorded failed attempt does not block a later successful capture', async () => {
    const f = await fixture();
    await prisma.payment.update({ where: { id: f.payment.id }, data: { failureReason: 'issuer declined' } });
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    await confirmPayment(f.orderId, f.paymentId);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: f.payment.id } });
    expect(payment.status).toBe('CAPTURED');
    expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(1);
  });
  it('retries an unprocessed webhook event after a failed payment attempt', async () => {
    const f = await fixture();
    const failedPayload = Buffer.from(JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: f.paymentId, order_id: f.orderId, error_description: 'issuer declined' } } } }));
    const failedSignature = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(failedPayload).digest('hex');
    const failed = await request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', failedSignature).set('x-razorpay-event-id', 'test-failed-' + randomUUID()).send(failedPayload.toString('utf8'));
    expect(failed.status, JSON.stringify(failed.body)).toBe(200);
    await vi.waitFor(async () => expect((await prisma.payment.findUniqueOrThrow({ where: { id: f.payment.id } })).failureReason).toBe('issuer declined'));
    vi.mocked(fetchRazorpayPayment).mockResolvedValue(captured(f.paymentId, f.orderId) as never);
    const paidPayload = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: f.paymentId, order_id: f.orderId } } } }));
    const paidSignature = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(paidPayload).digest('hex');
    const paid = await request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', paidSignature).set('x-razorpay-event-id', 'test-paid-' + randomUUID()).send(paidPayload.toString('utf8'));
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    await vi.waitFor(async () => expect(await prisma.ticket.count({ where: { reservationId: f.reservation.id } })).toBe(1));
  });
});
