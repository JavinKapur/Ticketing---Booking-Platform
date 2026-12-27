# AI & Cloud Summit Ticketing Platform: Interview Guide

This guide explains the implementation in the repository and gives you a concise way to present it in a software engineering interview. The system is a 100-seat workshop ticketing app with one seat per attendee, five-minute holds, Razorpay payments, QR tickets, and organizer check-in.

## 1. Thirty-second project summary

“I built a full-stack ticketing platform for a 100-seat campus workshop. The key engineering problem was preventing overselling while many people reserve at once, then keeping ticket issuance correct when payment callbacks are delayed or repeated. PostgreSQL is the source of truth: reservations use row locks and partial unique indexes, while payment verification, webhooks, and reconciliation share an idempotent confirmation service. The React client provides seat selection, checkout, QR tickets, and an organizer scanner.”

## 2. Architecture at a glance

| Area | Implementation | Why it matters |
| --- | --- | --- |
| Browser app | React + TypeScript + Vite + Tailwind | Mobile-friendly seat selection and role-based attendee/organizer screens |
| HTTP API | Express + Zod | Typed route code, input validation, consistent JSON errors |
| Identity | bcrypt + JWT | Password hashing and server-checked role claims |
| Persistent state | PostgreSQL + Prisma 6 | Transactions, row locks, unique constraints, and durable recovery state |
| Payment provider | Razorpay Test Mode | Checkout, signed callbacks, provider-side payment lookup, and refunds |
| Background work | node-cron | Expired hold cleanup, payment reconciliation, refund retries |
| Entry | Random QR token + atomic update | One successful check-in even when two scans race |

The app is split into `client/` and `server/`. Core database shape is in [`server/prisma/schema.prisma`](../server/prisma/schema.prisma). The initial database migration is [`server/prisma/migrations/20261227000000_initial/migration.sql`](../server/prisma/migrations/20261227000000_initial/migration.sql).

## 3. The invariants to remember

1. A seat has at most one ticket. `Ticket.seatId` is unique, and a database transaction makes the booking decision.
2. A user has at most one ticket and one active hold. `Ticket.userId` and a partial unique index on active reservations enforce this.
3. A captured payment converges to a ticket or refund. The common confirmation function books the ticket if it can; otherwise it writes `REFUND_PENDING`, and a retrying job asks Razorpay for the refund.
4. A ticket admits only one person. The check-in update is conditional on `checkedIn = false`; it is not a separate read then write.

Database constraints are the last line of defense. UI state and cron jobs never decide whether a seat is truly available.

## 4. Important flows

### Seat reservation

1. The attendee submits a seat ID. The server validates it and starts a PostgreSQL `READ COMMITTED` transaction.
2. It locks the user first. This serializes two requests from the same attendee and checks for an existing ticket.
3. It locks the existing held seat and requested seat in ascending ID order. A stable lock order reduces deadlocks.
4. It compares hold expiry against the database clock. A live hold cannot be stolen; an expired hold is released and can be replaced.
5. It creates a five-minute reservation and changes the seat to `RESERVED` in that same transaction.
6. A partial unique index prevents more than one active reservation on a seat or for a user, even if another code path is introduced later.

Relevant code: [`reservation.ts`](../server/src/services/reservation.ts), the `Reservation` model and SQL indexes.

### Payment and ticket issuance

1. The API creates a Razorpay order using the seat price read from PostgreSQL. The browser never supplies an amount.
2. Checkout returns an order ID, payment ID, and signature. The server checks the HMAC with a constant-time comparison, then fetches the provider payment to confirm capture, amount, currency, and order ownership.
3. The webhook validates the signature over the exact raw bytes. Payment verification, webhook events, and reconciliation call `confirmPayment`.
4. `confirmPayment` locks user, seat rows in order, reservation, and payment. If the user and seat are still eligible, the same transaction books the seat and creates one ticket with a fresh random QR token.
5. If a late capture cannot receive a ticket, the payment becomes `REFUND_PENDING`. Refund processing checks Razorpay for an existing refund before making a new one.

Relevant code: [`payment.ts`](../server/src/services/payment.ts), [`webhooks.ts`](../server/src/routes/webhooks.ts), and [`scheduler.ts`](../server/src/jobs/scheduler.ts).

### QR check-in

The QR only contains the opaque random token. The organizer endpoint uses one atomic `updateMany` with `checkedIn: false`. One concurrent request updates a row and admits the holder; the other sees zero updated rows and gets an “already used” response. Every scan attempt is recorded in `ScanLog`.

Relevant code: [`organizer.ts`](../server/src/routes/organizer.ts) and [`QrScanner.tsx`](../client/src/components/QrScanner.tsx).

## 5. Why these choices

- **PostgreSQL row locks instead of a process mutex:** a mutex protects only one Node process. PostgreSQL locks coordinate multiple API instances and survive restarts.
- **Partial unique indexes in addition to transactions:** application logic explains the intended flow; database indexes make duplicate live holds impossible if another process races or a bug bypasses the service.
- **`clock_timestamp()` for expiration:** PostgreSQL `now()` is fixed at the start of a transaction. A transaction can wait for a lock, so a transaction-start timestamp may be stale when it finally makes an expiry decision.
- **No Razorpay call in a database transaction:** network calls can be slow and hold database locks open. The DB stores durable state first, then provider operations happen outside that booking transaction.
- **One confirmation service:** duplicate and reordered payment signals should not implement different booking rules. Verification, webhook, and reconciliation converge on the same code.
- **Lazy expiry plus scheduled cleanup:** seat reads and reservation attempts treat expired holds as available, so correctness does not depend on cron running. Cron cleans up old state and supports recovery work.
- **JWT in localStorage:** simple for a cross-domain static client and API, but exposed to script injection. An HttpOnly same-site cookie design would reduce token theft risk and would need CSRF protection and deployment changes.
- **Opaque QR token:** personal data stays on the server. Staff see the matching holder after scanning and can ask for ID when resolving a screenshot dispute.

## 6. API map

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` | Account and session |
| `GET /api/event`, `GET /api/seats` | Public event data and effective availability |
| `POST /api/reservations`, `GET /api/reservations/me`, `DELETE /api/reservations/:id` | Hold lifecycle |
| `POST /api/payments/order`, `POST /api/payments/verify`, `GET /api/payments/:orderId` | Checkout, signed confirmation, and owner payment status polling |
| `POST /api/webhooks/razorpay` | Signed server-to-server payment events |
| `GET /api/tickets/me` | Attendee ticket/QR |
| `GET /api/organizer/metrics`, `/attendees`, `/transactions` | Organizer reports |
| `POST /api/organizer/checkin` | Atomic entry scan |
| `GET /api/health` | API and database liveness |

All API errors use `{ "error": { "code": "...", "message": "..." } }`.

## 7. Security points to discuss

- Signup cannot choose a role. The server loads the user and role from PostgreSQL on protected requests.
- Passwords are hashed with bcrypt cost 12. Passwords, JWTs, QR tokens, and secrets are not intentionally logged.
- Emails are trimmed and lowercased; login errors are generic.
- Zod validates request bodies. Helmet, a single-origin CORS policy, and rate limits are configured.
- Checkout signatures and webhook signatures use HMAC SHA-256 with length-checked `timingSafeEqual` comparisons.
- Organizer attendees responses omit QR tokens. A QR itself is a random UUID, not attendee details.
- HTTPS is required for browser camera access in deployed environments.

## 8. How to run and demonstrate

1. Start local PostgreSQL with `docker compose up -d postgres`.
2. Copy both `.env.example` files to `.env`. Set a random 32+ character JWT secret and Razorpay Test Mode credentials.
3. In `server/`, run `npm ci`, `npm run db:generate`, `npm run db:migrate`, and `npm run db:seed`.
4. In one terminal run `npm run dev` from `server/`; in another run `npm ci` and `npm run dev` from `client/`.
5. Create an attendee, reserve an available seat, finish a Razorpay test payment, and show the QR in My Tickets.
6. Sign in with the organizer seed account, search the attendee table, scan the QR, then scan it again to show duplicate prevention.
7. To demonstrate missed webhook recovery, use test data and reconciliation; do not manually alter production rows.

The organizer and attendee demo credentials come from `SEED_*` in `server/.env.example`. Change them before deployment.

## 9. Interview questions with answer outlines

### How do you prevent two users from buying the final seat?

“The reserve operation is a PostgreSQL transaction. It locks the user and target seat, checks current state using the database clock, then changes seat and reservation together. A partial unique index on active reservations by seat is an additional invariant. A request losing the race gets a 409 instead of creating a second hold.”

### Why not store seat availability in Redis or memory?

“The database already owns the durable booking state. A cache or per-process lock can disagree across instances or after restarts. We can add a cache for display later, but every reservation decision still has to be validated transactionally in PostgreSQL.”

### What happens if the attendee pays after the hold expires?

“We inspect the seat in the same transaction that confirms the capture. If it is still free, we honor the payment and issue the ticket. If another attendee has it or this attendee already has a ticket, we persist a refund-pending state and let the refund worker retry.”

### How do you make webhooks safe to retry?

“We verify the raw-body signature, store the provider event ID, and only skip an event after `processedAt` has been set. The payment confirmation path is shared with checkout verification and reconciliation, and ticket uniqueness plus row locks make repeated signals converge to one ticket.”

### What if webhook and browser verification arrive at the same time?

“Both enter `confirmPayment`. They lock the same user, seat, reservation, and payment rows in the documented order. The first creates the ticket. The second sees the stored payment ID and returns the existing ticket.”

### How do you avoid a double entry at the gate?

“The check-in is a conditional database update that matches only `checkedIn = false`. It does not read the state and later write it. With two simultaneous scans, only one update affects the row; every attempt is logged.”

### Why use `clock_timestamp()`?

“In PostgreSQL, `now()` is the timestamp at transaction start. After waiting for a row lock it may no longer represent the current time. `clock_timestamp()` gives the actual decision-time value, which matters around hold expiry.”

### Is exactly-once payment processing guaranteed?

“No distributed transaction spans PostgreSQL and Razorpay. The system is designed for idempotent processing and eventual convergence: it records states, fetches provider truth, deduplicates events, reconciles missed callbacks, and retries refunds. I would describe this as reliable at-least-once processing with idempotent effects, not literal exactly-once delivery.”

### What is the largest known limitation?

“The exact SDD schema has one Payment row per reservation and no order-creation lease or external payment-attempt table. Simultaneous API requests can create two external Razorpay orders before the unique database insert selects the winner. The stored order is stable, but an unused provider order can remain. A future schema would add a durable payment attempt/creation state and audit rows for multiple captures and refunds.”

### What would you improve before production?

“I would complete and run the full T1–T13 integration suite against PostgreSQL, verify Razorpay Test Mode with real signed webhooks and refund retries, add operator alerts and refund dashboards, provide a real event date/venue, review the database pool limits, and move to secure cookie sessions if deployment can support same-site cookies.”

## 10. SDD coverage and verification status

The implementation includes the SDD's authentication, event/seats, reservations, payments, webhooks, tickets, organizer reports and check-in, lazy expiry, reconciliation, refund retries, and frontend routes. PostgreSQL integration tests cover T1–T13 across `platform.integration.test.ts` and `payment.integration.test.ts`: reservation races, cron-off expiry, payment confirmation/recovery/refund, signature and amount rejection, duplicate scans, and role enforcement.

Both applications pass TypeScript checks and production builds. Prisma validates the schema. All 14 integration tests pass against the dedicated Neon `summit_ticketing_test` database.
