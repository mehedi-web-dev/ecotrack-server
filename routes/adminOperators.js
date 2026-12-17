const express = require('express');
const { getDB } = require('../config/db');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { escapeRegex } = require('../models/collectionRequest');

const router = express.Router();

// Admin: list operator accounts with search and pagination
router.get('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const query = { role: ROLES.OPERATOR };

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      query.$or = [{ name: regex }, { email: regex }];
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

    const operators = docs.map((doc) => {
      const operator = {
        id: String(doc._id),
        name: doc.name,
        email: doc.email,
        role: doc.role,
      };
      if (doc.isActive !== undefined) {
        operator.isActive = doc.isActive;
      }
      if (doc.status !== undefined) {
        operator.status = doc.status;
      }
      return operator;
    });

    return res.status(200).json({
      operators,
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

module.exports = router;
