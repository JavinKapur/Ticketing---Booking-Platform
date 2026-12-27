import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { env } from '../config/env.js';
import { createRazorpayOrder, createRazorpayRefund, fetchRazorpayOrderPayments, fetchRazorpayPayment, fetchRazorpayRefunds } from '../lib/razorpay.js';
import { withTransactionRetry } from './transaction.js';

export async function createPaymentOrder(userId: string, reservationId: string) {
  const reservation = await prisma.reservation.findFirst({ where: { id: reservationId, userId, status: 'ACTIVE' }, include: { seat: true, payment: true } });
  const [validity] = reservation ? await prisma.$queryRaw<Array<{ valid: boolean }>>(Prisma.sql`SELECT "expiresAt" > clock_timestamp() + INTERVAL '30 seconds' AS valid FROM "Reservation" WHERE id = ${reservation.id}::uuid`) : [];
  if (!reservation || !validity?.valid) throw new AppError(409, 'HOLD_EXPIRED', 'Your hold has expired or has less than 30 seconds remaining');
  if (reservation.payment) return { orderId: reservation.payment.razorpayOrderId, amount: reservation.payment.amountInPaise, currency: reservation.payment.currency, keyId: env.RAZORPAY_KEY_ID, expiresAt: reservation.expiresAt };
  const order = await createRazorpayOrder(reservation.seat.priceInPaise, reservation.id);
  try {
    const payment = await prisma.payment.create({ data: { reservationId, razorpayOrderId: order.id, amountInPaise: reservation.seat.priceInPaise } });
    return { orderId: payment.razorpayOrderId, amount: payment.amountInPaise, currency: payment.currency, keyId: env.RAZORPAY_KEY_ID, expiresAt: reservation.expiresAt };
  } catch (error) {
    const existing = await prisma.payment.findUnique({ where: { reservationId } });
    if (existing) return { orderId: existing.razorpayOrderId, amount: existing.amountInPaise, currency: existing.currency, keyId: env.RAZORPAY_KEY_ID, expiresAt: reservation.expiresAt };
    throw error;
  }
}

function verifyPaymentData(orderId: string, payment: { id: string; order_id: string; status: string; amount: number; currency: string }) {
  if (payment.order_id !== orderId) throw new AppError(400, 'PAYMENT_ORDER_MISMATCH', 'Payment does not belong to this order');
  if (payment.status !== 'captured') throw new AppError(409, 'PAYMENT_PENDING', 'Payment has not been captured yet');
  if (payment.amount !== 19900 || payment.currency !== 'INR') throw new AppError(400, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount or currency is invalid');
}

export async function verifyCheckout(userId: string, orderId: string, paymentId: string, signature: string) {
  const record = await prisma.payment.findUnique({ where: { razorpayOrderId: orderId }, include: { reservation: true } });
  if (!record || record.reservation.userId !== userId) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment order not found');
  const expected = crypto.createHmac('sha256', env.RAZORPAY_KEY_SECRET).update(`${record.razorpayOrderId}|${paymentId}`).digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, 'hex'); } catch { throw new AppError(400, 'INVALID_SIGNATURE', 'Payment signature is invalid'); }
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) throw new AppError(400, 'INVALID_SIGNATURE', 'Payment signature is invalid');
  const payment = await fetchRazorpayPayment(paymentId);
  verifyPaymentData(record.razorpayOrderId, payment as never);
  return confirmPayment(record.razorpayOrderId, paymentId);
}

export async function confirmPayment(orderId: string, paymentId: string) {
  const paymentInfo = await fetchRazorpayPayment(paymentId);
  verifyPaymentData(orderId, paymentInfo as never);
  const payment = await prisma.payment.findUnique({ where: { razorpayOrderId: orderId }, include: { reservation: true } });
  if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment order not found');
  if (payment.amountInPaise !== paymentInfo.amount || payment.currency !== paymentInfo.currency) throw new AppError(400, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount or currency is invalid');
  const result = await withTransactionRetry(async tx => {
    const base = await tx.reservation.findUniqueOrThrow({ where: { id: payment.reservationId }, select: { userId: true, seatId: true } });
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${base.userId}::uuid FOR UPDATE`);
    const active = await tx.reservation.findMany({ where: { userId: base.userId, status: 'ACTIVE' }, select: { id: true, seatId: true } });
    const seatIds = [...new Set([base.seatId, ...active.map(r => r.seatId)])].sort((a, b) => a - b);
    const seats = await tx.$queryRaw<Array<{ id: number; status: string; reservedById: string | null; expiresAt: Date | null; dbNow: Date }>>(Prisma.sql`SELECT id, status, "reservedById", "expiresAt", clock_timestamp() AS "dbNow" FROM "Seat" WHERE id = ANY(${seatIds}::int[]) ORDER BY id FOR UPDATE`);
    const [lockedRes] = await tx.$queryRaw<Array<{ id: string; status: string }>>(Prisma.sql`SELECT id, status FROM "Reservation" WHERE id = ${payment.reservationId}::uuid FOR UPDATE`);
    const lockedPayment = await tx.$queryRaw<Array<{ status: string; razorpayPaymentId: string | null }>>(Prisma.sql`SELECT status, "razorpayPaymentId" FROM "Payment" WHERE id = ${payment.id}::uuid FOR UPDATE`);
    const p = lockedPayment[0];
    const existingTicket = await tx.ticket.findUnique({ where: { reservationId: payment.reservationId }, include: { seat: true } });
    if (p.status === 'REFUND_PENDING' || p.status === 'REFUNDED') return { kind: p.status, ticket: null };
    if (existingTicket && p.razorpayPaymentId === paymentId) return { kind: 'TICKET', ticket: existingTicket };
    if (p.razorpayPaymentId && p.razorpayPaymentId !== paymentId) return { kind: 'EXTRA_PAYMENT', ticket: null };
    const now = seats[0]?.dbNow ?? new Date();
    const target = seats.find(s => s.id === base.seatId)!;
    const otherTicket = await tx.ticket.findUnique({ where: { userId: base.userId } });
    const available = target.status === 'AVAILABLE' || target.status === 'RESERVED' && (!target.expiresAt || target.expiresAt <= now) || target.status === 'RESERVED' && target.reservedById === base.userId;
    if (!otherTicket && available) {
      await tx.reservation.updateMany({ where: { id: { in: active.map(r => r.id).filter(id => id !== payment.reservationId) } }, data: { status: 'CANCELLED' } });
      await tx.seat.updateMany({ where: { id: { in: active.map(r => r.seatId).filter(id => id !== base.seatId) }, reservedById: base.userId, status: 'RESERVED' }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
      await tx.seat.update({ where: { id: base.seatId }, data: { status: 'BOOKED', reservedById: null, expiresAt: null } });
      await tx.reservation.update({ where: { id: payment.reservationId }, data: { status: 'CONFIRMED' } });
      await tx.payment.update({ where: { id: payment.id }, data: { status: 'CAPTURED', razorpayPaymentId: paymentId, capturedAt: new Date() } });
      const ticket = await tx.ticket.create({ data: { userId: base.userId, seatId: base.seatId, reservationId: payment.reservationId, qrToken: crypto.randomUUID() }, include: { seat: true } });
      return { kind: 'TICKET', ticket };
    }
    await tx.payment.update({ where: { id: payment.id }, data: { status: 'REFUND_PENDING', razorpayPaymentId: paymentId, capturedAt: new Date(), failureReason: otherTicket ? 'USER_ALREADY_HAS_TICKET' : 'SEAT_UNAVAILABLE' } });
    return { kind: 'REFUND_PENDING', ticket: null };
  });
  if (result.kind === 'REFUND_PENDING') await processRefund(payment.id, paymentId, payment.amountInPaise);
  if (result.kind === 'EXTRA_PAYMENT') await refundExtraPayment(paymentId, payment.amountInPaise);
  return result;
}

export async function processRefund(paymentDbId: string, razorpayPaymentId?: string, amount?: number) {
  const record = await prisma.payment.findUnique({ where: { id: paymentDbId } });
  if (!record || record.status !== 'REFUND_PENDING') return record;
  const paymentId = razorpayPaymentId ?? record.razorpayPaymentId;
  if (!paymentId) return record;
  const known = await fetchRazorpayRefunds(paymentId);
  const refunds = (known as { items?: Array<{ id: string; amount: number; status: string }> }).items ?? [];
  let refund = refunds.find(r => r.amount === (amount ?? record.amountInPaise));
  if (!refund) refund = await createRazorpayRefund(paymentId, amount ?? record.amountInPaise) as { id: string; amount: number; status: string };
  return prisma.payment.update({ where: { id: record.id }, data: { status: refund.status === 'processed' ? 'REFUNDED' : 'REFUND_PENDING', razorpayRefundId: refund.id } });
}

async function refundExtraPayment(paymentId: string, amount: number) {
  const known = await fetchRazorpayRefunds(paymentId) as { items?: Array<{ id: string; amount: number }> };
  const refund = (known.items ?? []).find(r => r.amount === amount);
  if (!refund) await createRazorpayRefund(paymentId, amount);
}

export async function reconcileCreatedPayments() {
  const now = new Date();
  const candidates = await prisma.payment.findMany({ where: { status: 'CREATED', createdAt: { lt: new Date(now.getTime() - 60_000), gt: new Date(now.getTime() - 24 * 60 * 60_000) } }, take: 100 });
  for (const payment of candidates) {
    try {
      const response = await fetchRazorpayOrderPayments(payment.razorpayOrderId) as { items?: Array<{ id: string; status: string }> };
      for (const p of response.items ?? []) if (p.status === 'captured') await confirmPayment(payment.razorpayOrderId, p.id);
    } catch (error) { console.error('payment reconciliation failed', payment.id, error instanceof Error ? error.message : 'unknown'); }
  }
}

export async function retryRefunds() {
  const pending = await prisma.payment.findMany({ where: { status: 'REFUND_PENDING' }, take: 100 });
  for (const payment of pending) try { await processRefund(payment.id); } catch (error) { console.error('refund retry failed', payment.id, error instanceof Error ? error.message : 'unknown'); }
}
