const express = require('express');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get(
  '/customer',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  (req, res) => {
    res.status(200).json({
      message: 'Customer access granted',
      user: { id: req.user.id, role: req.user.role },
    });
  }
);

router.get(
  '/operator',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  (req, res) => {
    res.status(200).json({
      message: 'Operator access granted',
      user: { id: req.user.id, role: req.user.role },
    });
  }
);

router.get(
  '/admin',
  requireAuth,
  requireRole(ROLES.ADMIN),
  (req, res) => {
    res.status(200).json({
      message: 'Admin access granted',
      user: { id: req.user.id, role: req.user.role },
    });
  }
);

module.exports = router;
