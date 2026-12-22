const { ObjectId } = require('mongodb');
const { getDB, getClient } = require('./db');
const { validatePhoneNumber } = require('../utils/phone');

let authInstance;

/**
 * Parses comma-separated frontend origins from CLIENT_URL, defaulting to http://localhost:3000.
 */
function getTrustedOrigins() {
  return (process.env.CLIENT_URL || 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/**
 * Initializes and caches the Better Auth instance using the existing MongoDB connection.
 */
async function initAuth() {
  if (authInstance) {
    return authInstance;
  }

  const [
    { betterAuth },
    { APIError, createAuthMiddleware },
    { mongodbAdapter },
    { jwt },
  ] = await Promise.all([
    import('better-auth'),
    import('better-auth/api'),
    import('better-auth/adapters/mongodb'),
    import('better-auth/plugins'),
  ]);

  const db = getDB();
  const client = getClient();
  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const rawBaseUrl = process.env.BETTER_AUTH_URL || `http://localhost:${process.env.PORT || 5000}`;
  const baseURL = rawBaseUrl.trim().replace(/\/+$/, '');
  const isHttps = baseURL.startsWith('https://');

  authInstance = betterAuth({
    database: mongodbAdapter(db, { client }),
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL,
    trustedOrigins: getTrustedOrigins(),
    advanced: isHttps
      ? {
          defaultCookieAttributes: {
            sameSite: 'none',
            secure: true,
          },
        }
      : undefined,
    emailAndPassword: {
      enabled: true,
    },
    account: {
      storeStateStrategy: 'database',
      skipStateCookieCheck: true,
    },
    socialProviders:
      googleClientId && googleClientSecret
        ? {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
            },
          }
        : undefined,
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: true,
          defaultValue: 'customer',
          input: false,
        },
        isActive: {
          type: 'boolean',
          required: false,
          defaultValue: true,
          input: false,
        },
        phone: {
          type: 'string',
          required: false,
          input: true,
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email') {
          const body = ctx.body && typeof ctx.body === 'object' ? ctx.body : {};
          const phoneCheck = validatePhoneNumber(body.phone, { required: true });
          if (!phoneCheck.valid) {
            throw new APIError('BAD_REQUEST', {
              message: phoneCheck.error,
            });
          }
          ctx.body = {
            ...body,
            phone: phoneCheck.phone,
          };
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (user && user.phone !== undefined && user.phone !== null && user.phone !== '') {
              const phoneCheck = validatePhoneNumber(user.phone, { required: false });
              if (!phoneCheck.valid) {
                throw new APIError('BAD_REQUEST', {
                  message: phoneCheck.error,
                });
              }
              return {
                data: {
                  ...user,
                  phone: phoneCheck.phone,
                },
              };
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const userId = session && session.userId;
            if (!userId || !ObjectId.isValid(String(userId))) {
              return;
            }

            const userDoc = await db.collection('user').findOne(
              { _id: new ObjectId(String(userId)) },
              { projection: { role: 1, isActive: 1 } }
            );

            if (userDoc && userDoc.role === 'operator' && userDoc.isActive === false) {
              throw new APIError('FORBIDDEN', {
                message: 'Operator account is deactivated. Please contact an administrator.',
              });
            }
          },
        },
      },
    },
    plugins: [
      jwt({
        jwt: {
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          }),
        },
      }),
    ],
  });

  return authInstance;
}

/**
 * Returns the initialized Better Auth instance.
 */
function getAuth() {
  if (!authInstance) {
    throw new Error('Auth not initialized. Call initAuth() first.');
  }
  return authInstance;
}

module.exports = { initAuth, getAuth, getTrustedOrigins };
