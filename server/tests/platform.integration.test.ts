import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { reserveSeat } from '../src/services/reservation.js';
import { app } from '../src/app.js';

const userIds: string[] = [];
const testSeatIds: number[] = [];
async function addUser(role: 'ATTENDEE' | 'ORGANIZER' = 'ATTENDEE') {
  const id = randomUUID();
  const user = await prisma.user.create({ data: { id, name: `Test ${id.slice(0, 8)}`, email: `${id}@example.invalid`, passwordHash: 'test-only', role } });
  userIds.push(id); return user;
}
async function availableSeats(count: number) {
  const seats = await prisma.seat.findMany({ where: { status: 'AVAILABLE' }, orderBy: { id: 'asc' }, take: count });
  if (seats.length < count) throw new Error(`Need ${count} available seats in the dedicated test database`);
  testSeatIds.push(...seats.map(s => s.id));
  return seats;
}
function token(user: { id: string }) { return jwt.sign({}, env.JWT_SECRET, { subject: user.id, expiresIn: '12h' }); }

beforeEach(() => { userIds.length = 0; testSeatIds.length = 0; });
afterEach(async () => {
  if (userIds.length) {
    await prisma.scanLog.deleteMany({ where: { OR: [{ scannedById: { in: userIds } }, { ticket: { userId: { in: userIds } } }] } });
    await prisma.ticket.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.payment.deleteMany({ where: { reservation: { userId: { in: userIds } } } });
    await prisma.reservation.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.seat.updateMany({ where: { id: { in: testSeatIds } }, data: { status: 'AVAILABLE', reservedById: null, expiresAt: null } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
});

describe('PostgreSQL booking and check-in invariants (dedicated database only)', () => {
  it('T1: grants one of five simultaneous requests for the same last seat', async () => {
    const room = await availableSeats(100); await prisma.seat.updateMany({ where: { id: { in: room.slice(0, 99).map(s => s.id) } }, data: { status: 'BOOKED' } }); const seat = room[99]; const users = await Promise.all(Array.from({ length: 5 }, () => addUser()));
    const results = await Promise.allSettled(users.map(user => reserveSeat(user.id, seat.id)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(4);
    expect(results.filter(r => r.status === 'rejected').every(r => r.status === 'rejected' && r.reason?.status === 409)).toBe(true);
    expect(await prisma.reservation.count({ where: { seatId: seat.id, status: 'ACTIVE' } })).toBe(1);
  });

  it('T2: handles 200 simultaneous requests over 100 seats without duplicate holds or server errors', async () => {
    const seats = await availableSeats(100); const users = [];
    for (let i = 0; i < 200; i++) users.push(await addUser());
    const results = await Promise.allSettled(users.map((user, i) => reserveSeat(user.id, seats[i % seats.length].id)));
    const failures = results.filter(r => r.status === 'rejected').map(r => r.status === 'rejected' ? { status: r.reason?.status, code: r.reason?.code, message: r.reason?.message } : undefined);
    expect(failures.every(r => [409, 503].includes(r?.status ?? 0))).toBe(true);
    const holds = await prisma.reservation.groupBy({ by: ['seatId'], where: { seatId: { in: seats.map(s => s.id) }, status: 'ACTIVE' }, _count: { _all: true } });
    expect(holds.length).toBeLessThanOrEqual(100);
    expect(holds.every(row => row._count._all === 1)).toBe(true);
  }, 60_000);

  it('T3: allows at most one of two simultaneous holds by the same user', async () => {
    const [first, second] = await availableSeats(2); const user = await addUser();
    const results = await Promise.allSettled([reserveSeat(user.id, first.id), reserveSeat(user.id, second.id)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected').every(r => r.status === 'rejected' && r.reason?.status === 409)).toBe(true);
    expect(await prisma.reservation.count({ where: { userId: user.id, status: 'ACTIVE' } })).toBe(1);
  });

  it('T4: an expired hold can be replaced when cron has not run', async () => {
    const [seat] = await availableSeats(1); const first = await addUser(); const second = await addUser();
    const hold = await reserveSeat(first.id, seat.id);
    await prisma.$executeRaw`UPDATE "Reservation" SET "expiresAt" = TIMESTAMPTZ '2000-01-01 00:00:00+00' WHERE id = ${hold.id}::uuid`;
    await prisma.$executeRaw`UPDATE "Seat" SET "expiresAt" = TIMESTAMPTZ '2000-01-01 00:00:00+00' WHERE id = ${seat.id}`;
    const next = await reserveSeat(second.id, seat.id);
    expect(next.userId).toBe(second.id);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } })).status).toBe('EXPIRED');
  });

  it('T12: admits only one of two simultaneous scans and logs both', async () => {
    const [seat] = await availableSeats(1); const attendee = await addUser(); const organizer = await addUser('ORGANIZER');
    const reservation = await prisma.reservation.create({ data: { userId: attendee.id, seatId: seat.id, status: 'CONFIRMED', expiresAt: new Date() } });
    await prisma.seat.update({ where: { id: seat.id }, data: { status: 'BOOKED', expiresAt: null } });
    const ticket = await prisma.ticket.create({ data: { userId: attendee.id, seatId: seat.id, reservationId: reservation.id } });
    const auth = { Authorization: `Bearer ${token(organizer)}` };
    const me = await request(app).get('/api/auth/me').set(auth);
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.user.role, JSON.stringify(me.body)).toBe('ORGANIZER');
    const results = await Promise.all([request(app).post('/api/organizer/checkin').set(auth).send({ qrToken: ticket.qrToken }), request(app).post('/api/organizer/checkin').set(auth).send({ qrToken: ticket.qrToken })]);
    expect(results.map(r => r.status).sort(), JSON.stringify(results.map(r => r.body))).toEqual([200, 409]);
    expect(await prisma.scanLog.count({ where: { ticketId: ticket.id } })).toBe(2);
  });

  it('T13: rejects an attendee from organizer endpoints', async () => {
    const attendee = await addUser();
    const response = await request(app).get('/api/organizer/metrics').set('Authorization', `Bearer ${token(attendee)}`);
    expect(response.status).toBe(403);
  });
});
