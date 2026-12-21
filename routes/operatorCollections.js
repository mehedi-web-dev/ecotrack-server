const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const { NOTIFICATION_TYPES, createNotification } = require('../models/notification');
const {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  SCHEDULABLE_STATUSES,
  RECORDABLE_STATUSES,
  RECYCLING_STATUSES,
  getCollectionsCollection,
  escapeRegex,
  validateScheduleInput,
  validateRecordCollectionInput,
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

      const [aggResult] = await collectionsCol
        .aggregate([
          { $match: scope },
          {
            $facet: {
              summary: [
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
                    collectedWeightKg: { $round: ['$collectedWeightKg', 2] },
                  },
                },
              ],
            },
          },
        ])
        .toArray();

      const agg = aggResult || {};
      const summary = agg.summary && agg.summary[0];

      const stats = summary
        ? {
            totalRequests: summary.totalRequests,
            pendingPickups:
              summary.approvedCount + summary.scheduledCount + summary.assignedCount,
            assignedRequests: summary.assignedCount,
            scheduledRequests: summary.scheduledCount,
            collectedRequests: summary.collectedCount,
            completedRequests: summary.completedCount,
            cancelledRequests: summary.cancelledCount,
            totalEstimatedWeightKg: Number(summary.totalEstimatedWeightKg.toFixed(2)),
            totalCollectedWeightKg: Number(summary.totalCollectedWeightKg.toFixed(2)),
            totalRecyclableWeightKg: Number(summary.totalRecyclableWeightKg.toFixed(2)),
            totalNonRecyclableWeightKg: Number(summary.totalNonRecyclableWeightKg.toFixed(2)),
            statusBreakdown: {
              REQUESTED: summary.requestedCount,
              APPROVED: summary.approvedCount,
              SCHEDULED: summary.scheduledCount,
              ASSIGNED: summary.assignedCount,
              COLLECTED: summary.collectedCount,
              COMPLETED: summary.completedCount,
              CANCELLED: summary.cancelledCount,
            },
            categoryBreakdown: agg.categoryBreakdown || [],
            monthlyTrends: agg.monthlyTrends || [],
          }
        : {
            totalRequests: 0,
            pendingPickups: 0,
            assignedRequests: 0,
            scheduledRequests: 0,
            collectedRequests: 0,
            completedRequests: 0,
            cancelledRequests: 0,
            totalEstimatedWeightKg: 0,
            totalCollectedWeightKg: 0,
            totalRecyclableWeightKg: 0,
            totalNonRecyclableWeightKg: 0,
            statusBreakdown: {
              REQUESTED: 0,
              APPROVED: 0,
              SCHEDULED: 0,
              ASSIGNED: 0,
              COLLECTED: 0,
              COMPLETED: 0,
              CANCELLED: 0,
            },
            categoryBreakdown: [],
            monthlyTrends: [],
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

// Operator / Admin: schedule pickup date and time slot
router.patch(
  '/:id/schedule',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ error: 'Invalid collection request ID' });
    }

    const { errors, data } = validateScheduleInput(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    try {
      const collectionsCol = await getCollectionsCollection();
      const scope = buildAccessScope(req.user);
      const objectId = new ObjectId(id);

      const existing = await collectionsCol.findOne({ ...scope, _id: objectId });
      if (!existing) {
        return res.status(404).json({ error: 'Collection request not found' });
      }

      if (!SCHEDULABLE_STATUSES.has(existing.status)) {
        return res.status(400).json({
          error: `Cannot schedule collection request in ${existing.status} status`,
        });
      }

      const now = new Date();
      const updateFields = {
        status: COLLECTION_STATUSES.SCHEDULED,
        scheduledDate: data.scheduledDate,
        scheduledTimeSlot: data.scheduledTimeSlot,
        scheduledAt: now,
        updatedAt: now,
      };
      if (data.scheduleNotes) {
        updateFields.scheduleNotes = data.scheduleNotes;
      }

      const updated = await collectionsCol.findOneAndUpdate(
        {
          ...scope,
          _id: objectId,
          status: { $in: Array.from(SCHEDULABLE_STATUSES) },
        },
        { $set: updateFields },
        { returnDocument: 'after' }
      );

      if (!updated) {
        return res.status(400).json({ error: 'Collection request can no longer be scheduled' });
      }

      await createNotification({
        userId: updated.customerId,
        type: NOTIFICATION_TYPES.PICKUP_SCHEDULED,
        title: 'Pickup Scheduled',
        message: `Your pickup for ${updated.requestNumber} is scheduled for ${data.scheduledDate.toISOString().slice(0, 10)} (${data.scheduledTimeSlot}).`,
        relatedRequestId: updated._id,
        dedupeKey: `req-scheduled-${updated._id}-${now.getTime()}`,
      });

      return res.status(200).json({
        message: 'Pickup scheduled',
        collection: updated,
      });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to schedule pickup' });
    }
  }
);

// Operator / Admin: record actual collected weights and calculate final fee on backend
router.patch(
  '/:id/record',
  requireAuth,
  requireRole(ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ error: 'Invalid collection request ID' });
    }

    const { errors, data } = validateRecordCollectionInput(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    try {
      const collectionsCol = await getCollectionsCollection();
      const scope = buildAccessScope(req.user);
      const objectId = new ObjectId(id);

      const existing = await collectionsCol.findOne({ ...scope, _id: objectId });
      if (!existing) {
        return res.status(404).json({ error: 'Collection request not found' });
      }

      if (
        existing.status === COLLECTION_STATUSES.COLLECTED ||
        existing.status === COLLECTION_STATUSES.COMPLETED
      ) {
        return res.status(400).json({
          error: 'Collection has already been recorded for this request',
        });
      }

      if (!RECORDABLE_STATUSES.has(existing.status)) {
        return res.status(400).json({
          error: `Cannot record collection for request in ${existing.status} status`,
        });
      }

      const existingItemMap = new Map(
        (existing.items || []).map((item) => [String(item.categoryId), item])
      );

      const unknownCategories = data.items.filter(
        (item) => !existingItemMap.has(item.categoryId)
      );
      if (unknownCategories.length > 0) {
        return res.status(400).json({
          error: 'All recorded categories must belong to the collection request',
        });
      }

      const submittedWeightMap = new Map(
        data.items.map((item) => [item.categoryId, item.actualWeightKg])
      );

      let finalWeightKg = 0;
      let finalFee = 0;

      const updatedItems = (existing.items || []).map((item) => {
        const catId = String(item.categoryId);
        const actualWeightKg = submittedWeightMap.has(catId)
          ? submittedWeightMap.get(catId)
          : 0;
        const finalAmount = Number((item.pricePerKg * actualWeightKg).toFixed(2));

        finalWeightKg += actualWeightKg;
        finalFee += finalAmount;

        return {
          ...item,
          actualWeightKg,
          finalAmount,
          recyclableWeightKg: item.recyclableWeightKg ?? 0,
          nonRecyclableWeightKg: item.nonRecyclableWeightKg ?? 0,
          processingStatus: item.processingStatus || RECYCLING_STATUSES.PENDING,
          processingNotes: item.processingNotes || '',
          processedAt: item.processedAt || null,
          processedBy: item.processedBy || null,
        };
      });

      finalWeightKg = Number(finalWeightKg.toFixed(2));
      finalFee = Number(finalFee.toFixed(2));

      const now = new Date();
      const updateFields = {
        items: updatedItems,
        finalWeightKg,
        finalFee,
        collectedAt: now,
        collectedBy: req.user.id,
        status: COLLECTION_STATUSES.COLLECTED,
        updatedAt: now,
      };
      if (data.collectionNotes) {
        updateFields.collectionNotes = data.collectionNotes;
      }
      if (data.proofUrl) {
        updateFields.proofUrl = data.proofUrl;
      }

      const updated = await collectionsCol.findOneAndUpdate(
        {
          ...scope,
          _id: objectId,
          status: { $in: Array.from(RECORDABLE_STATUSES) },
        },
        { $set: updateFields },
        { returnDocument: 'after' }
      );

      if (!updated) {
        return res.status(400).json({ error: 'Collection request can no longer be recorded' });
      }

      await createNotification({
        userId: updated.customerId,
        type: NOTIFICATION_TYPES.WASTE_COLLECTED,
        title: 'Waste Collected',
        message: `Your waste for ${updated.requestNumber} (${finalWeightKg} kg) has been collected. Final fee: $${finalFee.toFixed(2)}.`,
        relatedRequestId: updated._id,
        dedupeKey: `req-collected-${updated._id}`,
      });

      return res.status(200).json({
        message: 'Collection recorded',
        collection: updated,
      });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to record collection' });
    }
  }
);

module.exports = router;
