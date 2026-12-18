const { getDB } = require('../config/db');

const COLLECTION_NAME = 'payments';

let indexEnsured = false;

async function getPaymentsCollection() {
  const collection = getDB().collection(COLLECTION_NAME);
  if (!indexEnsured) {
    await collection.createIndex({ stripeSessionId: 1 }, { unique: true });
    await collection.createIndex({ stripeEventId: 1 }, { unique: true, sparse: true });
    await collection.createIndex({ customerId: 1, createdAt: -1 });
    indexEnsured = true;
  }
  return collection;
}

module.exports = {
  getPaymentsCollection,
};
