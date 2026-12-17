const express = require('express');
const { getDB } = require('../config/db');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { getCategoriesCollection } = require('../models/wasteCategory');
const { getAreasCollection } = require('../models/serviceArea');
const {
  COLLECTION_STATUSES,
  PAYMENT_STATUSES,
  getCollectionsCollection,
} = require('../models/collectionRequest');

const router = express.Router();

function buildRecentLookupStages() {
  return [
    {
      $addFields: {
        _customerObjectId: {
          $convert: { input: '$customerId', to: 'objectId', onError: null, onNull: null },
        },
        _operatorObjectId: {
          $convert: { input: '$assignedOperatorId', to: 'objectId', onError: null, onNull: null },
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
      $lookup: {
        from: 'user',
        localField: '_operatorObjectId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
        as: '_operatorDocs',
      },
    },
    {
      $addFields: {
        _customerDoc: { $arrayElemAt: ['$_customerDocs', 0] },
        _operatorDoc: { $arrayElemAt: ['$_operatorDocs', 0] },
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
        assignedOperator: {
          $cond: [
            { $ifNull: ['$_operatorDoc', false] },
            {
              id: { $toString: '$_operatorDoc._id' },
              name: '$_operatorDoc.name',
              email: '$_operatorDoc.email',
            },
            null,
          ],
        },
      },
    },
    {
      $project: {
        _customerObjectId: 0,
        _operatorObjectId: 0,
        _customerDocs: 0,
        _operatorDocs: 0,
        _customerDoc: 0,
        _operatorDoc: 0,
      },
    },
  ];
}

// Admin: dashboard statistics, status breakdown, recent requests, and monthly trends
router.get('/stats', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const db = getDB();
    const usersCol = db.collection('user');
    const categoriesCol = getCategoriesCollection();
    const areasCol = getAreasCollection();
    const collectionsCol = await getCollectionsCollection();

    const [
      totalCustomers,
      totalOperators,
      totalCategories,
      activeCategories,
      totalServiceAreas,
      activeServiceAreas,
      collectionAggResult,
    ] = await Promise.all([
      usersCol.countDocuments({ role: ROLES.CUSTOMER }),
      usersCol.countDocuments({ role: ROLES.OPERATOR }),
      categoriesCol.countDocuments({}),
      categoriesCol.countDocuments({ isActive: true }),
      areasCol.countDocuments({}),
      areasCol.countDocuments({ isActive: true }),
      collectionsCol
        .aggregate([
          {
            $facet: {
              summary: [
                {
                  $group: {
                    _id: null,
                    totalRequests: { $sum: 1 },
                    pendingRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.REQUESTED] }, 1, 0] },
                    },
                    approvedRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.APPROVED] }, 1, 0] },
                    },
                    assignedRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.ASSIGNED] }, 1, 0] },
                    },
                    scheduledRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.SCHEDULED] }, 1, 0] },
                    },
                    collectedRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.COLLECTED] }, 1, 0] },
                    },
                    completedRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.COMPLETED] }, 1, 0] },
                    },
                    cancelledRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.CANCELLED] }, 1, 0] },
                    },
                    unpaidRequests: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$paymentStatus', PAYMENT_STATUSES.UNPAID] },
                              { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                    totalEstimatedWeightKg: {
                      $sum: {
                        $cond: [
                          { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                          { $ifNull: ['$totalEstimatedWeightKg', 0] },
                          0,
                        ],
                      },
                    },
                    totalCollectedWeightKg: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          { $ifNull: ['$finalWeightKg', 0] },
                          0,
                        ],
                      },
                    },
                    totalEstimatedRevenue: {
                      $sum: {
                        $cond: [
                          { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                          { $ifNull: ['$estimatedFee', 0] },
                          0,
                        ],
                      },
                    },
                    totalCollectedRevenue: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          { $ifNull: ['$finalFee', 0] },
                          0,
                        ],
                      },
                    },
                  },
                },
              ],
              recentRequests: [
                { $sort: { createdAt: -1 } },
                { $limit: 5 },
                ...buildRecentLookupStages(),
              ],
              monthlyTrends: [
                { $match: { createdAt: { $type: 'date' } } },
                {
                  $group: {
                    _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
                    totalRequests: { $sum: 1 },
                    completedRequests: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                    cancelledRequests: {
                      $sum: { $cond: [{ $eq: ['$status', COLLECTION_STATUSES.CANCELLED] }, 1, 0] },
                    },
                    estimatedWeightKg: {
                      $sum: {
                        $cond: [
                          { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                          { $ifNull: ['$totalEstimatedWeightKg', 0] },
                          0,
                        ],
                      },
                    },
                    collectedWeightKg: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          { $ifNull: ['$finalWeightKg', 0] },
                          0,
                        ],
                      },
                    },
                    estimatedRevenue: {
                      $sum: {
                        $cond: [
                          { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                          { $ifNull: ['$estimatedFee', 0] },
                          0,
                        ],
                      },
                    },
                    collectedRevenue: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          { $ifNull: ['$finalFee', 0] },
                          0,
                        ],
                      },
                    },
                  },
                },
                { $sort: { _id: 1 } },
                { $limit: 12 },
                {
                  $project: {
                    _id: 0,
                    month: '$_id',
                    totalRequests: 1,
                    completedRequests: 1,
                    cancelledRequests: 1,
                    estimatedWeightKg: { $round: ['$estimatedWeightKg', 2] },
                    collectedWeightKg: { $round: ['$collectedWeightKg', 2] },
                    estimatedRevenue: { $round: ['$estimatedRevenue', 2] },
                    collectedRevenue: { $round: ['$collectedRevenue', 2] },
                  },
                },
              ],
            },
          },
        ])
        .toArray(),
    ]);

    const agg = collectionAggResult[0] || {};
    const s = (agg.summary && agg.summary[0]) || {};

    const stats = {
      totalCustomers,
      totalOperators,
      totalRequests: s.totalRequests || 0,
      pendingRequests: s.pendingRequests || 0,
      approvedRequests: s.approvedRequests || 0,
      assignedRequests: s.assignedRequests || 0,
      scheduledRequests: s.scheduledRequests || 0,
      collectedRequests: s.collectedRequests || 0,
      completedRequests: s.completedRequests || 0,
      cancelledRequests: s.cancelledRequests || 0,
      totalEstimatedWeightKg: Number((s.totalEstimatedWeightKg || 0).toFixed(2)),
      totalCollectedWeightKg: Number((s.totalCollectedWeightKg || 0).toFixed(2)),
      totalEstimatedRevenue: Number((s.totalEstimatedRevenue || 0).toFixed(2)),
      totalCollectedRevenue: Number((s.totalCollectedRevenue || 0).toFixed(2)),
      unpaidRequests: s.unpaidRequests || 0,
      totalCategories,
      activeCategories,
      totalServiceAreas,
      activeServiceAreas,
      statusBreakdown: {
        REQUESTED: s.pendingRequests || 0,
        APPROVED: s.approvedRequests || 0,
        ASSIGNED: s.assignedRequests || 0,
        SCHEDULED: s.scheduledRequests || 0,
        COLLECTED: s.collectedRequests || 0,
        COMPLETED: s.completedRequests || 0,
        CANCELLED: s.cancelledRequests || 0,
      },
      recentRequests: agg.recentRequests || [],
      monthlyTrends: agg.monthlyTrends || [],
    };

    return res.status(200).json({ stats });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch admin dashboard statistics' });
  }
});

module.exports = router;
