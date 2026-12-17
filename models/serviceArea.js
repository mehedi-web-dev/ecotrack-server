const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { isValidObjectId } = require('./wasteCategory');

const COLLECTION_NAME = 'serviceAreas';

function getAreasCollection() {
  return getDB().collection(COLLECTION_NAME);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildExactRegex(value) {
  return new RegExp(`^${escapeRegex(value)}$`, 'i');
}

/**
 * Validates and normalizes payload for creating a service area.
 */
function validateCreateArea(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    errors.push('name is required and must be a non-empty string');
  }

  const city = typeof body.city === 'string' ? body.city.trim() : '';
  if (!city) {
    errors.push('city is required and must be a non-empty string');
  }

  let description = '';
  if (body.description !== undefined) {
    if (typeof body.description !== 'string') {
      errors.push('description must be a string');
    } else {
      description = body.description.trim();
    }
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
      city,
      description,
      isActive,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * Validates and normalizes payload for updating a service area.
 */
function validateUpdateArea(body) {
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

  if (body.city !== undefined) {
    const city = typeof body.city === 'string' ? body.city.trim() : '';
    if (!city) {
      errors.push('city must be a non-empty string');
    } else {
      updates.city = city;
    }
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string') {
      errors.push('description must be a string');
    } else {
      updates.description = body.description.trim();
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
 * Finds an active service area by ObjectId or exact case-insensitive name.
 */
async function findActiveServiceArea(areaIdentifier) {
  if (typeof areaIdentifier !== 'string' || !areaIdentifier.trim()) {
    return null;
  }

  const trimmed = areaIdentifier.trim();
  const query = isValidObjectId(trimmed)
    ? { _id: new ObjectId(trimmed), isActive: true }
    : { name: buildExactRegex(trimmed), isActive: true };

  return getAreasCollection().findOne(query);
}

/**
 * Checks whether a service area is referenced by any collection requests.
 */
async function isAreaUsedInCollections(area) {
  const db = getDB();
  const query = {
    $or: [
      { serviceAreaId: area._id },
      { serviceAreaId: String(area._id) },
      {
        serviceAreaId: { $exists: false },
        serviceArea: buildExactRegex(area.name),
      },
    ],
  };

  const match = await db.collection('collections').findOne(query, { projection: { _id: 1 } });
  return Boolean(match);
}

module.exports = {
  getAreasCollection,
  isValidObjectId,
  buildExactRegex,
  validateCreateArea,
  validateUpdateArea,
  findActiveServiceArea,
  isAreaUsedInCollections,
};
