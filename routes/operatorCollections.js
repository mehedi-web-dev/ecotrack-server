const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  getCollectionsCollection,
  escapeRegex,
} = require('../models/collectionRequest');

const router = express.Router();

const ALLOWED_SORT_FIELDS = new Set([
  'createdAt',
  'preferredDate',
  'estimatedFee',
  'status',
  'totalEstimatedWeightKg',
]);

/**
 * Builds the MongoDB match filter for operator ownership or admin access.
 * Never trusts operator IDs supplied by frontend requests when caller is an operator.
 */
function buildAccessScope(user, requestedOperatorId) {
  if (user.role === ROLES.OPERATOR) {
    const operatorMatches = [{ assignedOperatorId: user.id }];
    if (isValidObjectId(user.id)) {
      operatorMatches.push({ assignedOperatorId: new ObjectId(user.id) });
    }
    return { $or: operatorMatches };
  }

  if (user.role === ROLES.ADMIN && typeof requestedOperatorId === 'string' && requestedOperatorId.trim()) {
    const trimmed = requestedOperatorId.trim();
    const adminFilter = [{ assignedOperatorId: trimmed }];
    if (isValidObjectId(trimmed)) {
      adminFilter.push({ assignedOperatorId: new ObjectId(trimmed) });
    }
    return { $or: adminFilter };
  }

  return {};
}

/**
 * Aggregation stages that attach safe, non-sensitive customer details from the user collection.
 */
function buildCustomerLookupStages() {
  return [
    {
      $addFields: {
        _customerObjectId: {
          $convert: {
            input: '$customerId',
            to: 'objectId',
            onError: null,
            onNull: null,
          },
        },
      },
    },
    {
      $lookup: {
        from: 'user',
        localField: '_customerObjectId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
        as: '_customerDocs',
      },
    },
    {
      $addFields: {
        _customerDoc: { $arrayElemAt: ['$_customerDocs', 0] },
      },
    },
    {
      $addFields: {
        customer: {
          $cond: [
            { $ifNull: ['$_customerDoc', false] },
            {
              id: { $toString: '$_customerDoc._id' },
              name: '$_customerDoc.name',
              email: '$_customerDoc.email',
            },
            null,
          ],
        },
      },
    },
    {
      $project: {
        _customerObjectId: 0,
        _customerDocs: 0,
        _customerDoc: 0,
      },
    },
  ];
}

// Operator / Admin: dashboard statistics — must be registered before /:id
router.get(
  '/stats',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    try {
      const scope = buildAccessScope(req.user, req.query.operatorId);
      const collectionsCol = await getCollectionsCollection();

      const [summary] = await collectionsCol
        .aggregate([
          { $match: scope },
          {
            $group: {
              _id: null,
              totalRequests: { $sum: 1 },
              requestedCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.REQUESTED] }, 1, 0] },
              },
              approvedCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.APPROVED] }, 1, 0] },
              },
              scheduledCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.SCHEDULED] }, 1, 0] },
              },
              assignedCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.ASSIGNED] }, 1, 0] },
              },
              collectedCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.COLLECTED] }, 1, 0] },
              },
              completedCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.COMPLETED] }, 1, 0] },
              },
              cancelledCount: {
                $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.CANCELLED] }, 1, 0] },
              },
              totalEstimatedWeightKg: {
                $sum: {
                  $cond: [
                    { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                    '$totalEstimatedWeightKg',
                    0,
                  ],
                },
              },
            },
          },
        ])
        .toArray();

      const stats = summary
        ? {
            totalRequests: summary.totalRequests,
            pendingPickups:
              summary.approvedCount + summary.scheduledCount + summary.assignedCount,
            collectedRequests: summary.collectedCount,
            completedRequests: summary.completedCount,
            cancelledRequests: summary.cancelledCount,
            totalEstimatedWeightKg: Number(summary.totalEstimatedWeightKg.toFixed(2)),
            statusBreakdown: {
              REQUESTED: summary.requestedCount,
              APPROVED: summary.approvedCount,
              SCHEDULED: summary.scheduledCount,
              ASSIGNED: summary.assignedCount,
              COLLECTED: summary.collectedCount,
              COMPLETED: summary.completedCount,
              CANCELLED: summary.cancelledCount,
            },
          }
        : {
            totalRequests: 0,
            pendingPickups: 0,
            collectedRequests: 0,
            completedRequests: 0,
            cancelledRequests: 0,
            totalEstimatedWeightKg: 0,
            statusBreakdown: {
              REQUESTED: 0,
              APPROVED: 0,
              SCHEDULED: 0,
              ASSIGNED: 0,
              COLLECTED: 0,
              COMPLETED: 0,
              CANCELLED: 0,
            },
          };

      return res.status(200).json({ stats });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to fetch operator statistics' });
    }
  }
);

// Operator / Admin: list assigned (or all for admin) collection requests
router.get(
  '/',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    try {
      const baseMatch = buildAccessScope(req.user, req.query.operatorId);

      if (typeof req.query.status === 'string' && req.query.status.trim()) {
        const status = req.query.status.trim().toUpperCase();
        if (!VALID_COLLECTION_STATUSES.has(status)) {
          return res.status(400).json({ error: 'Invalid status filter' });
        }
        baseMatch.status = status;
      }

      const sortBy =
        typeof req.query.sortBy === 'string' && ALLOWED_SORT_FIELDS.has(req.query.sortBy)
          ? req.query.sortBy
          : 'createdAt';
      const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
      const skip = (page - 1) * limit;

      const pipeline = [
        { $match: baseMatch },
        ...buildCustomerLookupStages(),
      ];

      if (typeof req.query.search === 'string' && req.query.search.trim()) {
        const regex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
        pipeline.push({
          $match: {
            $or: [{ requestNumber: regex }, { 'customer.name': regex }],
          },
        });
      }

      pipeline.push({
        $facet: {
          collections: [
            { $sort: { [sortBy]: sortOrder } },
            { $skip: skip },
            { $limit: limit },
          ],
          totalCount: [{ $count: 'total' }],
        },
      });

      const collectionsCol = await getCollectionsCollection();
      const [result] = await collectionsCol.aggregate(pipeline).toArray();

      const collections = result ? result.collections : [];
      const total = result && result.totalCount[0] ? result.totalCount[0].total : 0;

      return res.status(200).json({
        collections,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit) || 1,
        },
      });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to fetch assigned collection requests' });
    }
  }
);

// Operator / Admin: get single collection request details
router.get(
  '/:id',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ error: 'Invalid collection request ID' });
    }

    try {
      const scope = buildAccessScope(req.user, req.query.operatorId);
      const match = { ...scope, _id: new ObjectId(id) };

      const collectionsCol = await getCollectionsCollection();
      const [collection] = await collectionsCol
        .aggregate([{ $match: match }, ...buildCustomerLookupStages()])
        .toArray();

      if (!collection) {
        return res.status(404).json({ error: 'Collection request not found' });
      }

      return res.status(200).json({ collection });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to fetch collection request details' });
    }
  }
);

module.exports = router;
