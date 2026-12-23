# RedPulse – Blood Donation Platform (Server)

**Live API URL:** https://blood-donation-server-kappa-six.vercel.app  
**Live Client URL:** https://blood-donation-client-blush-zeta.vercel.app

Backend REST API for the **RedPulse** Blood Donation & Donor Management Platform built with Node.js, Express, MongoDB Atlas, JWT, bcryptjs, and Stripe.

## Key Features
- **JWT & Role-Based Access Control (`admin`, `donor`, `volunteer`)**: Enforces signed JWT verification (`POST /auth/register`, `POST /auth/login`), fresh user role/status hydration (`active` / `blocked`), and role-scoped authorization across endpoints.
- **Donation Request Lifecycle**: Supports creating requests (`active` users only), public pending listing with pagination, donor claim (`pending` → `inprogress`), completion/cancellation (`done` / `canceled`), editing, and deletion.
- **Public Donor Geo Search**: Filters active donors by blood group (`A+` through `O-`), Bangladesh district, and upazila.
- **Stripe Funding & Analytics**: Creates Stripe Hosted Checkout sessions (`POST /funds/create-checkout-session`), verifies payments (`POST /funds/verify-checkout`), tracks contribution records, exposes public homepage summary metrics (`GET /stats/public`), and aggregates daily/weekly/monthly donation request chart series (`GET /stats/overview`).
- **Vercel Serverless Ready**: Reuses MongoDB Atlas connections across warm invocations and disables local file fallback in production.

## Packages Used
- `express`, `cors`, `dotenv`, `mongodb`, `bcryptjs`, `jsonwebtoken`, `stripe`

## Environment Variables
Create `.env` from `.env.example`:
- `PORT=5001`
- `MONGODB_URI=`
- `DB_NAME=bloodDonationDB`
- `JWT_SECRET=`
- `STRIPE_SECRET_KEY=`
- `CLIENT_URL=http://localhost:5174`
- `ALLOWED_ORIGINS=http://localhost:5174,http://127.0.0.1:5174`

## Scripts
- `npm start` — Run server
- `npm run dev` — Watch mode
- `npm run make-admin -- <email>` — Promote a registered account to Admin in the database
- `npm test` — Run backend integration test suite
