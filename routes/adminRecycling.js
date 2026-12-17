const express = require('express');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { listRecyclingRequests, updateRecyclingStatus } = require('../utils/recycling');

const router = express.Router();

// Admin: overview of all recycling records with filtering and pagination
router.get(
  '/',
  requireAuth,
  requireRole(ROLES.ADMIN),
  (req, res) => listRecyclingRequests(req, res, { scopeByOperator: false })
);

// Admin: update or correct recycling processing status
router.patch(
  '/:requestId',
  requireAuth,
  requireRole(ROLES.ADMIN),
  (req, res) =>
    updateRecyclingStatus(req, res, {
      allowRevertToPending: true,
      scopeByOperator: false,
    })
);

module.exports = router;
