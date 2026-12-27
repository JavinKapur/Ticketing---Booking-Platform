import 'dotenv/config';
import { z } from 'zod';

if (process.env.NODE_ENV === 'test') {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/summit_ticketing_test?schema=public';
  process.env.JWT_SECRET ??= 'test-only-secret-change-me-0000000000000000';
  process.env.RAZORPAY_KEY_ID ??= 'rzp_test_placeholder';
  process.env.RAZORPAY_KEY_SECRET ??= 'test-only-razorpay-key';
  process.env.RAZORPAY_WEBHOOK_SECRET ??= 'test-only-webhook-secret';
  process.env.CLIENT_URL ??= 'http://localhost:5173';
}

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),
  CLIENT_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SEED_ORGANIZER_EMAIL: z.string().email().default('organizer@example.com'),
  SEED_ORGANIZER_PASSWORD: z.string().min(8).default('ChangeMeOrganizer123!'),
  SEED_ATTENDEE_EMAIL: z.string().email().default('attendee@example.com'),
  SEED_ATTENDEE_PASSWORD: z.string().min(8).default('ChangeMeAttendee123!'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
export const env = parsed.data;
