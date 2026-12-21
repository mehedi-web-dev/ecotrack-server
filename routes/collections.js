const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { getCategoriesCollection, isValidObjectId } = require('../models/wasteCategory');
const { findActiveServiceArea } = require('../models/serviceArea');
const { getPaymentsCollection } = require('../models/payment');
const { NOTIFICATION_TYPES, notifyAdmins } = require('../models/notification');
const { normalizeRecyclingItems, computeRecyclingSummary } = require('../utils/recycling');
const {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  CANCELLABLE_STATUSES,
  PAYMENT_STATUSES,
  VALID_PAYMENT_STATUSES,
  RECYCLING_ELIGIBLE_STATUSES,
  getCollectionsCollection,
  generateRequestNumber,
  validateCreateCollectionInput,
  escapeRegex,
} = require('../models/collectionRequest');

const router = express.Router();

const ALLOWED_SORT_FIELDS = new Set(['createdAt', 'preferredDate', 'estimatedFee', 'status']);

// Customer: create a new collection request
router.post('/', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  const { errors, data } = validateCreateCollectionInput(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const activeArea = await findActiveServiceArea(data.serviceArea);
    if (!activeArea) {
      return res.status(400).json({
        error: 'Selected service area is inactive or does not exist',
      });
    }

    const categoryIds = data.items.map((item) => new ObjectId(item.categoryId));
    const activeCategories = await getCategoriesCollection()
      .find({ _id: { $in: categoryIds }, isActive: true })
      .toArray();

    const categoryMap = new Map(activeCategories.map((cat) => [String(cat._id), cat]));
    const missingOrInactive = data.items.filter((item) => !categoryMap.has(item.categoryId));

    if (missingOrInactive.length > 0) {
      return res.status(400).json({
        error: 'One or more selected categories are inactive or do not exist',
      });
    }

    let totalEstimatedWeightKg = 0;
    let estimatedFee = 0;

    const itemSnapshots = data.items.map((item) => {
      const category = categoryMap.get(item.categoryId);
      const estimatedAmount = Number((category.pricePerKg * item.estimatedWeightKg).toFixed(2));
      totalEstimatedWeightKg += item.estimatedWeightKg;
      estimatedFee += estimatedAmount;

      return {
        categoryId: category._id,
        categoryName: category.name,
        pricePerKg: category.pricePerKg,
        estimatedWeightKg: item.estimatedWeightKg,
        estimatedAmount,
      };
    });

    totalEstimatedWeightKg = Number(totalEstimatedWeightKg.toFixed(2));
    estimatedFee = Number(estimatedFee.toFixed(2));

    const collectionsCol = await getCollectionsCollection();
    const now = new Date();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const doc = {
        requestNumber: generateRequestNumber(),
        customerId: req.user.id,
        items: itemSnapshots,
        totalEstimatedWeightKg,
        estimatedFee,
        pickupAddress: data.pickupAddress,
        serviceAreaId: activeArea._id,
        serviceArea: activeArea.name,
        preferredDate: data.preferredDate,
        timeSlot: data.timeSlot,
        instructions: data.instructions,
        status: COLLECTION_STATUSES.REQUESTED,
        paymentStatus: PAYMENT_STATUSES.UNPAID,
        createdAt: now,
        updatedAt: now,
      };

      try {
        const result = await collectionsCol.insertOne(doc);
        await notifyAdmins({
          type: NOTIFICATION_TYPES.COLLECTION_REQUESTED,
          title: 'New Collection Request',
          message: `Collection request ${doc.requestNumber} was submitted for ${doc.serviceArea}.`,
          relatedRequestId: result.insertedId,
          dedupeKeyPrefix: `req-created-${result.insertedId}`,
        });
        return res.status(201).json({
          message: 'Collection request created',
          collection: { _id: result.insertedId, ...doc },
        });
      } catch (err) {
        if (err && err.code === 11000 && attempt < 2) {
          continue;
        }
        throw err;
      }
    }

    return res.status(500).json({ error: 'Failed to generate a unique request number' });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to create collection request' });
  }
});

// Customer: list own collection requests with search, filtering, sorting, and pagination
router.get('/my', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  try {
    const query = { customerId: req.user.id };

    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      const status = req.query.status.trim().toUpperCase();
      if (!VALID_COLLECTION_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid status filter' });
      }
      query.status = status;
    }

    if (typeof req.query.paymentStatus === 'string' && req.query.paymentStatus.trim()) {
      const paymentStatus = req.query.paymentStatus.trim().toUpperCase();
      if (!VALID_PAYMENT_STATUSES.has(paymentStatus)) {
        return res.status(400).json({ error: 'Invalid paymentStatus filter' });
      }
      query.paymentStatus = paymentStatus;
    }

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      query.$or = [
        { requestNumber: regex },
        { pickupAddress: regex },
        { serviceArea: regex },
        { 'items.categoryName': regex },
      ];
    }

    const sortBy =
      typeof req.query.sortBy === 'string' && ALLOWED_SORT_FIELDS.has(req.query.sortBy)
        ? req.query.sortBy
        : 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const collectionsCol = await getCollectionsCollection();
    const [collections, total] = await Promise.all([
      collectionsCol
        .find(query)
        .sort({ [sortBy]: sortOrder })
        .skip(skip)
        .limit(limit)
        .toArray(),
      collectionsCol.countDocuments(query),
    ]);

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
    return res.status(500).json({ error: 'Failed to fetch collection requests' });
  }
});

// Customer: dashboard statistics computed only from own records — must come before /my/:id
router.get('/my/stats', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  try {
    const [collectionsCol, paymentsCol] = await Promise.all([
      getCollectionsCollection(),
      getPaymentsCollection(),
    ]);

    const [collectionAggResult, paymentAggResult] = await Promise.all([
      collectionsCol
        .aggregate([
          { $match: { customerId: req.user.id } },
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
                          {
                            $let: {
                              vars: {
                                itemActualWeight: {
                                  $sum: {
                                    $map: {
                                      input: { $ifNull: ['$items', []] },
                                      as: 'item',
                                      in: { $ifNull: ['$$item.actualWeightKg', 0] },
                                    },
                                  },
                                },
                              },
                              in: {
                                $cond: [
                                  { $gt: ['$$itemActualWeight', 0] },
                                  '$$itemActualWeight',
                                  { $ifNull: ['$finalWeightKg', 0] },
                                ],
                              },
                            },
                          },
                          0,
                        ],
                      },
                    },
                    totalEstimatedFee: {
                      $sum: {
                        $cond: [
                          { $ne: ['$status', COLLECTION_STATUSES.CANCELLED] },
                          { $ifNull: ['$estimatedFee', 0] },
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
                {
                  $project: {
                    requestNumber: 1,
                    serviceArea: 1,
                    status: 1,
                    paymentStatus: 1,
                    preferredDate: 1,
                    timeSlot: 1,
                    totalEstimatedWeightKg: 1,
                    finalWeightKg: 1,
                    estimatedFee: 1,
                    finalFee: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    collectedAt: 1,
                  },
                },
              ],
            },
          },
        ])
        .toArray(),
      paymentsCol
        .aggregate([
          { $match: { customerId: req.user.id, status: PAYMENT_STATUSES.PAID } },
          {
            $group: {
              _id: null,
              totalAmountPaid: { $sum: { $ifNull: ['$amount', 0] } },
            },
          },
        ])
        .toArray(),
    ]);

    const agg = collectionAggResult[0] || {};
    const summary = (agg.summary && agg.summary[0]) || null;
    const paySummary = (paymentAggResult && paymentAggResult[0]) || null;
    const totalAmountPaid = Number(((paySummary && paySummary.totalAmountPaid) || 0).toFixed(2));

    const stats = summary
      ? {
          totalRequests: summary.totalRequests,
          pendingRequests: summary.requestedCount,
          scheduledPickups: summary.scheduledCount,
          activeRequests:
            summary.requestedCount +
            summary.approvedCount +
            summary.scheduledCount +
            summary.assignedCount +
            summary.collectedCount,
          completedRequests: summary.completedRequests,
          completedCollections: summary.completedRequests,
          cancelledRequests: summary.cancelledRequests,
          unpaidRequests: summary.unpaidRequests,
          totalEstimatedWeightKg: Number((summary.totalEstimatedWeightKg || 0).toFixed(2)),
          totalCollectedWeightKg: Number((summary.totalCollectedWeightKg || 0).toFixed(2)),
          totalEstimatedFee: Number((summary.totalEstimatedFee || 0).toFixed(2)),
          totalAmountPaid,
          statusBreakdown: {
            REQUESTED: summary.requestedCount,
            APPROVED: summary.approvedCount,
            SCHEDULED: summary.scheduledCount,
            ASSIGNED: summary.assignedCount,
            COLLECTED: summary.collectedCount,
            COMPLETED: summary.completedRequests,
            CANCELLED: summary.cancelledRequests,
          },
          recentRequests: agg.recentRequests || [],
        }
      : {
          totalRequests: 0,
          pendingRequests: 0,
          scheduledPickups: 0,
          activeRequests: 0,
          completedRequests: 0,
          completedCollections: 0,
          cancelledRequests: 0,
          unpaidRequests: 0,
          totalEstimatedWeightKg: 0,
          totalCollectedWeightKg: 0,
          totalEstimatedFee: 0,
          totalAmountPaid,
          statusBreakdown: {
            REQUESTED: 0,
            APPROVED: 0,
            SCHEDULED: 0,
            ASSIGNED: 0,
            COLLECTED: 0,
            COMPLETED: 0,
            CANCELLED: 0,
          },
          recentRequests: [],
        };

    return res.status(200).json({ stats });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch collection statistics' });
  }
});

// Customer: get single own collection request by ID
router.get('/my/:id', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const collection = await collectionsCol.findOne({
      _id: new ObjectId(id),
      customerId: req.user.id,
    });

    if (!collection) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    return res.status(200).json({ collection });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch collection request' });
  }
});

// Customer: get recycling summary for own collected/completed collection request
router.get('/my/:id/recycling', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const collection = await collectionsCol.findOne({
      _id: new ObjectId(id),
      customerId: req.user.id,
    });

    if (!collection) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (!RECYCLING_ELIGIBLE_STATUSES.has(collection.status)) {
      return res.status(400).json({
        error: `Recycling summary is not available for requests in ${collection.status} status`,
      });
    }

    const items = normalizeRecyclingItems(collection.items);
    const recyclingSummary = computeRecyclingSummary(items);

    return res.status(200).json({
      requestId: collection._id,
      requestNumber: collection.requestNumber,
      status: collection.status,
      recyclingSummary,
      items: items.map((item) => ({
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        actualWeightKg: item.actualWeightKg ?? 0,
        recyclableWeightKg: item.recyclableWeightKg,
        nonRecyclableWeightKg: item.nonRecyclableWeightKg,
        processingStatus: item.processingStatus,
        processingNotes: item.processingNotes,
        processedAt: item.processedAt,
      })),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch recycling summary' });
  }
});

// Customer: cancel own collection request if in REQUESTED, APPROVED, or SCHEDULED status
router.patch('/my/:id/cancel', requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  let cancellationReason = '';
  if (req.body && req.body.cancellationReason !== undefined) {
    if (typeof req.body.cancellationReason !== 'string') {
      return res.status(400).json({ error: 'cancellationReason must be a string' });
    }
    cancellationReason = req.body.cancellationReason.trim();
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const objectId = new ObjectId(id);

    const existing = await collectionsCol.findOne({
      _id: objectId,
      customerId: req.user.id,
    });

    if (!existing) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (!CANCELLABLE_STATUSES.has(existing.status)) {
      return res.status(400).json({
        error: `Cannot cancel collection request in ${existing.status} status`,
      });
    }

    const now = new Date();
    const updateFields = {
      status: COLLECTION_STATUSES.CANCELLED,
      cancelledAt: now,
      updatedAt: now,
    };
    if (cancellationReason) {
      updateFields.cancellationReason = cancellationReason;
    }

    const updated = await collectionsCol.findOneAndUpdate(
      {
        _id: objectId,
        customerId: req.user.id,
        status: { $in: Array.from(CANCELLABLE_STATUSES) },
      },
      { $set: updateFields },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(400).json({ error: 'Collection request can no longer be cancelled' });
    }

    return res.status(200).json({
      message: 'Collection request cancelled',
      collection: updated,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to cancel collection request' });
  }
});

module.exports = router;
