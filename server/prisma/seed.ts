import bcrypt from 'bcrypt';
import { env } from '../src/config/env.js';
import { prisma } from '../src/lib/prisma.js';

async function main() {
  for (const row of 'ABCDEFGHIJ') for (let number = 1; number <= 10; number++) {
    await prisma.seat.upsert({ where: { row_number: { row, number } }, create: { row, number, priceInPaise: 19900 }, update: { priceInPaise: 19900 } });
  }
  for (const [email, password, name, role] of [
    [env.SEED_ORGANIZER_EMAIL, env.SEED_ORGANIZER_PASSWORD, 'Summit Organizer', 'ORGANIZER'],
    [env.SEED_ATTENDEE_EMAIL, env.SEED_ATTENDEE_PASSWORD, 'Demo Attendee', 'ATTENDEE'],
  ] as const) {
    const passwordHash = await bcrypt.hash(password, 12);
    await prisma.user.upsert({ where: { email: email.toLowerCase() }, create: { email: email.toLowerCase(), name, role, passwordHash }, update: { name, role, passwordHash } });
  }
}
main().finally(() => prisma.$disconnect());
