const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const {
  getAreasCollection,
  isValidObjectId,
  buildExactRegex,
  validateCreateArea,
  validateUpdateArea,
  isAreaUsedInCollections,
} = require('../models/serviceArea');

const router = express.Router();

// Public: list active service areas only
router.get('/', async (req, res) => {
  try {
    const areas = await getAreasCollection()
      .find({ isActive: true })
      .sort({ city: 1, name: 1 })
      .toArray();

    return res.status(200).json({ areas });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch service areas' });
  }
});

// Admin: list all service areas (active and inactive)
router.get('/admin', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const areas = await getAreasCollection()
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ areas });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch service areas' });
  }
});

// Admin: create a new service area
router.post('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { errors, data } = validateCreateArea(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getAreasCollection();
    const existing = await collection.findOne(
      { name: buildExactRegex(data.name), city: buildExactRegex(data.city) },
      { projection: { _id: 1 } }
    );

    if (existing) {
      return res.status(409).json({
        error: 'Service area with this name already exists in this city',
      });
    }

    const result = await collection.insertOne(data);
    const area = { _id: result.insertedId, ...data };

    return res.status(201).json({ message: 'Service area created', area });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to create service area' });
  }
});

// Admin: update a service area
router.patch('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service area ID' });
  }

  const { errors, data } = validateUpdateArea(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getAreasCollection();
    const objectId = new ObjectId(id);
    const existing = await collection.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({ error: 'Service area not found' });
    }

    if (data.name !== undefined || data.city !== undefined) {
      const targetName = data.name || existing.name;
      const targetCity = data.city || existing.city;

      const duplicate = await collection.findOne(
        {
          name: buildExactRegex(targetName),
          city: buildExactRegex(targetCity),
          _id: { $ne: objectId },
        },
        { projection: { _id: 1 } }
      );

      if (duplicate) {
        return res.status(409).json({
          error: 'Service area with this name already exists in this city',
        });
      }
    }

    const updated = await collection.findOneAndUpdate(
      { _id: objectId },
      { $set: data },
      { returnDocument: 'after' }
    );

    return res.status(200).json({ message: 'Service area updated', area: updated });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update service area' });
  }
});

// Admin: delete service area if unused, or deactivate if referenced in collection requests
router.delete('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service area ID' });
  }

  try {
    const collection = getAreasCollection();
    const objectId = new ObjectId(id);
    const existing = await collection.findOne({ _id: objectId });

    if (!existing) {
      return res.status(404).json({ error: 'Service area not found' });
    }

    const isUsed = await isAreaUsedInCollections(existing);
    if (isUsed) {
      const deactivated = await collection.findOneAndUpdate(
        { _id: objectId },
        { $set: { isActive: false, updatedAt: new Date() } },
        { returnDocument: 'after' }
      );

      return res.status(200).json({
        message: 'Service area is referenced by collection requests and was deactivated instead',
        deactivated: true,
        area: deactivated,
      });
    }

    await collection.deleteOne({ _id: objectId });
    return res.status(200).json({
      message: 'Service area deleted',
      deleted: true,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete service area' });
  }
});

module.exports = router;
