const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');

const COLLECTION_NAME = 'wasteCategories';

function getCategoriesCollection() {
  return getDB().collection(COLLECTION_NAME);
}

function isValidObjectId(id) {
  return typeof id === 'string' && ObjectId.isValid(id) && String(new ObjectId(id)) === id;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildNameRegex(name) {
  return new RegExp(`^${escapeRegex(name)}$`, 'i');
}

/**
 * Validates and normalizes payload for creating a waste category.
 */
function validateCreateCategory(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    errors.push('name is required and must be a non-empty string');
  }

  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) {
    errors.push('description is required and must be a non-empty string');
  }

  const image = typeof body.image === 'string' ? body.image.trim() : '';
  if (!image) {
    errors.push('image is required and must be a non-empty string');
  }

  let acceptedWaste = [];
  if (!Array.isArray(body.acceptedWaste) || body.acceptedWaste.length === 0) {
    errors.push('acceptedWaste is required and must be a non-empty array of strings');
  } else {
    const trimmedItems = body.acceptedWaste
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
    if (trimmedItems.length !== body.acceptedWaste.length) {
      errors.push('acceptedWaste must contain only non-empty strings');
    } else {
      acceptedWaste = [...new Set(trimmedItems)];
    }
  }

  const pricePerKg = body.pricePerKg;
  if (typeof pricePerKg !== 'number' || !Number.isFinite(pricePerKg) || pricePerKg < 0) {
    errors.push('pricePerKg is required and must be a non-negative number');
  }

  let isActive = true;
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      errors.push('isActive must be a boolean');
    } else {
      isActive = body.isActive;
    }
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  const now = new Date();
  return {
    errors: [],
    data: {
      name,
      description,
      image,
      acceptedWaste,
      pricePerKg,
      isActive,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * Validates and normalizes payload for updating a waste category.
 */
function validateUpdateCategory(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  const updates = {};

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      errors.push('name must be a non-empty string');
    } else {
      updates.name = name;
    }
  }

  if (body.description !== undefined) {
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description) {
      errors.push('description must be a non-empty string');
    } else {
      updates.description = description;
    }
  }

  if (body.image !== undefined) {
    const image = typeof body.image === 'string' ? body.image.trim() : '';
    if (!image) {
      errors.push('image must be a non-empty string');
    } else {
      updates.image = image;
    }
  }

  if (body.acceptedWaste !== undefined) {
    if (!Array.isArray(body.acceptedWaste) || body.acceptedWaste.length === 0) {
      errors.push('acceptedWaste must be a non-empty array of strings');
    } else {
      const trimmedItems = body.acceptedWaste
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
      if (trimmedItems.length !== body.acceptedWaste.length) {
        errors.push('acceptedWaste must contain only non-empty strings');
      } else {
        updates.acceptedWaste = [...new Set(trimmedItems)];
      }
    }
  }

  if (body.pricePerKg !== undefined) {
    if (
      typeof body.pricePerKg !== 'number' ||
      !Number.isFinite(body.pricePerKg) ||
      body.pricePerKg < 0
    ) {
      errors.push('pricePerKg must be a non-negative number');
    } else {
      updates.pricePerKg = body.pricePerKg;
    }
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      errors.push('isActive must be a boolean');
    } else {
      updates.isActive = body.isActive;
    }
  }

  if (errors.length === 0 && Object.keys(updates).length === 0) {
    errors.push('At least one valid field must be provided for update');
  }

  return {
    errors,
    data: errors.length > 0 ? null : { ...updates, updatedAt: new Date() },
  };
}

/**
 * Checks whether a category is referenced by any collection records.
 */
async function isCategoryUsedInCollections(categoryId) {
  const db = getDB();
  const objectId = new ObjectId(categoryId);
  const query = { $or: [{ categoryId: objectId }, { categoryId: String(objectId) }] };

  const [inCollections, inRequests] = await Promise.all([
    db.collection('collections').findOne(query, { projection: { _id: 1 } }),
    db.collection('collectionRequests').findOne(query, { projection: { _id: 1 } }),
  ]);

  return Boolean(inCollections || inRequests);
}

/**
 * Finds an active category by ID (for use when creating new collection requests).
 */
async function findActiveCategoryById(categoryId) {
  if (!isValidObjectId(categoryId)) {
    return null;
  }
  return getCategoriesCollection().findOne({
    _id: new ObjectId(categoryId),
    isActive: true,
  });
}

module.exports = {
  getCategoriesCollection,
  isValidObjectId,
  buildNameRegex,
  validateCreateCategory,
  validateUpdateCategory,
  isCategoryUsedInCollections,
  findActiveCategoryById,
};
