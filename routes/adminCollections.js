const express = require('express');
const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const { NOTIFICATION_TYPES, createNotification } = require('../models/notification');
const {
  COLLECTION_STATUSES,
  VALID_COLLECTION_STATUSES,
  VALID_PAYMENT_STATUSES,
  getCollectionsCollection,
  escapeRegex,
} = require('../models/collectionRequest');

const router = express.Router();

const ALLOWED_SORT_FIELDS = new Set([
  'createdAt',
  'preferredDate',
  'estimatedFee',
  'finalFee',
  'status',
  'totalEstimatedWeightKg',
]);

const REJECTABLE_STATUSES = new Set([
  COLLECTION_STATUSES.REQUESTED,
  COLLECTION_STATUSES.APPROVED,
  COLLECTION_STATUSES.SCHEDULED,
  COLLECTION_STATUSES.ASSIGNED,
]);

const ASSIGNABLE_STATUSES = new Set([
  COLLECTION_STATUSES.APPROVED,
  COLLECTION_STATUSES.ASSIGNED,
  COLLECTION_STATUSES.SCHEDULED,
]);

/**
 * Aggregation stages that attach non-sensitive customer and assigned operator details.
 */
function buildUserLookupStages() {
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

// Admin: list all collection requests with search, filtering, sorting, and pagination
router.get('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const baseMatch = {};

    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      const status = req.query.status.trim().toUpperCase();
      if (!VALID_COLLECTION_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid status filter' });
      }
      baseMatch.status = status;
    }

    if (typeof req.query.paymentStatus === 'string' && req.query.paymentStatus.trim()) {
      const paymentStatus = req.query.paymentStatus.trim().toUpperCase();
      if (!VALID_PAYMENT_STATUSES.has(paymentStatus)) {
        return res.status(400).json({ error: 'Invalid paymentStatus filter' });
      }
      baseMatch.paymentStatus = paymentStatus;
    }

    if (typeof req.query.operatorId === 'string' && req.query.operatorId.trim()) {
      const operatorId = req.query.operatorId.trim();
      const operatorFilter = [{ assignedOperatorId: operatorId }];
      if (isValidObjectId(operatorId)) {
        operatorFilter.push({ assignedOperatorId: new ObjectId(operatorId) });
      }
      baseMatch.$or = operatorFilter;
    }

    const sortBy =
      typeof req.query.sortBy === 'string' && ALLOWED_SORT_FIELDS.has(req.query.sortBy)
        ? req.query.sortBy
        : 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const pipeline = [{ $match: baseMatch }, ...buildUserLookupStages()];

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
    return res.status(500).json({ error: 'Failed to fetch collection requests' });
  }
});

// Admin: get full details of a single collection request
router.get('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const [collection] = await collectionsCol
      .aggregate([{ $match: { _id: new ObjectId(id) } }, ...buildUserLookupStages()])
      .toArray();

    if (!collection) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    return res.status(200).json({ collection });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch collection request details' });
  }
});

// Admin: approve or reject a collection request
router.patch('/:id/status', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  const rawStatus =
    req.body && typeof req.body.status === 'string' ? req.body.status.trim().toUpperCase() : '';
  if (!rawStatus) {
    return res.status(400).json({ error: 'status is required' });
  }

  const isApproval = rawStatus === COLLECTION_STATUSES.APPROVED;
  const isRejection = rawStatus === 'REJECTED' || rawStatus === COLLECTION_STATUSES.CANCELLED;

  if (!isApproval && !isRejection) {
    return res.status(400).json({
      error: 'Admin status update only supports APPROVED or REJECTED/CANCELLED',
    });
  }

  const rawReason =
    req.body && req.body.rejectionReason !== undefined
      ? req.body.rejectionReason
      : req.body && req.body.reason;
  const rejectionReason = typeof rawReason === 'string' ? rawReason.trim() : '';

  if (isRejection && !rejectionReason) {
    return res.status(400).json({ error: 'rejectionReason is required when rejecting a request' });
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const objectId = new ObjectId(id);
    const existing = await collectionsCol.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (
      existing.status === COLLECTION_STATUSES.COMPLETED ||
      existing.status === COLLECTION_STATUSES.CANCELLED
    ) {
      return res.status(400).json({
        error: `Cannot modify collection request in ${existing.status} status`,
      });
    }

    if (isApproval && existing.status !== COLLECTION_STATUSES.REQUESTED) {
      return res.status(400).json({
        error: `Cannot approve collection request in ${existing.status} status`,
      });
    }

    if (isRejection && !REJECTABLE_STATUSES.has(existing.status)) {
      return res.status(400).json({
        error: `Cannot reject collection request in ${existing.status} status`,
      });
    }

    const now = new Date();
    const updateFields = isApproval
      ? {
          status: COLLECTION_STATUSES.APPROVED,
          approvedAt: now,
          approvedBy: req.user.id,
          updatedAt: now,
        }
      : {
          status: COLLECTION_STATUSES.CANCELLED,
          rejectionReason,
          rejectedAt: now,
          rejectedBy: req.user.id,
          updatedAt: now,
        };

    const allowedCurrentStatuses = isApproval
      ? [COLLECTION_STATUSES.REQUESTED]
      : Array.from(REJECTABLE_STATUSES);

    const updated = await collectionsCol.findOneAndUpdate(
      { _id: objectId, status: { $in: allowedCurrentStatuses } },
      { $set: updateFields },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(400).json({ error: 'Collection request status could not be updated' });
    }

    await createNotification({
      userId: updated.customerId,
      type: isApproval
        ? NOTIFICATION_TYPES.COLLECTION_APPROVED
        : NOTIFICATION_TYPES.COLLECTION_REJECTED,
      title: isApproval ? 'Collection Request Approved' : 'Collection Request Rejected',
      message: isApproval
        ? `Your collection request ${updated.requestNumber} has been approved.`
        : `Your collection request ${updated.requestNumber} was rejected: ${rejectionReason}`,
      relatedRequestId: updated._id,
      dedupeKey: `req-status-${updated._id}-${updated.status}`,
    });

    return res.status(200).json({
      message: isApproval ? 'Collection request approved' : 'Collection request rejected',
      collection: updated,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update collection request status' });
  }
});

// Admin: assign or reassign a valid operator to a collection request
router.patch('/:id/assign', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  const operatorId =
    req.body && typeof req.body.operatorId === 'string' ? req.body.operatorId.trim() : '';
  if (!isValidObjectId(operatorId)) {
    return res.status(400).json({ error: 'Valid operatorId is required' });
  }

  try {
    const db = getDB();
    const operator = await db.collection('user').findOne(
      { _id: new ObjectId(operatorId), role: ROLES.OPERATOR, isActive: { $ne: false } },
      { projection: { _id: 1, name: 1, email: 1, role: 1 } }
    );

    if (!operator) {
      return res.status(400).json({ error: 'Selected user is not a valid operator account' });
    }

    const collectionsCol = await getCollectionsCollection();
    const objectId = new ObjectId(id);
    const existing = await collectionsCol.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (!ASSIGNABLE_STATUSES.has(existing.status)) {
      return res.status(400).json({
        error: `Cannot assign operator to request in ${existing.status} status`,
      });
    }

    const nextStatus =
      existing.status === COLLECTION_STATUSES.APPROVED
        ? COLLECTION_STATUSES.ASSIGNED
        : existing.status;

    const now = new Date();
    const updated = await collectionsCol.findOneAndUpdate(
      { _id: objectId, status: { $in: Array.from(ASSIGNABLE_STATUSES) } },
      {
        $set: {
          assignedOperatorId: String(operator._id),
          assignedAt: now,
          assignedBy: req.user.id,
          status: nextStatus,
          updatedAt: now,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(400).json({ error: 'Collection request could not be assigned' });
    }

    await createNotification({
      userId: updated.assignedOperatorId,
      type: NOTIFICATION_TYPES.OPERATOR_ASSIGNED,
      title: 'New Pickup Assignment',
      message: `You have been assigned to collection request ${updated.requestNumber}.`,
      relatedRequestId: updated._id,
      dedupeKey: `req-assigned-${updated._id}-${updated.assignedOperatorId}-${now.getTime()}`,
    });

    return res.status(200).json({
      message: 'Operator assigned',
      collection: updated,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to assign operator' });
  }
});

module.exports = router;
