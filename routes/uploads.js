const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { ROLES, requireAuth } = require('../middleware/auth');
const { getCloudinaryClient, uploadImageBuffer } = require('../config/cloudinary');

const router = express.Router();

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const PURPOSE_CONFIG = {
  category: {
    allowedRoles: new Set([ROLES.ADMIN]),
    folder: () => 'ecotrack/admin/categories',
  },
  proof: {
    allowedRoles: new Set([ROLES.OPERATOR, ROLES.ADMIN]),
    folder: (role) => `ecotrack/${role}/proofs`,
  },
  profile: {
    allowedRoles: new Set([ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN]),
    folder: (role) => `ecotrack/${role}/profiles`,
  },
  general: {
    allowedRoles: new Set([ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN]),
    folder: (role) => `ecotrack/${role}/general`,
  },
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      return cb(new Error('INVALID_FILE_TYPE'));
    }
    return cb(null, true);
  },
});

/**
 * Verifies actual image file signature (magic bytes) for JPEG, PNG, and WebP.
 */
function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function handleSingleImageUpload(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (!err) {
      return next();
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Image size must not exceed 5 MB' });
      }
      return res.status(400).json({ error: 'Invalid multipart upload request' });
    }

    if (err.message === 'INVALID_FILE_TYPE') {
      return res.status(400).json({ error: 'Only JPEG, PNG, and WebP images are allowed' });
    }

    return res.status(400).json({ error: 'Failed to process uploaded file' });
  });
}

async function uploadValidatedImage(buffer, user, purpose) {
  const detectedType = detectImageType(buffer);
  if (!detectedType || !ALLOWED_MIME_TYPES.has(detectedType)) {
    const err = new Error('Invalid image content. Only JPEG, PNG, and WebP are allowed');
    err.statusCode = 400;
    throw err;
  }

  const purposeRule = PURPOSE_CONFIG[purpose];
  if (!purposeRule) {
    const err = new Error('Invalid upload purpose');
    err.statusCode = 400;
    throw err;
  }

  if (!purposeRule.allowedRoles.has(user.role)) {
    const err = new Error('Forbidden: insufficient permissions for this upload purpose');
    err.statusCode = 403;
    throw err;
  }

  try {
    getCloudinaryClient();
  } catch {
    const err = new Error('Image upload service is not configured');
    err.statusCode = 503;
    throw err;
  }

  const folder = purposeRule.folder(user.role);
  const publicId = `${purpose}-${user.id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  try {
    return await uploadImageBuffer(buffer, {
      folder,
      public_id: publicId,
      resource_type: 'image',
      overwrite: false,
      unique_filename: false,
    });
  } catch {
    const err = new Error('Failed to upload image to storage');
    err.statusCode = 502;
    throw err;
  }
}

// Authenticated users: upload a single JPEG, PNG, or WebP image to Cloudinary
router.post('/image', requireAuth, handleSingleImageUpload, async (req, res) => {
  if (!req.file || !req.file.buffer) {
    return res.status(400).json({ error: 'Image file is required in the "image" field' });
  }

  const rawPurpose =
    req.body && typeof req.body.purpose === 'string'
      ? req.body.purpose.trim().toLowerCase()
      : 'general';
  const purpose = rawPurpose || 'general';

  try {
    const result = await uploadValidatedImage(req.file.buffer, req.user, purpose);

    return res.status(201).json({
      url: result.secure_url,
      publicId: result.public_id,
      format: result.format,
      width: result.width,
      height: result.height,
      bytes: result.bytes,
    });
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.message || 'Failed to upload image to storage',
    });
  }
});

router.handleSingleImageUpload = handleSingleImageUpload;
router.uploadValidatedImage = uploadValidatedImage;

module.exports = router;
