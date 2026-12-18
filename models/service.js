const { getDB } = require('../config/db');
const { isValidObjectId } = require('./wasteCategory');

const COLLECTION_NAME = 'services';

function getServicesCollection() {
  return getDB().collection(COLLECTION_NAME);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildExactRegex(value) {
  return new RegExp(`^${escapeRegex(value)}$`, 'i');
}

function toSlug(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Validates and normalizes payload for creating a service.
 */
function validateCreateService(body) {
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

  let image = '';
  if (body.image !== undefined) {
    if (typeof body.image !== 'string') {
      errors.push('image must be a string');
    } else {
      image = body.image.trim();
    }
  }

  let highlights = [];
  if (body.highlights !== undefined) {
    if (!Array.isArray(body.highlights)) {
      errors.push('highlights must be an array of strings');
    } else {
      const trimmed = body.highlights
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
      if (trimmed.length !== body.highlights.length) {
        errors.push('highlights must contain only non-empty strings');
      } else {
        highlights = [...new Set(trimmed)];
      }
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
      slug: toSlug(name),
      description,
      image,
      highlights,
      isActive,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * Validates and normalizes payload for updating a service.
 */
function validateUpdateService(body) {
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
      updates.slug = toSlug(name);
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
    if (typeof body.image !== 'string') {
      errors.push('image must be a string');
    } else {
      updates.image = body.image.trim();
    }
  }

  if (body.highlights !== undefined) {
    if (!Array.isArray(body.highlights)) {
      errors.push('highlights must be an array of strings');
    } else {
      const trimmed = body.highlights
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
      if (trimmed.length !== body.highlights.length) {
        errors.push('highlights must contain only non-empty strings');
      } else {
        updates.highlights = [...new Set(trimmed)];
      }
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

module.exports = {
  getServicesCollection,
  isValidObjectId,
  buildExactRegex,
  validateCreateService,
  validateUpdateService,
};
