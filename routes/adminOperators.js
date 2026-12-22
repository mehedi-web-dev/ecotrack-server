const express = require('express');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { getAuth } = require('../config/auth');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const { escapeRegex } = require('../models/collectionRequest');
const { validatePhoneNumber } = require('../utils/phone');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatSafeOperator(doc) {
  const operator = {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    phone: doc.phone || null,
    role: doc.role,
  };
  if (doc.isActive !== undefined) {
    operator.isActive = doc.isActive;
  }
  if (doc.status !== undefined) {
    operator.status = doc.status;
  }
  return operator;
}

// Admin: list operator accounts with search and pagination
router.get('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const query = { role: ROLES.OPERATOR };

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      query.$or = [{ name: regex }, { email: regex }, { phone: regex }];
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const usersCol = getDB().collection('user');
    const [docs, total] = await Promise.all([
      usersCol
        .find(query, {
          projection: {
            _id: 1,
            name: 1,
            email: 1,
            phone: 1,
            role: 1,
            isActive: 1,
            status: 1,
            createdAt: 1,
          },
        })
        .sort({ name: 1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      usersCol.countDocuments(query),
    ]);

    return res.status(200).json({
      operators: docs.map(formatSafeOperator),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch operators' });
  }
});

// Admin: create a new operator account using Better Auth password hashing
router.post('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }

  const errors = [];
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    errors.push('name is required and must be a non-empty string');
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_REGEX.test(email)) {
    errors.push('A valid email address is required');
  }

  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) {
    errors.push('password is required and must be at least 8 characters');
  }

  const phoneCheck = validatePhoneNumber(body.phone, { required: true });
  if (!phoneCheck.valid) {
    errors.push(phoneCheck.error);
  }

  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const db = getDB();
    const usersCol = db.collection('user');

    const existing = await usersCol.findOne(
      { email: new RegExp(`^${escapeRegex(email)}$`, 'i') },
      { projection: { _id: 1 } }
    );
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const auth = getAuth();
    const signUpResult = await auth.api.signUpEmail({
      body: { name, email, password, phone: phoneCheck.phone },
    });

    if (!signUpResult || !signUpResult.user || !signUpResult.user.id) {
      return res.status(500).json({ error: 'Failed to create operator account' });
    }

    const operatorObjectId = new ObjectId(signUpResult.user.id);
    const updatedDoc = await usersCol.findOneAndUpdate(
      { _id: operatorObjectId },
      {
        $set: {
          role: ROLES.OPERATOR,
          isActive: true,
          phone: phoneCheck.phone,
          updatedAt: new Date(),
        },
      },
      {
        returnDocument: 'after',
        projection: { _id: 1, name: 1, email: 1, phone: 1, role: 1, isActive: 1 },
      }
    );

    // Clean up any auto-created session from signUpEmail
    await db.collection('session').deleteMany({ userId: operatorObjectId });

    return res.status(201).json({
      message: 'Operator account created',
      operator: formatSafeOperator(updatedDoc),
    });
  } catch (error) {
    if (error && (error.statusCode === 422 || error.status === 'UNPROCESSABLE_ENTITY')) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return res.status(500).json({ error: 'Failed to create operator account' });
  }
});

// Admin: activate or deactivate an operator account
router.patch('/:id/status', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid operator ID' });
  }

  if (id === req.user.id) {
    return res.status(400).json({ error: 'Cannot modify your own account status' });
  }

  if (!req.body || typeof req.body.isActive !== 'boolean') {
    return res.status(400).json({ error: 'isActive boolean is required' });
  }

  try {
    const db = getDB();
    const usersCol = db.collection('user');
    const objectId = new ObjectId(id);

    const existing = await usersCol.findOne(
      { _id: objectId },
      { projection: { _id: 1, role: 1 } }
    );
    if (!existing) {
      return res.status(404).json({ error: 'Operator account not found' });
    }

    if (existing.role !== ROLES.OPERATOR) {
      return res.status(400).json({ error: 'Target account is not an operator' });
    }

    const updated = await usersCol.findOneAndUpdate(
      { _id: objectId, role: ROLES.OPERATOR },
      { $set: { isActive: req.body.isActive, updatedAt: new Date() } },
      {
        returnDocument: 'after',
        projection: { _id: 1, name: 1, email: 1, role: 1, isActive: 1 },
      }
    );

    if (!req.body.isActive) {
      await db.collection('session').deleteMany({ userId: objectId });
    }

    return res.status(200).json({
      message: `Operator ${req.body.isActive ? 'activated' : 'deactivated'}`,
      operator: formatSafeOperator(updated),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update operator status' });
  }
});

module.exports = router;
