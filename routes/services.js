const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const {
  getServicesCollection,
  isValidObjectId,
  buildExactRegex,
  validateCreateService,
  validateUpdateService,
} = require('../models/service');

const router = express.Router();

// Public: list active services only
router.get('/', async (req, res) => {
  try {
    const services = await getServicesCollection()
      .find({ isActive: true })
      .sort({ name: 1 })
      .toArray();

    return res.status(200).json({ services });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch services' });
  }
});

// Admin: list all services (active and inactive) — must come before /:id
router.get('/admin', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const services = await getServicesCollection()
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ services });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch services' });
  }
});

// Public: get active service details by ID
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service ID' });
  }

  try {
    const service = await getServicesCollection().findOne({
      _id: new ObjectId(id),
      isActive: true,
    });

    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    return res.status(200).json({ service });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch service' });
  }
});

// Admin: create a new service
router.post('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { errors, data } = validateCreateService(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getServicesCollection();
    const existing = await collection.findOne(
      { name: buildExactRegex(data.name) },
      { projection: { _id: 1 } }
    );

    if (existing) {
      return res.status(409).json({ error: 'Service with this name already exists' });
    }

    const result = await collection.insertOne(data);
    const service = { _id: result.insertedId, ...data };

    return res.status(201).json({ message: 'Service created', service });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to create service' });
  }
});

// Admin: update service details
router.patch('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service ID' });
  }

  const { errors, data } = validateUpdateService(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getServicesCollection();
    const objectId = new ObjectId(id);

    if (data.name) {
      const duplicate = await collection.findOne(
        { name: buildExactRegex(data.name), _id: { $ne: objectId } },
        { projection: { _id: 1 } }
      );
      if (duplicate) {
        return res.status(409).json({ error: 'Service with this name already exists' });
      }
    }

    const updated = await collection.findOneAndUpdate(
      { _id: objectId },
      { $set: data },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Service not found' });
    }

    return res.status(200).json({ message: 'Service updated', service: updated });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update service' });
  }
});

// Admin: activate or deactivate a service
router.patch('/:id/status', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service ID' });
  }

  if (!req.body || typeof req.body.isActive !== 'boolean') {
    return res.status(400).json({ error: 'isActive boolean is required' });
  }

  try {
    const updated = await getServicesCollection().findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { isActive: req.body.isActive, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Service not found' });
    }

    return res.status(200).json({
      message: `Service ${req.body.isActive ? 'activated' : 'deactivated'}`,
      service: updated,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update service status' });
  }
});

// Admin: delete a service
router.delete('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid service ID' });
  }

  try {
    const result = await getServicesCollection().deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Service not found' });
    }

    return res.status(200).json({ message: 'Service deleted', deleted: true });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete service' });
  }
});

module.exports = router;
