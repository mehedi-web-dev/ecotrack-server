require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { connectDB } = require('./config/db');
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

// Mount Better Auth handler and Stripe webhook before express.json() so raw request bodies are preserved.
app.all('/api/auth/{*splat}', async (req, res, next) => {
  try {
    await ensureInitialized();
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
