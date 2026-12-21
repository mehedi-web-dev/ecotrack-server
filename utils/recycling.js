const { ObjectId } = require('mongodb');
const { ROLES } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const { NOTIFICATION_TYPES, createNotification, notifyAdmins } = require('../models/notification');
const {
  RECYCLING_STATUSES,
  VALID_RECYCLING_STATUSES,
  RECYCLING_ELIGIBLE_STATUSES,
  getCollectionsCollection,
  escapeRegex,
  validateRecyclingUpdateInput,
} = require('../models/collectionRequest');

const ALLOWED_SORT_FIELDS = new Set(['createdAt', 'collectedAt', 'finalWeightKg', 'updatedAt']);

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

function normalizeRecyclingItems(items = []) {
  return items.map((item) => ({
    ...item,
    recyclableWeightKg: item.recyclableWeightKg ?? 0,
    nonRecyclableWeightKg: item.nonRecyclableWeightKg ?? 0,
    processingStatus: item.processingStatus || RECYCLING_STATUSES.PENDING,
    processingNotes: item.processingNotes || '',
    processedAt: item.processedAt || null,
    processedBy: item.processedBy || null,
  }));
}

function computeOverallProcessingStatus(items = []) {
  if (items.length === 0) {
    return RECYCLING_STATUSES.PENDING;
  }
  const allProcessed = items.every(
    (item) => (item.processingStatus || RECYCLING_STATUSES.PENDING) === RECYCLING_STATUSES.PROCESSED
  );
  return allProcessed ? RECYCLING_STATUSES.PROCESSED : RECYCLING_STATUSES.PENDING;
}

function computeRecyclingSummary(items = []) {
  const normalized = normalizeRecyclingItems(items);
  let totalCollectedWeightKg = 0;
  let totalRecyclableWeightKg = 0;
  let totalNonRecyclableWeightKg = 0;
  let processedItemsCount = 0;

  for (const item of normalized) {
    totalCollectedWeightKg += Number(item.actualWeightKg || 0);
    totalRecyclableWeightKg += Number(item.recyclableWeightKg || 0);
    totalNonRecyclableWeightKg += Number(item.nonRecyclableWeightKg || 0);
    if (item.processingStatus === RECYCLING_STATUSES.PROCESSED) {
      processedItemsCount += 1;
    }
  }

  totalCollectedWeightKg = Number(totalCollectedWeightKg.toFixed(2));
  totalRecyclableWeightKg = Number(totalRecyclableWeightKg.toFixed(2));
  totalNonRecyclableWeightKg = Number(totalNonRecyclableWeightKg.toFixed(2));

  const recyclableRatePercent =
    totalCollectedWeightKg > 0
      ? Number(((totalRecyclableWeightKg / totalCollectedWeightKg) * 100).toFixed(2))
      : 0;

  return {
    recyclingStatus: computeOverallProcessingStatus(normalized),
    totalItemsCount: normalized.length,
    processedItemsCount,
    totalCollectedWeightKg,
    totalRecyclableWeightKg,
    totalNonRecyclableWeightKg,
    recyclableRatePercent,
  };
}

/**
 * Shared handler for listing collected requests/items for operator or admin recycling views.
 */
async function listRecyclingRequests(req, res, { scopeByOperator }) {
  try {
    const baseMatch = {
      status: { $in: Array.from(RECYCLING_ELIGIBLE_STATUSES) },
    };

    if (scopeByOperator && req.user.role === ROLES.OPERATOR) {
      const opMatches = [{ assignedOperatorId: req.user.id }];
      if (isValidObjectId(req.user.id)) {
        opMatches.push({ assignedOperatorId: new ObjectId(req.user.id) });
      }
      baseMatch.$or = opMatches;
    } else if (typeof req.query.operatorId === 'string' && req.query.operatorId.trim()) {
      const opId = req.query.operatorId.trim();
      const opMatches = [{ assignedOperatorId: opId }];
      if (isValidObjectId(opId)) {
        opMatches.push({ assignedOperatorId: new ObjectId(opId) });
      }
      baseMatch.$or = opMatches;
    }

    let processingFilter = '';
    if (typeof req.query.processingStatus === 'string' && req.query.processingStatus.trim()) {
      processingFilter = req.query.processingStatus.trim().toUpperCase();
      if (!VALID_RECYCLING_STATUSES.has(processingFilter)) {
        return res.status(400).json({ error: 'Invalid processingStatus filter' });
      }
    }

    const sortBy =
      typeof req.query.sortBy === 'string' && ALLOWED_SORT_FIELDS.has(req.query.sortBy)
        ? req.query.sortBy
        : 'collectedAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const pipeline = [{ $match: baseMatch }, ...buildUserLookupStages()];

    if (processingFilter === RECYCLING_STATUSES.PENDING) {
      pipeline.push({
        $match: {
          items: {
            $elemMatch: {
              $or: [
                { processingStatus: RECYCLING_STATUSES.PENDING },
                { processingStatus: { $exists: false } },
              ],
            },
          },
        },
      });
    } else if (processingFilter === RECYCLING_STATUSES.PROCESSED) {
      pipeline.push({
        $match: {
          'items.0': { $exists: true },
          items: {
            $not: {
              $elemMatch: {
                $or: [
                  { processingStatus: RECYCLING_STATUSES.PENDING },
                  { processingStatus: { $exists: false } },
                ],
              },
            },
          },
        },
      });
    }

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
        records: [{ $sort: { [sortBy]: sortOrder } }, { $skip: skip }, { $limit: limit }],
        totalCount: [{ $count: 'total' }],
      },
    });

    const collectionsCol = await getCollectionsCollection();
    const [result] = await collectionsCol.aggregate(pipeline).toArray();

    const rawRecords = result ? result.records : [];
    const records = rawRecords.map((record) => {
      const items = normalizeRecyclingItems(record.items);
      const recyclingSummary = computeRecyclingSummary(items);
      return {
        ...record,
        items,
        recyclingStatus: recyclingSummary.recyclingStatus,
        recyclingSummary,
      };
    });

    const total = result && result.totalCount[0] ? result.totalCount[0].total : 0;

    return res.status(200).json({
      records,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch recycling records' });
  }
}

/**
 * Shared handler for updating item-level recycling processing status on a collected request.
 */
async function updateRecyclingStatus(req, res, { allowRevertToPending, scopeByOperator }) {
  const { requestId } = req.params;
  if (!isValidObjectId(requestId)) {
    return res.status(400).json({ error: 'Invalid collection request ID' });
  }

  const { errors, data } = validateRecyclingUpdateInput(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collectionsCol = await getCollectionsCollection();
    const objectId = new ObjectId(requestId);
    const query = { _id: objectId };

    if (scopeByOperator && req.user.role === ROLES.OPERATOR) {
      const opMatches = [{ assignedOperatorId: req.user.id }];
      if (isValidObjectId(req.user.id)) {
        opMatches.push({ assignedOperatorId: new ObjectId(req.user.id) });
      }
      query.$or = opMatches;
    }

    const existing = await collectionsCol.findOne(query);
    if (!existing) {
      return res.status(404).json({ error: 'Collection request not found' });
    }

    if (!RECYCLING_ELIGIBLE_STATUSES.has(existing.status)) {
      return res.status(400).json({
        error: `Cannot process recycling for request in ${existing.status} status`,
      });
    }

    const existingItemMap = new Map(
      (existing.items || []).map((item) => [String(item.categoryId), item])
    );

    const unknownItems = data.items.filter((item) => !existingItemMap.has(item.categoryId));
    if (unknownItems.length > 0) {
      return res.status(400).json({
        error: 'All submitted item IDs must belong to the collection request',
      });
    }

    if (!allowRevertToPending) {
      const invalidRevert = data.items.find((submitted) => {
        const current = existingItemMap.get(submitted.categoryId);
        const currentStatus = current.processingStatus || RECYCLING_STATUSES.PENDING;
        return (
          currentStatus === RECYCLING_STATUSES.PROCESSED &&
          submitted.processingStatus === RECYCLING_STATUSES.PENDING
        );
      });

      if (invalidRevert) {
        return res.status(400).json({
          error: 'Operators cannot revert already processed items back to PENDING',
        });
      }
    }

    const WEIGHT_TOLERANCE = 0.01;
    for (const submitted of data.items) {
      const current = existingItemMap.get(submitted.categoryId);
      const actualWeightKg = Number(current.actualWeightKg || 0);
      if (
        submitted.recyclableWeightKg !== undefined &&
        submitted.nonRecyclableWeightKg !== undefined
      ) {
        const sum = submitted.recyclableWeightKg + submitted.nonRecyclableWeightKg;
        if (Math.abs(sum - actualWeightKg) > WEIGHT_TOLERANCE) {
          return res.status(400).json({
            error: `Recyclable and non-recyclable weights for ${current.categoryName} must equal actual collected weight (${actualWeightKg} kg)`,
          });
        }
      }
    }

    const submittedMap = new Map(data.items.map((item) => [item.categoryId, item]));
    const now = new Date();

    const updatedItems = (existing.items || []).map((item) => {
      const catId = String(item.categoryId);
      const submitted = submittedMap.get(catId);
      if (!submitted) {
        return {
          ...item,
          recyclableWeightKg: item.recyclableWeightKg ?? 0,
          nonRecyclableWeightKg: item.nonRecyclableWeightKg ?? 0,
          processingStatus: item.processingStatus || RECYCLING_STATUSES.PENDING,
          processingNotes: item.processingNotes || '',
          processedAt: item.processedAt || null,
          processedBy: item.processedBy || null,
        };
      }

      const nextItem = {
        ...item,
        processingStatus: submitted.processingStatus,
        processingUpdatedAt: now,
        processingUpdatedBy: req.user.id,
      };

      if (submitted.processingStatus === RECYCLING_STATUSES.PROCESSED) {
        nextItem.recyclableWeightKg = submitted.recyclableWeightKg;
        nextItem.nonRecyclableWeightKg = submitted.nonRecyclableWeightKg;
        nextItem.processedAt = now;
        nextItem.processedBy = req.user.id;
      } else {
        nextItem.recyclableWeightKg =
          submitted.recyclableWeightKg !== undefined ? submitted.recyclableWeightKg : 0;
        nextItem.nonRecyclableWeightKg =
          submitted.nonRecyclableWeightKg !== undefined ? submitted.nonRecyclableWeightKg : 0;
        nextItem.processedAt = null;
        nextItem.processedBy = null;
      }

      if (submitted.processingNotes) {
        nextItem.processingNotes = submitted.processingNotes;
      } else if (nextItem.processingNotes === undefined) {
        nextItem.processingNotes = '';
      }

      return nextItem;
    });

    const summary = computeRecyclingSummary(updatedItems);

    const updated = await collectionsCol.findOneAndUpdate(
      {
        ...query,
        status: { $in: Array.from(RECYCLING_ELIGIBLE_STATUSES) },
      },
      {
        $set: {
          items: updatedItems,
          totalRecyclableWeightKg: summary.totalRecyclableWeightKg,
          totalNonRecyclableWeightKg: summary.totalNonRecyclableWeightKg,
          recyclingStatus: summary.recyclingStatus,
          updatedAt: now,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(400).json({ error: 'Recycling status could not be updated' });
    }

    const overallStatus = summary.recyclingStatus;
    if (overallStatus === RECYCLING_STATUSES.PROCESSED) {
      await createNotification({
        userId: updated.customerId,
        type: NOTIFICATION_TYPES.RECYCLING_COMPLETED,
        title: 'Recycling Completed',
        message: `All waste items for ${updated.requestNumber} have been processed for recycling.`,
        relatedRequestId: updated._id,
        dedupeKey: `recy-cust-${updated._id}`,
      });

      await notifyAdmins({
        type: NOTIFICATION_TYPES.RECYCLING_COMPLETED,
        title: 'Recycling Processing Completed',
        message: `All waste items for ${updated.requestNumber} are now marked PROCESSED.`,
        relatedRequestId: updated._id,
        dedupeKeyPrefix: `recy-adm-${updated._id}`,
      });
    }

    return res.status(200).json({
      message: 'Recycling status updated',
      record: {
        ...updated,
        recyclingStatus: overallStatus,
        recyclingSummary: summary,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update recycling status' });
  }
}

module.exports = {
  listRecyclingRequests,
  updateRecyclingStatus,
  normalizeRecyclingItems,
  computeRecyclingSummary,
};
