# EcoTrack Server

Backend API for **EcoTrack**, a smart waste collection, recycling, and sustainability management platform supporting Customer, Operator, and Admin workflows.

## Tech Stack

- **Runtime & Framework**: Node.js, Express 5
- **Database**: MongoDB (official `mongodb` Node.js driver)
- **Authentication & RBAC**: Better Auth (email/password, Google OAuth, JWT/JWKS)
- **Payments**: Stripe Checkout & signed webhooks (`stripe`)
- **AI Assistant**: Google Gemini (`@google/genai`)
- **Media Storage**: Cloudinary (`cloudinary`, `multer`)
- **Deployment**: Vercel (`@vercel/node`)

## Setup Instructions

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment variables**:
   Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```

3. **Run the development server**:
   ```bash
   node index.js
   ```
   The server listens on `process.env.PORT || 5000` and exposes `GET /api/health`.

4. **Bootstrap an initial Admin account (local CLI)**:
   ```bash
   node scripts/create-admin.js
   ```

## Environment Variables

Required variable names (documented in `.env.example`):

- `PORT` — Server port (defaults to `5000` locally)
- `MONGODB_URI` — MongoDB connection string (`ecotrack` database)
- `BETTER_AUTH_SECRET` — Secret key used by Better Auth
- `BETTER_AUTH_URL` — Public base URL of the backend server
- `CLIENT_URL` — Comma-separated allowed frontend origin(s) for CORS and Better Auth trusted origins
- `GOOGLE_CLIENT_ID` — Google OAuth client ID
- `GOOGLE_CLIENT_SECRET` — Google OAuth client secret
- `STRIPE_SECRET_KEY` — Stripe test-mode secret key
- `STRIPE_WEBHOOK_SECRET` — Stripe webhook signing secret
- `GEMINI_API_KEY` — Google Gemini API key
- `CLOUDINARY_CLOUD_NAME` — Cloudinary cloud name
- `CLOUDINARY_API_KEY` — Cloudinary API key
- `CLOUDINARY_API_SECRET` — Cloudinary API secret

## API Overview

- **Health**: `GET /api/health`
- **Authentication (Better Auth)**: `/api/auth/*` (email/password sign-up & sign-in, Google OAuth, session, JWT token & JWKS)
- **Profile**: `GET /api/profile`, `PATCH /api/profile`, `PATCH /api/profile/image`, `POST /api/profile/image`
- **Public Catalog**: `GET /api/categories`, `GET /api/areas`, `GET /api/services`
- **Customer Collections & Recycling**: `POST /api/collections`, `GET /api/collections/my`, `GET /api/collections/my/stats`, `GET /api/collections/my/:id`, `GET /api/collections/my/:id/recycling`, `PATCH /api/collections/my/:id/cancel`
- **Operator Operations**: `GET /api/operator/collections/stats`, `GET /api/operator/collections`, `GET /api/operator/collections/:id`, `PATCH /api/operator/collections/:id/schedule`, `PATCH /api/operator/collections/:id/record`, `GET /api/operator/recycling`, `PATCH /api/operator/recycling/:requestId`
- **Admin Management**:
  - Categories: `GET /api/categories/admin`, `POST /api/categories`, `PATCH /api/categories/:id`, `DELETE /api/categories/:id`
  - Service Areas: `GET /api/areas/admin`, `POST /api/areas`, `PATCH /api/areas/:id`, `DELETE /api/areas/:id`
  - Services: `GET /api/services/admin`, `POST /api/services`, `PATCH /api/services/:id`, `DELETE /api/services/:id`
  - Collections & Recycling: `GET /api/admin/collections`, `GET /api/admin/collections/:id`, `PATCH /api/admin/collections/:id/status`, `PATCH /api/admin/collections/:id/assign`, `GET /api/admin/recycling`, `PATCH /api/admin/recycling/:requestId`
  - Operators & Dashboard: `GET /api/admin/operators`, `POST /api/admin/operators`, `PATCH /api/admin/operators/:id/status`, `GET /api/admin/dashboard/stats`
- **Payments (Stripe)**: `POST /api/payments/create-checkout-session`, `GET /api/payments/my`, `POST /api/payments/webhook`
- **Notifications**: `GET /api/notifications`, `GET /api/notifications/unread-count`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`
- **Chatbot & Uploads**: `POST /api/chatbot`, `POST /api/uploads/image`

## Deployment

The server is configured for Vercel Serverless Functions via `vercel.json` routing all requests to `index.js`:

- Set all required environment variables in the Vercel project settings (using production frontend/backend URLs for `CLIENT_URL` and `BETTER_AUTH_URL`, never `localhost`).
- Configure the Stripe webhook endpoint to `POST <BETTER_AUTH_URL>/api/payments/webhook` listening for `checkout.session.completed`.
- Configure Google OAuth authorized redirect URI to `<BETTER_AUTH_URL>/api/auth/callback/google`.
