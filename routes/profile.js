const express = require('express');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const uploadRoutes = require('./uploads');
const { validatePhoneNumber } = require('../utils/phone');

const router = express.Router();

const SAFE_USER_PROJECTION = {
  _id: 1,
  name: 1,
  email: 1,
  phone: 1,
  role: 1,
  image: 1,
  isActive: 1,
  emailVerified: 1,
  createdAt: 1,
  updatedAt: 1,
};

function formatUserProfile(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    email: doc.email,
    phone: doc.phone || null,
    role: doc.role,
    image: doc.image || null,
    isActive: doc.isActive !== false,
    emailVerified: Boolean(doc.emailVerified),
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

/**
 * Validates a profile image URL (must be https:// URL or null to clear).
 */
function parseProfileImageInput(value) {
  if (value === null || value === '') {
    return { valid: true, image: null };
  }

  if (typeof value !== 'string') {
    return { valid: false, error: 'Profile image must be a valid URL string or null' };
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return { valid: true, image: null };
  }

  if (trimmed.length > 1000) {
    return { valid: false, error: 'Profile image URL is too long' };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { valid: false, error: 'Profile image URL must use https' };
    }
    return { valid: true, image: parsed.toString() };
  } catch {
    return { valid: false, error: 'Profile image must be a valid https URL' };
  }
}

function hasCrossUserTampering(body, authenticatedUserId) {
  if (!body || typeof body !== 'object') {
    return false;
  }

  const candidateIds = [body.userId, body.targetUserId, body.id].filter(
    (val) => val !== undefined && val !== null && String(val).trim() !== ''
  );

  return candidateIds.some((val) => String(val).trim() !== String(authenticatedUserId));
}

function maybeHandleMultipartImage(req, res, next) {
  if (req.is('multipart/form-data')) {
    return uploadRoutes.handleSingleImageUpload(req, res, next);
  }
  return next();
}

// Authenticated users: get own profile
router.get(
  '/',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(String(req.user.id))) {
        return res.status(400).json({ error: 'Invalid user identifier' });
      }

      const userDoc = await getDB().collection('user').findOne(
        { _id: new ObjectId(String(req.user.id)) },
        { projection: SAFE_USER_PROJECTION }
      );

      if (!userDoc) {
        return res.status(404).json({ error: 'User profile not found' });
      }

      return res.status(200).json({ user: formatUserProfile(userDoc) });
    } catch {
      return res.status(500).json({ error: 'Failed to fetch user profile' });
    }
  }
);

// Authenticated users: update own profile fields (name and/or image)
router.patch(
  '/',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    try {
      if (!ObjectId.isValid(String(req.user.id))) {
        return res.status(400).json({ error: 'Invalid user identifier' });
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};

      if (hasCrossUserTampering(body, req.user.id)) {
        return res.status(403).json({ error: 'Forbidden: cannot modify another user profile' });
      }

      if (body.role !== undefined || body.isActive !== undefined) {
        return res.status(403).json({ error: 'Forbidden: cannot modify protected account fields' });
      }

      const updates = {};

      if (body.name !== undefined) {
        if (typeof body.name !== 'string' || !body.name.trim()) {
          return res.status(400).json({ error: 'Name must be a non-empty string' });
        }
        const trimmedName = body.name.trim();
        if (trimmedName.length > 100) {
          return res.status(400).json({ error: 'Name must not exceed 100 characters' });
        }
        updates.name = trimmedName;
      }

      const rawImage = body.image !== undefined ? body.image : body.imageUrl;
      if (rawImage !== undefined) {
        const parsedImage = parseProfileImageInput(rawImage);
        if (!parsedImage.valid) {
          return res.status(400).json({ error: parsedImage.error });
        }
        updates.image = parsedImage.image;
      }

      if (body.phone !== undefined) {
        const phoneCheck = validatePhoneNumber(body.phone, { required: true });
        if (!phoneCheck.valid) {
          return res.status(400).json({ error: phoneCheck.error });
        }
        updates.phone = phoneCheck.phone;
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ error: 'No valid profile fields provided to update' });
      }

      updates.updatedAt = new Date();

      const updatedUser = await getDB().collection('user').findOneAndUpdate(
        { _id: new ObjectId(String(req.user.id)) },
        { $set: updates },
        { returnDocument: 'after', projection: SAFE_USER_PROJECTION }
      );

      if (!updatedUser) {
        return res.status(404).json({ error: 'User profile not found' });
      }

      return res.status(200).json({
        message: 'Profile updated successfully',
        user: formatUserProfile(updatedUser),
      });
    } catch {
      return res.status(500).json({ error: 'Failed to update user profile' });
    }
  }
);

async function handleProfileImageUpdate(req, res) {
  try {
    if (!ObjectId.isValid(String(req.user.id))) {
      return res.status(400).json({ error: 'Invalid user identifier' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};

    if (hasCrossUserTampering(body, req.user.id)) {
      return res.status(403).json({ error: 'Forbidden: cannot modify another user profile image' });
    }

    let imageUrl = null;
    let publicId = null;

    if (req.file && req.file.buffer) {
      const uploadResult = await uploadRoutes.uploadValidatedImage(
        req.file.buffer,
        req.user,
        'profile'
      );
      imageUrl = uploadResult.secure_url;
      publicId = uploadResult.public_id;
    } else if (req.is('multipart/form-data')) {
      return res.status(400).json({ error: 'Image file is required in the "image" field' });
    } else {
      const rawImage = body.image !== undefined ? body.image : body.imageUrl;
      if (rawImage === undefined) {
        return res.status(400).json({ error: 'Image file or image URL is required' });
      }
      const parsedImage = parseProfileImageInput(rawImage);
      if (!parsedImage.valid) {
        return res.status(400).json({ error: parsedImage.error });
      }
      imageUrl = parsedImage.image;
    }

    const updatedUser = await getDB().collection('user').findOneAndUpdate(
      { _id: new ObjectId(String(req.user.id)) },
      {
        $set: {
          image: imageUrl,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after', projection: SAFE_USER_PROJECTION }
    );

    if (!updatedUser) {
      return res.status(404).json({ error: 'User profile not found' });
    }

    const responseBody = {
      message: 'Profile image updated successfully',
      image: updatedUser.image || null,
      user: formatUserProfile(updatedUser),
    };

    if (publicId) {
      responseBody.publicId = publicId;
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || 'Failed to update profile image',
    });
  }
}

// Authenticated users: upload or update own profile image (multipart file or Cloudinary/https URL)
router.patch(
  '/image',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  maybeHandleMultipartImage,
  handleProfileImageUpdate
);

router.post(
  '/image',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  maybeHandleMultipartImage,
  handleProfileImageUpdate
);

module.exports = router;
