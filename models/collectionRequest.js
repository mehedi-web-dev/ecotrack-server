const crypto = require('node:crypto');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { isValidObjectId } = require('./wasteCategory');

const COLLECTION_NAME = 'collections';

const COLLECTION_STATUSES = Object.freeze({
  REQUESTED: 'REQUESTED',
  APPROVED: 'APPROVED',
  SCHEDULED: 'SCHEDULED',
  ASSIGNED: 'ASSIGNED',
  COLLECTED: 'COLLECTED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});

const VALID_COLLECTION_STATUSES = new Set(Object.values(COLLECTION_STATUSES));

const CANCELLABLE_STATUSES = new Set([
  COLLECTION_STATUSES.REQUESTED,
  COLLECTION_STATUSES.APPROVED,
  COLLECTION_STATUSES.SCHEDULED,
]);

const PAYMENT_STATUSES = Object.freeze({
  UNPAID: 'UNPAID',
  PAID: 'PAID',
});

const VALID_PAYMENT_STATUSES = new Set(Object.values(PAYMENT_STATUSES));

let indexEnsured = false;

async function getCollectionsCollection() {
  const collection = getDB().collection(COLLECTION_NAME);
  if (!indexEnsured) {
    await collection.createIndex({ requestNumber: 1 }, { unique: true });
    await collection.createIndex({ customerId: 1, createdAt: -1 });
    indexEnsured = true;
  }
  return collection;
}

function generateRequestNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ECO-${datePart}-${randomPart}`;
}

/**
 * Validates customer collection request input (without trusting prices, status, or user IDs).
 */
function validateCreateCollectionInput(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('items is required and must be a non-empty array');
  }

  const normalizedItems = [];
  if (Array.isArray(body.items)) {
    body.items.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`items[${index}] must be an object`);
        return;
      }

      if (!isValidObjectId(item.categoryId)) {
        errors.push(`items[${index}].categoryId must be a valid ID`);
      }

      const weight = item.estimatedWeightKg;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
        errors.push(`items[${index}].estimatedWeightKg must be a positive number`);
      }

      if (isValidObjectId(item.categoryId) && typeof weight === 'number' && Number.isFinite(weight) && weight > 0) {
        normalizedItems.push({
          categoryId: item.categoryId,
          estimatedWeightKg: Number(weight.toFixed(2)),
        });
      }
    });
  }

  const pickupAddress = typeof body.pickupAddress === 'string' ? body.pickupAddress.trim() : '';
  if (!pickupAddress) {
    errors.push('pickupAddress is required and must be a non-empty string');
  }

  const serviceArea = typeof body.serviceArea === 'string' ? body.serviceArea.trim() : '';
  if (!serviceArea) {
    errors.push('serviceArea is required and must be a non-empty string');
  }

  const preferredDateRaw = typeof body.preferredDate === 'string' ? body.preferredDate.trim() : '';
  const parsedDate = preferredDateRaw ? new Date(preferredDateRaw) : null;
  if (!preferredDateRaw || !parsedDate || Number.isNaN(parsedDate.getTime())) {
    errors.push('preferredDate is required and must be a valid date');
  }

  const timeSlot = typeof body.timeSlot === 'string' ? body.timeSlot.trim() : '';
  if (!timeSlot) {
    errors.push('timeSlot is required and must be a non-empty string');
  }

  let instructions = '';
  if (body.instructions !== undefined) {
    if (typeof body.instructions !== 'string') {
      errors.push('instructions must be a string');
    } else {
      instructions = body.instructions.trim();
    }
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  // Merge duplicate category entries if the customer selected the same category twice
  const mergedByCategory = new Map();
  for (const item of normalizedItems) {
    const existing = mergedByCategory.get(item.categoryId);
    if (existing) {
      existing.estimatedWeightKg = Number((existing.estimatedWeightKg + item.estimatedWeightKg).toFixed(2));
    } else {
      mergedByCategory.set(item.categoryId, { ...item });
    }
  }

  return {
    errors: [],
    data: {
      items: Array.from(mergedByCategory.values()),
      pickupAddress,
      serviceArea,
      preferredDate: parsedDate,
      timeSlot,
      instructions,
    },
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  CANCELLABLE_STATUSES,
  PAYMENT_STATUSES,
  VALID_PAYMENT_STATUSES,
  getCollectionsCollection,
  generateRequestNumber,
  validateCreateCollectionInput,
  escapeRegex,
  ObjectId,
};
