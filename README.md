# AI & Cloud Summit Ticketing Platform

A full stack ticketing application for a 100 seat college workshop. PostgreSQL is the source of truth for seat availability, reservations, payment status, ticket issuance, and entry scans.

## Stack

- **Client:** React, Vite, TypeScript, Tailwind CSS, React Router, Axios, Razorpay Checkout, QRCode, html5-qrcode.
- **Server:** Node.js, Express, TypeScript, Zod, bcrypt, JWT, Razorpay, node-cron, Helmet, express-rate-limit.
- **Database:** PostgreSQL and Prisma 6. Prisma 7 is intentionally not used.
- **Tests:** Vitest and an integration test that requires a dedicated PostgreSQL test database.

## Local setup

Requirements: Node.js LTS, npm, and PostgreSQL. This workspace is configured for the Neon project's `production` branch. `server/.env` is local and ignored by Git; on a fresh clone, set `DATABASE_URL` and `TEST_DATABASE_URL` to your Neon URLs. Keep tests on a separate database.

1. Copy `server/.env.example` to `server/.env`. Set `JWT_SECRET` to a unique random value of at least 32 characters and enter Razorpay **Test Mode** credentials and a webhook secret. Never commit `.env`.

2. Copy `client/.env.example` to `client/.env`. The default API URL works with the local server.

3. Install packages and set up the application database:

   ```sh
   cd server
   npm ci
   npm run db:generate
   npm run db:migrate
   npm run db:seed
   ```

4. Start the API and client in separate terminals:

   ```sh
   cd server && npm run dev
   cd client && npm ci && npm run dev
   ```

   Open `http://localhost:5173`. API health is available at `http://localhost:4000/api/health`.

The seed creates 100 seats (A1–J10), an organizer, and an attendee. Default demo emails and passwords are in the seed variables in `server/.env.example`; change them before sharing a deployment. The seed updates those two demo accounts and seat prices but does not reset booked or reserved seats.

## Razorpay test flow

Configure Test Mode credentials in the server environment. Enable automatic capture. Configure a webhook at `/api/webhooks/razorpay` for all three events: `payment.captured`, `order.paid`, and `payment.failed`, using the same new secret in `RAZORPAY_WEBHOOK_SECRET`. A screenshot supplied during setup had `order.paid` unchecked and showed a webhook secret; rotate that secret before use. For local webhook testing, expose the API using a trusted HTTPS tunnel. When deployed, set the webhook URL to the API host plus `/api/webhooks/razorpay` (the database host is not the webhook host). Use Razorpay's test credentials from its [official documentation](https://razorpay.com/docs/).

Checkout verification checks the HMAC signature and fetches the payment from Razorpay. Webhooks validate the signature over the raw request bytes. Reconciliation runs on startup and every minute to find captured payments if a webhook was missed. A captured payment that can no longer receive a seat is marked for a full refund and retried.

## Tests and checks

Use the separate `summit_ticketing_test` database for integration tests. Set `TEST_DATABASE_URL` in `server/.env`; it must never point to the application database. Migrate and seed this database before running tests. `npm test` reads `TEST_DATABASE_URL` automatically.

```sh
cd server
# Set DATABASE_URL to the test database URL from server/.env in this terminal.
npm run db:migrate
npm run db:seed
npm test
npm run typecheck
npm run build
cd ../client
npm run typecheck
npm run build
```

The Neon test database for this project is already migrated and seeded. The suite has 14 PostgreSQL integration tests; all 14 pass against Neon, including 200 concurrent reservation attempts. Test setup creates and cleans test users and seats, so never point it at the application database.

## Deployment

- **Live website:** [https://ticketing-booking-platform.vercel.app/](https://ticketing-booking-platform.vercel.app/)
- **API service:** [https://ticketbooking-conb.onrender.com](https://ticketbooking-conb.onrender.com)
- **Razorpay webhook endpoint:** [https://ticketbooking-conb.onrender.com/api/webhooks/razorpay](https://ticketbooking-conb.onrender.com/api/webhooks/razorpay). Configure this URL in Razorpay and enable `payment.captured`, `order.paid`, and `payment.failed`.
- The API is hosted on Render's free service and may need to wake up after inactivity. **The ticket page can take about 30–40 seconds to load** while the service starts. If it is still loading, wait briefly and refresh once.
- The client is a Vercel deployment. Keep the server `CLIENT_URL` set to the live Vercel origin and the client `VITE_API_URL` set to the API's `/api` URL.
- Add a client rewrite from `/*` to `/index.html` for React Router routes.
- Use HTTPS, especially for camera check-in.
- Run `npm run db:migrate` as the deployment migration step. Production must use `prisma migrate deploy`, never `prisma db push`.
- Choose a PostgreSQL plan with enough connection capacity and retention. Wake a sleeping service before booking/check-in. Lazy expiry and reconciliation help recover when a free service sleeps, but scheduled jobs do not run while it is stopped.
- Use a production-only JWT secret and Razorpay Test Mode until the whole flow has been verified. This project is configured for test payments and is not ready for live payments.

## Design decisions and tradeoffs

- **Database locks protect scarce seats.** Reservation transactions lock the user first, then seat rows in ID order, then reservation/payment rows. Partial unique indexes also enforce at most one active hold per user and seat. The client never controls seat price or availability.
- **Availability is calculated lazily.** A hold whose expiration has passed is shown as available and can be replaced even if the expiry job was asleep. The scheduled job cleans old rows and is not required for correctness.
- **Payment confirmation has multiple paths.** Checkout verification, signed webhooks, and reconciliation call the same confirmation service. Database uniqueness and transactions make ticket creation idempotent. Refund work happens after the booking transaction.
- **One seat per user is enforced by a unique ticket user ID and transaction lock.** Signup never accepts a role. Protected requests reload the account role from the database.
- **JWT is stored in localStorage** to support the cross-domain static client/API deployment in the SDD. This has an XSS exposure tradeoff; a same-site cookie design would require a different deployment and CSRF protections.
- **QR tokens contain no attendee details.** The organizer screen reveals the matched holder and seat after a scan. The atomic conditional update means concurrent scans can admit only one scan.

## Known limitations and SDD decisions

- The event date and venue were not provided in the SDD. The event endpoint currently labels the date as “To be announced” and the venue as the college campus; supply real event details before public launch.
- Razorpay does not provide a general idempotency key for order creation in the exact schema supplied. The application stores one order per reservation and returns the stored order if simultaneous inserts race, but two simultaneous external create calls can leave an unused Razorpay order. Strictly guaranteeing one external order would require an order-creation lease/idempotency field or a provider-supported idempotency mechanism, which the supplied schema does not include.
- The supplied `Payment` model can store only one captured payment and one refund ID per reservation. If Razorpay reports a second captured payment on the same order, the service checks existing refunds and refunds the extra capture, but the schema cannot persist an audit row for that extra refund. A separate payment-attempt/refund model would fully represent that case.
- Exact-once outcomes across PostgreSQL and Razorpay are not a distributed transaction. The implementation uses durable payment states, provider lookup, unique ticket constraints, webhook retries, reconciliation, and refund retries to converge; an operator should review failed refund retries.
- The API returns illustrative event details until date, venue, and event copy are supplied. Email delivery and user-initiated refunds are outside the SDD scope.

## Demo logins

The local demo account defaults are:

| Role | Email | Password |
| --- | --- | --- |
| Organizer | `organizer@example.com` | `ChangeMeOrganizer123!` |
| Attendee | `attendee@example.com` | `ChangeMeAttendee123!` |

They come from `SEED_*` in `server/.env` and are for local demos only. Change them before deployment; never reuse these defaults as production credentials.

## Deployment status

The application is live at the URLs listed above. The API may take 30–40 seconds to wake after inactivity, which can delay loading tickets.

## Project walkthrough

See [Interview Guide](outputs/Interview-Guide.md) for the architecture, important flows, concurrency reasoning, limitations, and practice interview questions.

