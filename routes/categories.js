const express = require('express');
const { ObjectId } = require('mongodb');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const {
  getCategoriesCollection,
  isValidObjectId,
  buildNameRegex,
  validateCreateCategory,
  validateUpdateCategory,
  isCategoryUsedInCollections,
} = require('../models/wasteCategory');

const router = express.Router();

// Public: list active waste categories only
router.get('/', async (req, res) => {
  try {
    const categories = await getCategoriesCollection()
      .find({ isActive: true })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ categories });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

// Admin: list all waste categories (active and inactive) — must come before /:id
router.get('/admin', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  try {
    const categories = await getCategoriesCollection()
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ categories });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

// Public: get active waste category details by ID
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid category ID' });
  }

  try {
    const category = await getCategoriesCollection().findOne({
      _id: new ObjectId(id),
      isActive: true,
    });

    if (!category) {
      return res.status(404).json({ error: 'Category not found' });
    }

    return res.status(200).json({ category });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch category' });
  }
});

// Admin: create a new waste category
router.post('/', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { errors, data } = validateCreateCategory(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getCategoriesCollection();
    const existing = await collection.findOne(
      { name: buildNameRegex(data.name) },
      { projection: { _id: 1 } }
    );

    if (existing) {
      return res.status(409).json({ error: 'Category with this name already exists' });
    }

    const result = await collection.insertOne(data);
    const category = { _id: result.insertedId, ...data };

    return res.status(201).json({ message: 'Category created', category });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to create category' });
  }
});

// Admin: update a waste category
router.patch('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid category ID' });
  }

  const { errors, data } = validateUpdateCategory(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'Validation failed', details: errors });
  }

  try {
    const collection = getCategoriesCollection();
    const objectId = new ObjectId(id);

    if (data.name) {
      const duplicate = await collection.findOne(
        { name: buildNameRegex(data.name), _id: { $ne: objectId } },
        { projection: { _id: 1 } }
      );
      if (duplicate) {
        return res.status(409).json({ error: 'Category with this name already exists' });
      }
    }

    const updated = await collection.findOneAndUpdate(
      { _id: objectId },
      { $set: data },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Category not found' });
    }

    return res.status(200).json({ message: 'Category updated', category: updated });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to update category' });
  }
});

// Admin: delete category if unused, or deactivate if referenced in collection records
router.delete('/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid category ID' });
  }

  try {
    const collection = getCategoriesCollection();
    const objectId = new ObjectId(id);

    const existing = await collection.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ error: 'Category not found' });
    }

    const isUsed = await isCategoryUsedInCollections(id);
    if (isUsed) {
      const deactivated = await collection.findOneAndUpdate(
        { _id: objectId },
        { $set: { isActive: false, updatedAt: new Date() } },
        { returnDocument: 'after' }
      );

      return res.status(200).json({
        message: 'Category is used in collection records and was deactivated instead',
        deactivated: true,
        category: deactivated,
      });
    }

    await collection.deleteOne({ _id: objectId });
    return res.status(200).json({
      message: 'Category deleted',
      deleted: true,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to delete category' });
  }
});

module.exports = router;
