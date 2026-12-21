const express = require('express');
const { ObjectId } = require('mongodb');
const { requireAuth } = require('../middleware/auth');
const { isValidObjectId } = require('../models/wasteCategory');
const { getNotificationsCollection } = require('../models/notification');

const router = express.Router();

// Authenticated user: list own notifications with pagination
router.get('/', requireAuth, async (req, res) => {
  try {
    const query = { userId: req.user.id };

    if (req.query.isRead === 'true') {
      query.isRead = true;
    } else if (req.query.isRead === 'false') {
      query.isRead = false;
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const notificationsCol = await getNotificationsCollection();
    const [notifications, total] = await Promise.all([
      notificationsCol
        .find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      notificationsCol.countDocuments(query),
    ]);

    return res.status(200).json({
      notifications,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

// Authenticated user: unread notification count
router.get('/unread-count', requireAuth, async (req, res) => {
  try {
    const notificationsCol = await getNotificationsCollection();
    const unreadCount = await notificationsCol.countDocuments({
      userId: req.user.id,
      isRead: false,
    });

    return res.status(200).json({ unreadCount });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to fetch unread notification count' });
  }
});

// Authenticated user: mark all own notifications as read — must come before /:id/read
router.patch('/read-all', requireAuth, async (req, res) => {
  try {
    const notificationsCol = await getNotificationsCollection();
    const result = await notificationsCol.updateMany(
      { userId: req.user.id, isRead: false },
      { $set: { isRead: true } }
    );

    return res.status(200).json({
      message: 'All notifications marked as read',
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to mark notifications as read' });
  }
});

// Authenticated user: mark a single own notification as read
router.patch('/:id/read', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid notification ID' });
  }

  try {
    const notificationsCol = await getNotificationsCollection();
    const updated = await notificationsCol.findOneAndUpdate(
      { _id: new ObjectId(id), userId: req.user.id },
      { $set: { isRead: true } },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Notification not found' });
    }

    return res.status(200).json({ notification: updated });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to mark notification as read' });
  }
});

module.exports = router;
