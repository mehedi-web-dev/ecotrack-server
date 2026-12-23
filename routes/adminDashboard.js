const express = require('express');
const { getDB } = require('../config/db');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { getCategoriesCollection } = require('../models/wasteCategory');
const { getAreasCollection } = require('../models/serviceArea');
const { getPaymentsCollection } = require('../models/payment');
const {
  COLLECTION_STATUSES,
  PAYMENT_STATUSES,
  RECYCLING_STATUSES,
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
    const paymentsCol = await getPaymentsCollection();

    const [
      totalCustomers,
      totalOperators,
      totalCategories,
      activeCategories,
      totalServiceAreas,
      activeServiceAreas,
      paymentAggResult,
      collectionAggResult,
    ] = await Promise.all([
      usersCol.countDocuments({ role: ROLES.CUSTOMER }),
      usersCol.countDocuments({ role: ROLES.OPERATOR }),
      categoriesCol.countDocuments({}),
      categoriesCol.countDocuments({ isActive: true }),
      areasCol.countDocuments({}),
      areasCol.countDocuments({ isActive: true }),
      paymentsCol
        .aggregate([
          { $match: { status: PAYMENT_STATUSES.PAID } },
          {
            $group: {
              _id: null,
              totalPaidRevenue: { $sum: { $ifNull: ['$amount', 0] } },
              totalPaymentTransactions: { $sum: 1 },
            },
          },
        ])
        .toArray(),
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
                    paidRequests: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$paymentStatus', PAYMENT_STATUSES.PAID] },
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
                    totalRecyclableWeightKg: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          {
                            $ifNull: [
                              '$totalRecyclableWeightKg',
                              {
                                $sum: {
                                  $map: {
                                    input: { $ifNull: ['$items', []] },
                                    as: 'it',
                                    in: { $ifNull: ['$$it.recyclableWeightKg', 0] },
                                  },
                                },
                              },
                            ],
                          },
                          0,
                        ],
                      },
                    },
                    totalNonRecyclableWeightKg: {
                      $sum: {
                        $cond: [
                          {
                            $in: [
                              '$status',
                              [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                            ],
                          },
                          {
                            $ifNull: [
                              '$totalNonRecyclableWeightKg',
                              {
                                $sum: {
                                  $map: {
                                    input: { $ifNull: ['$items', []] },
                                    as: 'it',
                                    in: { $ifNull: ['$$it.nonRecyclableWeightKg', 0] },
                                  },
                                },
                              },
                            ],
                          },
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
                    paidRevenue: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$paymentStatus', PAYMENT_STATUSES.PAID] },
                              { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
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
                    paidRevenue: { $round: ['$paidRevenue', 2] },
                  },
                },
              ],
              categoryBreakdown: [
                {
                  $match: {
                    status: { $in: [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED] },
                  },
                },
                { $unwind: '$items' },
                {
                  $group: {
                    _id: '$items.categoryName',
                    collectedWeightKg: { $sum: { $ifNull: ['$items.actualWeightKg', 0] } },
                    recyclableWeightKg: { $sum: { $ifNull: ['$items.recyclableWeightKg', 0] } },
                    nonRecyclableWeightKg: { $sum: { $ifNull: ['$items.nonRecyclableWeightKg', 0] } },
                    itemsCount: { $sum: 1 },
                  },
                },
                { $sort: { collectedWeightKg: -1 } },
                {
                  $project: {
                    _id: 0,
                    categoryName: '$_id',
                    collectedWeightKg: { $round: ['$collectedWeightKg', 2] },
                    recyclableWeightKg: { $round: ['$recyclableWeightKg', 2] },
                    nonRecyclableWeightKg: { $round: ['$nonRecyclableWeightKg', 2] },
                    itemsCount: 1,
                  },
                },
              ],
              serviceAreaBreakdown: [
                {
                  $group: {
                    _id: { $ifNull: ['$serviceArea', 'Unassigned'] },
                    totalRequests: { $sum: 1 },
                    collectedRequests: {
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
                    paidRevenue: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$paymentStatus', PAYMENT_STATUSES.PAID] },
                              { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                            ],
                          },
                          { $ifNull: ['$finalFee', 0] },
                          0,
                        ],
                      },
                    },
                  },
                },
                { $sort: { totalRequests: -1 } },
                {
                  $project: {
                    _id: 0,
                    serviceArea: '$_id',
                    totalRequests: 1,
                    collectedRequests: 1,
                    collectedWeightKg: { $round: ['$collectedWeightKg', 2] },
                    paidRevenue: { $round: ['$paidRevenue', 2] },
                  },
                },
              ],
              recyclingPerformance: [
                {
                  $match: {
                    status: {
                      $in: [COLLECTION_STATUSES.COLLECTED, COLLECTION_STATUSES.COMPLETED],
                    },
                  },
                },
                {
                  $addFields: {
                    _itemsArray: { $ifNull: ['$items', []] },
                  },
                },
                {
                  $addFields: {
                    _processedItemsCount: {
                      $size: {
                        $filter: {
                          input: '$_itemsArray',
                          as: 'it',
                          cond: { $eq: ['$$it.processingStatus', RECYCLING_STATUSES.PROCESSED] },
                        },
                      },
                    },
                    _totalItemsCount: { $size: '$_itemsArray' },
                  },
                },
                {
                  $group: {
                    _id: null,
                    totalEligibleRequests: { $sum: 1 },
                    processedRequests: {
                      $sum: {
                        $cond: [
                          {
                            $or: [
                              { $eq: ['$recyclingStatus', RECYCLING_STATUSES.PROCESSED] },
                              {
                                $and: [
                                  { $gt: ['$_totalItemsCount', 0] },
                                  { $eq: ['$_processedItemsCount', '$_totalItemsCount'] },
                                ],
                              },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                    totalItems: { $sum: '$_totalItemsCount' },
                    processedItems: { $sum: '$_processedItemsCount' },
                    totalCollectedWeightKg: { $sum: { $ifNull: ['$finalWeightKg', 0] } },
                    totalRecyclableWeightKg: {
                      $sum: {
                        $ifNull: [
                          '$totalRecyclableWeightKg',
                          {
                            $sum: {
                              $map: {
                                input: '$_itemsArray',
                                as: 'it',
                                in: { $ifNull: ['$$it.recyclableWeightKg', 0] },
                              },
                            },
                          },
                        ],
                      },
                    },
                    totalNonRecyclableWeightKg: {
                      $sum: {
                        $ifNull: [
                          '$totalNonRecyclableWeightKg',
                          {
                            $sum: {
                              $map: {
                                input: '$_itemsArray',
                                as: 'it',
                                in: { $ifNull: ['$$it.nonRecyclableWeightKg', 0] },
                              },
                            },
                          },
                        ],
                      },
                    },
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
    const paySummary = (paymentAggResult && paymentAggResult[0]) || {};
    const recPerf = (agg.recyclingPerformance && agg.recyclingPerformance[0]) || {};

    const totalCollectedWeightKg = Number((s.totalCollectedWeightKg || 0).toFixed(2));
    const totalRecyclableWeightKg = Number((s.totalRecyclableWeightKg || 0).toFixed(2));
    const totalNonRecyclableWeightKg = Number((s.totalNonRecyclableWeightKg || 0).toFixed(2));
    const overallRecyclableRate =
      totalCollectedWeightKg > 0
        ? Number(((totalRecyclableWeightKg / totalCollectedWeightKg) * 100).toFixed(2))
        : 0;
    const totalPaidRevenue = Number((paySummary.totalPaidRevenue || 0).toFixed(2));

    const recTotalEligible = recPerf.totalEligibleRequests || 0;
    const recProcessedRequests = recPerf.processedRequests || 0;
    const recTotalItems = recPerf.totalItems || 0;
    const recProcessedItems = recPerf.processedItems || 0;
    const recCollectedKg = Number((recPerf.totalCollectedWeightKg || 0).toFixed(2));
    const recRecyclableKg = Number((recPerf.totalRecyclableWeightKg || 0).toFixed(2));
    const recNonRecyclableKg = Number((recPerf.totalNonRecyclableWeightKg || 0).toFixed(2));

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
      totalCollectedWeightKg,
      totalRecyclableWeightKg,
      totalNonRecyclableWeightKg,
      overallRecyclableRate,
      totalEstimatedRevenue: Number((s.totalEstimatedRevenue || 0).toFixed(2)),
      totalCollectedRevenue: Number((s.totalCollectedRevenue || 0).toFixed(2)),
      totalPaidRevenue,
      paidRequests: s.paidRequests || 0,
      unpaidRequests: s.unpaidRequests || 0,
      paymentStats: {
        paidRequests: s.paidRequests || 0,
        unpaidRequests: s.unpaidRequests || 0,
        totalPaidRevenue,
        totalPaymentTransactions: paySummary.totalPaymentTransactions || 0,
      },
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
      categoryBreakdown: agg.categoryBreakdown || [],
      serviceAreaBreakdown: agg.serviceAreaBreakdown || [],
      recyclingPerformance: {
        totalEligibleRequests: recTotalEligible,
        processedRequests: recProcessedRequests,
        pendingRequests: Math.max(0, recTotalEligible - recProcessedRequests),
        completionRatePercent:
          recTotalEligible > 0
            ? Number(((recProcessedRequests / recTotalEligible) * 100).toFixed(2))
            : 0,
        totalItems: recTotalItems,
        processedItems: recProcessedItems,
        pendingItems: Math.max(0, recTotalItems - recProcessedItems),
        totalCollectedWeightKg: recCollectedKg,
        totalRecyclableWeightKg: recRecyclableKg,
        totalNonRecyclableWeightKg: recNonRecyclableKg,
        recyclableRatePercent:
          recCollectedKg > 0
            ? Number(((recRecyclableKg / recCollectedKg) * 100).toFixed(2))
            : 0,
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
