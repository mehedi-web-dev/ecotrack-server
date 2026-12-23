# EcoTrack Server

### Smart Waste Collection & Recycling Platform — Backend API

EcoTrack Server is the backend application powering EcoTrack, a smart waste collection and recycling management platform. It provides secure APIs for authentication, collection management, payment processing, recycling operations, notifications, and dashboard analytics.

## Live API

**Production Backend:**  
https://ecotrack-server-nine.vercel.app/

**Frontend Application:**  
https://ecotrack-five-kohl.vercel.app/

## Features

### Authentication & Authorization
- Better Auth authentication.
- JWT-based API authorization.
- Role-based access control.
- Three user roles: Admin, Operator, and Customer.
- Protected API endpoints.
- Resource ownership validation.
- Operator account activation and deactivation.

### Collection Management
- Customer waste collection requests.
- Multiple waste categories per request.
- Service area validation.
- Administrative approval and rejection.
- Operator assignment and reassignment.
- Pickup scheduling.
- Actual waste weight recording.
- Automatic final collection fee calculation.

### Payment Integration
- Stripe Checkout integration.
- Server-side payment verification.
- Secure webhook signature validation.
- Duplicate transaction prevention.
- Payment history management.
- Payment status tracking.

### Recycling Management
- Recyclable waste weight recording.
- Non-recyclable waste weight recording.
- Actual weight validation.
- Recycling processing status management.
- Customer recycling summaries.
- Recycling analytics.

### Dashboard Analytics
- Customer collection statistics.
- Operator collection performance.
- Admin dashboard statistics.
- Category-wise waste distribution.
- Monthly collection trends.
- Payment and revenue analytics.
- Service area statistics.

### Additional Features
- Google Gemini AI recycling assistant.
- Cloudinary image upload integration.
- MongoDB-backed notifications.
- User profile management.
- Phone number validation.
- Secure error handling.

## Technology Stack

| Technology | Purpose |
|---|---|
| Node.js | Backend runtime |
| Express.js | REST API framework |
| MongoDB | Database |
| Better Auth | Authentication |
| JWT | API authorization |
| Stripe | Payment processing |
| Google Gemini | AI assistant |
| Cloudinary | Image hosting |
| Vercel | Deployment |

## Project Structure

```text
ecotrack-server/
├── config/
├── middleware/
├── models/
├── routes/
├── scripts/
├── utils/
├── .env.example
├── .gitignore
├── index.js
├── package.json
├── vercel.json
└── README.md
```

## Getting Started

### Prerequisites

- Node.js
- npm
- MongoDB database access
- Required integration credentials for local development

### Installation

Clone the repository:

```bash
git clone https://github.com/mehedi-web-dev/ecotrack-server.git
```

Navigate to the project directory:

```bash
cd ecotrack-server
```

Install dependencies:

```bash
npm install
```

Create a local environment file:

```bash
cp .env.example .env
```

Configure the required environment variables using your own authorized credentials.

**Never commit your actual `.env` file or share secret values.**

### Run Locally

Start the backend server:

```bash
npm start
```

The local server uses the configured port from the environment.

## API Health Check

**Endpoint:**

```http
GET /api/health
```

This endpoint checks whether the backend application is running.

## API Modules

| Module | Description |
|---|---|
| Authentication | Registration, login, sessions |
| Categories | Waste category management |
| Areas | Service area management |
| Collections | Customer collection requests |
| Admin Collections | Administrative request management |
| Operator Collections | Assigned collection operations |
| Recycling | Waste processing and weight breakdown |
| Payments | Stripe payment processing |
| Notifications | In-app notifications |
| Profile | User profile management |
| Uploads | Secure image uploads |
| Chatbot | AI recycling assistant |
| Dashboard | Role-based analytics |

## Security

EcoTrack Server follows security-focused development practices:

- JWT verification for protected API requests.
- Role-based authorization.
- Customer and operator resource ownership checks.
- Server-side payment verification.
- Stripe webhook signature validation.
- Duplicate payment prevention.
- Image type and file size validation.
- Backend input validation.
- Protected user profile updates.
- Environment-based secret management.

## Deployment

The backend is deployed on Vercel.

**Production API:**  
https://ecotrack-server-nine.vercel.app/

Configure production environment variables securely through the hosting provider's environment settings.

Do not expose credentials, API keys, database connection strings, or other sensitive information.

## Related Repository

**Frontend:**  
https://github.com/mehedi-web-dev/ecotrack

## License

This project was developed as an educational full-stack web development assignment.
