const express = require('express');
const Stripe = require('stripe');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { getTrustedOrigins } = require('../config/auth');
const { getStripeClient, getStripeCurrency } = require('../config/stripe');
const { isValidObjectId } = require('../models/wasteCategory');
const {
  COLLECTION_STATUSES,
  PAYMENT_STATUSES,
  getCollectionsCollection,
} = require('../models/collectionRequest');
const { getPaymentsCollection } = require('../models/payment');
const { NOTIFICATION_TYPES, createNotification } = require('../models/notification');

const paymentRouter = express.Router();

// Customer: create a Stripe Checkout Session in test mode for a collected unpaid request
paymentRouter.post(
  '/create-checkout-session',
  requireAuth,
  requireRole(ROLES.CUSTOMER),
  async (req, res) => {
    const rawId =
      req.body && (req.body.collectionId !== undefined ? req.body.collectionId : req.body.requestId);
    const collectionId = typeof rawId === 'string' ? rawId.trim() : '';

    if (!isValidObjectId(collectionId)) {
      return res.status(400).json({ error: 'Valid collectionId is required' });
    }

    try {
      const collectionsCol = await getCollectionsCollection();
      const collection = await collectionsCol.findOne({
        _id: new ObjectId(collectionId),
        customerId: req.user.id,
      });

      if (!collection) {
        return res.status(404).json({ error: 'Collection request not found' });
      }

      if (collection.status !== COLLECTION_STATUSES.COLLECTED) {
        return res.status(400).json({
          error: `Cannot pay for collection request in ${collection.status} status`,
        });
      }

      if (collection.paymentStatus !== PAYMENT_STATUSES.UNPAID) {
        return res.status(400).json({ error: 'Collection request is already paid' });
      }

      if (
        typeof collection.finalFee !== 'number' ||
        !Number.isFinite(collection.finalFee) ||
        collection.finalFee <= 0
      ) {
        return res.status(400).json({ error: 'Collection request has no valid payable finalFee' });
      }

      let stripe;
      try {
        stripe = getStripeClient();
      } catch (err) {
        return res.status(503).json({ error: 'Stripe payment service is not configured' });
      }

      const currency = getStripeCurrency();
      const amountCents = Math.round(collection.finalFee * 100);
      if (currency === 'usd' && amountCents < 50) {
        return res.status(400).json({
          error: 'Minimum online payment amount for Stripe Checkout is $0.50 USD (50 cents)',
        });
      }

      const clientOrigin = getTrustedOrigins()[0] || 'http://localhost:3000';

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        allowed_payment_method_types: ['card'],
        customer_email: req.user.email || undefined,
        line_items: [
          {
            price_data: {
              currency,
              product_data: {
                name: `EcoTrack Collection ${collection.requestNumber}`,
                description: `Waste collection (${collection.finalWeightKg || collection.totalEstimatedWeightKg} kg)`,
              },
              unit_amount: amountCents,
            },
            quantity: 1,
          },
        ],
        metadata: {
          collectionId: String(collection._id),
          customerId: req.user.id,
          requestNumber: collection.requestNumber,
          expectedAmountCents: String(amountCents),
          expectedCurrency: currency,
        },
        success_url: `${clientOrigin}/dashboard/customer/payments/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${clientOrigin}/dashboard/customer/payments/cancel?request_id=${String(collection._id)}`,
      });

      return res.status(200).json({
        url: session.url,
        sessionId: session.id,
      });
    } catch (error) {
      if (error && error.type === 'StripeInvalidRequestError') {
        return res.status(400).json({ error: error.message || 'Invalid Stripe checkout request' });
      }
      return res.status(500).json({ error: 'Failed to create checkout session' });
    }
  }
);

// Customer: list own payment history
paymentRouter.get(
  '/my',
  requireAuth,
  requireRole(ROLES.CUSTOMER),
  async (req, res) => {
    try {
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
      const skip = (page - 1) * limit;

      const paymentsCol = await getPaymentsCollection();
      const query = { customerId: req.user.id };

      const [payments, total] = await Promise.all([
        paymentsCol
          .find(query)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .toArray(),
        paymentsCol.countDocuments(query),
      ]);

      return res.status(200).json({
        payments,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit) || 1,
        },
      });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to fetch payment history' });
    }
  }
);

// Stripe Webhook: must be mounted with express.raw({ type: 'application/json' })
async function webhookHandler(req, res) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return res.status(503).json({ error: 'Stripe webhook secret is not configured' });
  }

  const signature = req.headers['stripe-signature'];
  if (!signature) {
    return res.status(400).json({ error: 'Missing Stripe signature header' });
  }

  let event;
  try {
    event = Stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    return res.status(400).json({ error: 'Invalid Stripe webhook signature' });
  }

  if (event.type !== 'checkout.session.completed') {
    return res.status(200).json({ received: true });
  }

  try {
    const session = event.data && event.data.object;
    if (!session || session.payment_status !== 'paid') {
      return res.status(200).json({ received: true });
    }

    const metadata = session.metadata || {};
    const { collectionId, customerId } = metadata;

    if (!isValidObjectId(collectionId) || !customerId) {
      return res.status(400).json({ error: 'Invalid checkout session metadata' });
    }

    const paymentsCol = await getPaymentsCollection();
    const existingPayment = await paymentsCol.findOne(
      { $or: [{ stripeEventId: event.id }, { stripeSessionId: session.id }] },
      { projection: { _id: 1 } }
    );
    if (existingPayment) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    const collectionsCol = await getCollectionsCollection();
    const collection = await collectionsCol.findOne({
      _id: new ObjectId(collectionId),
      customerId,
    });

    if (!collection) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (collection.paymentStatus === PAYMENT_STATUSES.PAID) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    if (collection.status !== COLLECTION_STATUSES.COLLECTED) {
      return res.status(400).json({ error: 'Collection request is not eligible for payment' });
    }

    const expectedAmountCents = Math.round(collection.finalFee * 100);
    const expectedCurrency = metadata.expectedCurrency || getStripeCurrency();
    const actualCurrency = (session.currency || '').toLowerCase();

    if (session.amount_total !== expectedAmountCents || actualCurrency !== expectedCurrency) {
      return res.status(400).json({ error: 'Payment amount or currency mismatch' });
    }

    const now = new Date();
    const updatedCollection = await collectionsCol.findOneAndUpdate(
      {
        _id: collection._id,
        customerId,
        status: COLLECTION_STATUSES.COLLECTED,
        paymentStatus: PAYMENT_STATUSES.UNPAID,
      },
      {
        $set: {
          paymentStatus: PAYMENT_STATUSES.PAID,
          status: COLLECTION_STATUSES.COMPLETED,
          paidAt: now,
          stripeSessionId: session.id,
          updatedAt: now,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updatedCollection) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    try {
      await paymentsCol.insertOne({
        collectionId: collection._id,
        requestNumber: collection.requestNumber,
        customerId,
        stripeSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        stripeEventId: event.id,
        amount: collection.finalFee,
        amountCents: expectedAmountCents,
        currency: actualCurrency,
        status: PAYMENT_STATUSES.PAID,
        paidAt: now,
        createdAt: now,
        updatedAt: now,
      });
    } catch (insertErr) {
      if (insertErr && insertErr.code === 11000) {
        return res.status(200).json({ received: true, duplicate: true });
      }
      throw insertErr;
    }

    await createNotification({
      userId: customerId,
      type: NOTIFICATION_TYPES.PAYMENT_COMPLETED,
      title: 'Payment Completed',
      message: `Payment of $${collection.finalFee.toFixed(2)} for ${collection.requestNumber} was confirmed.`,
      relatedRequestId: collection._id,
      dedupeKey: `pay-cust-${collection._id}`,
    });

    if (collection.assignedOperatorId) {
      await createNotification({
        userId: String(collection.assignedOperatorId),
        type: NOTIFICATION_TYPES.PAYMENT_COMPLETED,
        title: 'Customer Payment Confirmed',
        message: `Payment for assigned collection ${collection.requestNumber} has been completed.`,
        relatedRequestId: collection._id,
        dedupeKey: `pay-op-${collection._id}`,
      });
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to process payment webhook' });
  }
}

module.exports = {
  paymentRouter,
  webhookHandler,
};
