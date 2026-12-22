# RedPulse – Blood Donation Platform (Server)

Backend REST API for the **RedPulse** Blood Donation & Donor Management Platform built with Node.js, Express, MongoDB Atlas, Better Auth (Email/Password & Google OAuth), and Stripe.

## Key Features
- **Better Auth Integration (`better-auth` + MongoDB Adapter + Bearer & OTT)**: Unified Email/Password and Google OAuth authentication mounted on `/api/auth/*`, supporting cookie sessions as well as cross-origin Bearer tokens.
- **Role-Based Access Control (`admin`, `donor`, `volunteer`)**: Enforces Better Auth session verification, fresh user role/status hydration (`active` / `blocked`), and role-scoped authorization across endpoints.
- **Donation Request Lifecycle**: Supports creating requests (`active` users only), public pending listing with pagination, donor claim (`pending` → `inprogress`), completion/cancellation (`done` / `canceled`), editing, and deletion.
- **Public Donor Geo Search**: Filters active donors with valid blood groups by blood group (`A+` through `O-`), Bangladesh district, and upazila.
- **Stripe Funding & Analytics**: Creates and verifies Stripe PaymentIntents, tracks contribution records, and aggregates total funding plus daily/weekly/monthly donation request chart series.
- **Vercel Serverless Ready**: Reuses MongoDB Atlas connections across warm invocations and disables local file fallback in production.

## Packages Used
- `express`, `cors`, `dotenv`, `mongodb`, `better-auth`, `stripe`

## Environment Variables
Create `.env` from `.env.example`:
- `PORT=5001`
- `MONGODB_URI=`
- `DB_NAME=bloodDonationDB`
- `BETTER_AUTH_URL=http://localhost:5001`
- `BETTER_AUTH_SECRET=`
- `GOOGLE_CLIENT_ID=` (Authorized redirect URI: `http://localhost:5001/api/auth/callback/google`)
- `GOOGLE_CLIENT_SECRET=`
- `STRIPE_SECRET_KEY=`
- `CLIENT_URL=http://localhost:5174`
- `ALLOWED_ORIGINS=http://localhost:5174,http://127.0.0.1:5174`

## Scripts
- `npm start` — Run server
- `npm run dev` — Watch mode
- `npm run make-admin -- <email>` — Promote a registered account to Admin in the database
- `npm test` — Run backend integration test suite
