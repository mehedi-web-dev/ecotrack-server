const Stripe = require('stripe');

let stripeInstance;

/**
 * Returns a configured Stripe SDK instance using STRIPE_SECRET_KEY.
 */
function getStripeClient() {
  if (stripeInstance) {
    return stripeInstance;
  }

  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY environment variable is not configured');
  }

  stripeInstance = new Stripe(secretKey);
  return stripeInstance;
}

function getStripeCurrency() {
  return (process.env.STRIPE_CURRENCY || 'usd').trim().toLowerCase();
}

module.exports = {
  getStripeClient,
  getStripeCurrency,
};
