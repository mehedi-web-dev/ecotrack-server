require('dotenv').config();
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const { connectDB, getDB } = require('./config/db');
const { initAuth, getAuth, getTrustedOrigins } = require('./config/auth');
const protectedRoutes = require('./routes/protected');
const categoryRoutes = require('./routes/categories');
const collectionRoutes = require('./routes/collections');
const areaRoutes = require('./routes/areas');
const operatorCollectionRoutes = require('./routes/operatorCollections');
const adminCollectionRoutes = require('./routes/adminCollections');
const adminOperatorRoutes = require('./routes/adminOperators');
const adminDashboardRoutes = require('./routes/adminDashboard');
const operatorRecyclingRoutes = require('./routes/operatorRecycling');
const adminRecyclingRoutes = require('./routes/adminRecycling');
const { paymentRouter, webhookHandler } = require('./routes/payments');
const chatbotRoutes = require('./routes/chatbot');
const uploadRoutes = require('./routes/uploads');
const serviceRoutes = require('./routes/services');
const notificationRoutes = require('./routes/notifications');
const profileRoutes = require('./routes/profile');

const app = express();
const PORT = process.env.PORT || 5000;

let initPromise;
let nodeAuthHandler;

async function ensureInitialized() {
  if (!initPromise) {
    initPromise = (async () => {
      await connectDB();
      await initAuth();
      const { toNodeHandler } = await import('better-auth/node');
      nodeAuthHandler = toNodeHandler(getAuth());
    })().catch((err) => {
      initPromise = undefined;
      nodeAuthHandler = undefined;
      throw err;
    });
  }
  return initPromise;
}

app.use(
  cors({
    origin: getTrustedOrigins(),
    credentials: true,
  })
);

app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// First-party OAuth handoff exchange for cross-site deployments where third-party cookies are blocked
app.post('/api/auth/exchange-handoff', express.json(), async (req, res, next) => {
  try {
    await ensureInitialized();
    const code = req.body && typeof req.body.code === 'string' ? req.body.code.trim() : '';
    if (!code) {
      return res.status(400).json({ error: 'Handoff code is required' });
    }

    const record = await getDB().collection('oauthHandoffs').findOneAndDelete({
      code,
      expiresAt: { $gt: new Date() },
    });

    if (!record || !Array.isArray(record.cookies) || record.cookies.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired handoff code' });
    }

    res.setHeader('Set-Cookie', record.cookies);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// Mount Better Auth handler and Stripe webhook before express.json() so raw request bodies are preserved.
app.all('/api/auth/{*splat}', async (req, res, next) => {
  try {
    await ensureInitialized();

    if (req.path.startsWith('/api/auth/callback/')) {
      const origWriteHead = res.writeHead.bind(res);
      const origEnd = res.end.bind(res);
      let intercepted = false;
      let pendingWriteHead = null;

      res.writeHead = function patchedWriteHead(statusCode, statusMessage, headers) {
        if (!intercepted && statusCode >= 300 && statusCode < 400) {
          intercepted = true;
          const location = res.getHeader('Location') || (headers && headers.location);
          const rawSetCookie = res.getHeader('Set-Cookie');
          const cookies = Array.isArray(rawSetCookie)
            ? rawSetCookie
            : rawSetCookie
              ? [String(rawSetCookie)]
              : [];

          const hasSessionCookie = cookies.some((c) => c.includes('better-auth.session_token='));
          if (location && hasSessionCookie) {
            const code = crypto.randomBytes(24).toString('hex');
            const targetUrl = new URL(String(location));
            targetUrl.searchParams.set('code', code);

            pendingWriteHead = getDB()
              .collection('oauthHandoffs')
              .insertOne({
                code,
                cookies,
                expiresAt: new Date(Date.now() + 60_000),
              })
              .then(() => {
                res.setHeader('Location', targetUrl.toString());
                origWriteHead(statusCode, statusMessage, headers);
              })
              .catch(() => {
                origWriteHead(statusCode, statusMessage, headers);
              });
            return res;
          }
        }
        return origWriteHead(statusCode, statusMessage, headers);
      };

      res.end = function patchedEnd(...endArgs) {
        if (pendingWriteHead) {
          pendingWriteHead.then(() => origEnd(...endArgs));
          return res;
        }
        return origEnd(...endArgs);
      };
    }

    return await nodeAuthHandler(req, res);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), async (req, res, next) => {
  try {
    await ensureInitialized();
    return await webhookHandler(req, res);
  } catch (err) {
    return next(err);
  }
});

app.use(express.json());

app.use('/api', async (req, res, next) => {
  if (req.path === '/health') {
    return next();
  }
  try {
    await ensureInitialized();
    return next();
  } catch (err) {
    return next(err);
  }
});

app.use('/api/protected', protectedRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/areas', areaRoutes);
app.use('/api/operator/collections', operatorCollectionRoutes);
app.use('/api/admin/collections', adminCollectionRoutes);
app.use('/api/admin/operators', adminOperatorRoutes);
app.use('/api/admin/dashboard', adminDashboardRoutes);
app.use('/api/operator/recycling', operatorRecyclingRoutes);
app.use('/api/admin/recycling', adminRecyclingRoutes);
app.use('/api/payments', paymentRouter);
app.use('/api/chatbot', chatbotRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/profile', profileRoutes);

app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  return res.status(500).json({ error: 'Internal server error' });
});

if (require.main === module && !process.env.VERCEL) {
  ensureInitialized()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
      });
    })
    .catch((error) => {
      console.error('Failed to start server:', error.message);
      process.exit(1);
    });
}

module.exports = app;
