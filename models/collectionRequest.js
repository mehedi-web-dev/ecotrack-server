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

const SCHEDULABLE_STATUSES = new Set([
  COLLECTION_STATUSES.APPROVED,
  COLLECTION_STATUSES.ASSIGNED,
  COLLECTION_STATUSES.SCHEDULED,
]);

const RECORDABLE_STATUSES = new Set([
  COLLECTION_STATUSES.ASSIGNED,
  COLLECTION_STATUSES.SCHEDULED,
]);

const PAYMENT_STATUSES = Object.freeze({
  UNPAID: 'UNPAID',
  PAID: 'PAID',
});

const VALID_PAYMENT_STATUSES = new Set(Object.values(PAYMENT_STATUSES));

const RECYCLING_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  PROCESSED: 'PROCESSED',
});

const VALID_RECYCLING_STATUSES = new Set(Object.values(RECYCLING_STATUSES));

const RECYCLING_ELIGIBLE_STATUSES = new Set([
  COLLECTION_STATUSES.COLLECTED,
  COLLECTION_STATUSES.COMPLETED,
]);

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

/**
 * Validates payload for scheduling an operator pickup.
 */
function validateScheduleInput(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  const dateRaw = typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
  const parsedDate = dateRaw ? new Date(dateRaw) : null;
  if (!dateRaw || !parsedDate || Number.isNaN(parsedDate.getTime())) {
    errors.push('scheduledDate is required and must be a valid date');
  }

  const rawTimeSlot =
    body.scheduledTimeSlot !== undefined ? body.scheduledTimeSlot : body.timeSlot;
  const scheduledTimeSlot = typeof rawTimeSlot === 'string' ? rawTimeSlot.trim() : '';
  if (!scheduledTimeSlot) {
    errors.push('scheduledTimeSlot is required and must be a non-empty string');
  }

  let scheduleNotes = '';
  if (body.scheduleNotes !== undefined) {
    if (typeof body.scheduleNotes !== 'string') {
      errors.push('scheduleNotes must be a string');
    } else {
      scheduleNotes = body.scheduleNotes.trim();
    }
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  return {
    errors: [],
    data: {
      scheduledDate: parsedDate,
      scheduledTimeSlot,
      scheduleNotes,
    },
  };
}

/**
 * Validates payload for recording actual collected weights and notes/proof.
 */
function validateRecordCollectionInput(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('items is required and must be a non-empty array');
  }

  const seenCategoryIds = new Set();
  const normalizedItems = [];

  if (Array.isArray(body.items)) {
    body.items.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`items[${index}] must be an object`);
        return;
      }

      if (!isValidObjectId(item.categoryId)) {
        errors.push(`items[${index}].categoryId must be a valid ID`);
        return;
      }

      if (seenCategoryIds.has(item.categoryId)) {
        errors.push(`items[${index}].categoryId is duplicated`);
        return;
      }
      seenCategoryIds.add(item.categoryId);

      const weight = item.actualWeightKg;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
        errors.push(`items[${index}].actualWeightKg must be a non-negative number`);
        return;
      }

      normalizedItems.push({
        categoryId: item.categoryId,
        actualWeightKg: Number(weight.toFixed(2)),
      });
    });
  }

  let collectionNotes = '';
  if (body.collectionNotes !== undefined) {
    if (typeof body.collectionNotes !== 'string') {
      errors.push('collectionNotes must be a string');
    } else {
      collectionNotes = body.collectionNotes.trim();
    }
  }

  let proofUrl = '';
  if (body.proofUrl !== undefined) {
    if (typeof body.proofUrl !== 'string' || !body.proofUrl.trim()) {
      errors.push('proofUrl must be a non-empty string');
    } else {
      proofUrl = body.proofUrl.trim();
    }
  }

  if (errors.length === 0) {
    const totalWeight = normalizedItems.reduce((sum, item) => sum + item.actualWeightKg, 0);
    if (totalWeight <= 0) {
      errors.push('Total actual collected weight must be greater than 0');
    }
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  return {
    errors: [],
    data: {
      items: normalizedItems,
      collectionNotes,
      proofUrl,
    },
  };
}

/**
 * Validates payload for updating recycling processing status on collected waste items.
 */
function validateRecyclingUpdateInput(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('items is required and must be a non-empty array');
  }

  const seenIds = new Set();
  const normalizedItems = [];

  if (Array.isArray(body.items)) {
    body.items.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`items[${index}] must be an object`);
        return;
      }

      const rawId = item.categoryId !== undefined ? item.categoryId : item.itemId;
      if (!isValidObjectId(rawId)) {
        errors.push(`items[${index}].categoryId must be a valid ID`);
        return;
      }

      if (seenIds.has(rawId)) {
        errors.push(`items[${index}].categoryId is duplicated`);
        return;
      }
      seenIds.add(rawId);

      const rawStatus =
        item.processingStatus !== undefined ? item.processingStatus : item.status;
      const processingStatus =
        typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
      if (!VALID_RECYCLING_STATUSES.has(processingStatus)) {
        errors.push(`items[${index}].processingStatus must be PENDING or PROCESSED`);
        return;
      }

      let processingNotes = '';
      if (item.processingNotes !== undefined) {
        if (typeof item.processingNotes !== 'string') {
          errors.push(`items[${index}].processingNotes must be a string`);
          return;
        }
        processingNotes = item.processingNotes.trim();
      }

      const hasRecyclable = item.recyclableWeightKg !== undefined;
      const hasNonRecyclable = item.nonRecyclableWeightKg !== undefined;

      if (processingStatus === RECYCLING_STATUSES.PROCESSED && (!hasRecyclable || !hasNonRecyclable)) {
        errors.push(
          `items[${index}] requires both recyclableWeightKg and nonRecyclableWeightKg when marking PROCESSED`
        );
        return;
      }

      let recyclableWeightKg;
      let nonRecyclableWeightKg;

      if (hasRecyclable || hasNonRecyclable) {
        if (!hasRecyclable || !hasNonRecyclable) {
          errors.push(
            `items[${index}] must provide both recyclableWeightKg and nonRecyclableWeightKg together`
          );
          return;
        }

        if (
          typeof item.recyclableWeightKg !== 'number' ||
          !Number.isFinite(item.recyclableWeightKg) ||
          item.recyclableWeightKg < 0
        ) {
          errors.push(`items[${index}].recyclableWeightKg must be a non-negative number`);
          return;
        }

        if (
          typeof item.nonRecyclableWeightKg !== 'number' ||
          !Number.isFinite(item.nonRecyclableWeightKg) ||
          item.nonRecyclableWeightKg < 0
        ) {
          errors.push(`items[${index}].nonRecyclableWeightKg must be a non-negative number`);
          return;
        }

        recyclableWeightKg = Number(item.recyclableWeightKg.toFixed(2));
        nonRecyclableWeightKg = Number(item.nonRecyclableWeightKg.toFixed(2));
      }

      normalizedItems.push({
        categoryId: rawId,
        processingStatus,
        processingNotes,
        recyclableWeightKg,
        nonRecyclableWeightKg,
      });
    });
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  return { errors: [], data: { items: normalizedItems } };
}

module.exports = {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  CANCELLABLE_STATUSES,
  SCHEDULABLE_STATUSES,
  RECORDABLE_STATUSES,
  PAYMENT_STATUSES,
  VALID_PAYMENT_STATUSES,
  RECYCLING_STATUSES,
  VALID_RECYCLING_STATUSES,
  RECYCLING_ELIGIBLE_STATUSES,
  getCollectionsCollection,
  generateRequestNumber,
  validateCreateCollectionInput,
  validateScheduleInput,
  validateRecordCollectionInput,
  validateRecyclingUpdateInput,
  escapeRegex,
  ObjectId,
};
