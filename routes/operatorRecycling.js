const express = require('express');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { listRecyclingRequests, updateRecyclingStatus } = require('../utils/recycling');

const router = express.Router();

// Operator / Admin: list collected requests/items for recycling processing
router.get(
  '/',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  (req, res) => listRecyclingRequests(req, res, { scopeByOperator: true })
);

// Operator / Admin: update recycling processing status for assigned collected items
router.patch(
  '/:requestId',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  (req, res) =>
    updateRecyclingStatus(req, res, {
      allowRevertToPending: false,
      scopeByOperator: true,
    })
);

module.exports = router;
