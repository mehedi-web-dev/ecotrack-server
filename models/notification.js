const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { ROLES } = require('../middleware/auth');

const COLLECTION_NAME = 'notifications';

const NOTIFICATION_TYPES = Object.freeze({
  COLLECTION_REQUESTED: 'COLLECTION_REQUESTED',
  COLLECTION_APPROVED: 'COLLECTION_APPROVED',
  COLLECTION_REJECTED: 'COLLECTION_REJECTED',
  OPERATOR_ASSIGNED: 'OPERATOR_ASSIGNED',
  PICKUP_SCHEDULED: 'PICKUP_SCHEDULED',
  WASTE_COLLECTED: 'WASTE_COLLECTED',
  PAYMENT_COMPLETED: 'PAYMENT_COMPLETED',
  RECYCLING_COMPLETED: 'RECYCLING_COMPLETED',
});

let indexEnsured = false;

async function getNotificationsCollection() {
  const collection = getDB().collection(COLLECTION_NAME);
  if (!indexEnsured) {
    await Promise.all([
      collection.createIndex({ userId: 1, createdAt: -1 }),
      collection.createIndex({ userId: 1, isRead: 1 }),
      collection.createIndex({ userId: 1, dedupeKey: 1 }, { unique: true, sparse: true }),
    ]);
    indexEnsured = true;
  }
  return collection;
}

/**
 * Creates a notification for a single user, ignoring duplicate dedupeKey conflicts.
 */
async function createNotification({
  userId,
  type,
  title,
  message,
  relatedRequestId = null,
  dedupeKey,
}) {
  if (!userId || !type || !title || !message) {
    return null;
  }

  try {
    const col = await getNotificationsCollection();
    const doc = {
      userId: String(userId),
      type,
      title,
      message,
      isRead: false,
      createdAt: new Date(),
    };

    if (relatedRequestId) {
      doc.relatedRequestId =
        relatedRequestId instanceof ObjectId
          ? relatedRequestId
          : ObjectId.isValid(String(relatedRequestId))
            ? new ObjectId(String(relatedRequestId))
            : String(relatedRequestId);
    }

    if (typeof dedupeKey === 'string' && dedupeKey.trim()) {
      doc.dedupeKey = dedupeKey.trim();
    }

    const result = await col.insertOne(doc);
    return { _id: result.insertedId, ...doc };
  } catch (error) {
    if (error && error.code === 11000) {
      return null;
    }
    console.error('Notification error:', error.message);
    return null;
  }
}

/**
 * Sends a notification to all active admin accounts.
 */
async function notifyAdmins({ type, title, message, relatedRequestId = null, dedupeKeyPrefix }) {
  try {
    const admins = await getDB()
      .collection('user')
      .find(
        { role: ROLES.ADMIN, isActive: { $ne: false } },
        { projection: { _id: 1 } }
      )
      .toArray();

    await Promise.all(
      admins.map((admin) => {
        const adminId = String(admin._id);
        return createNotification({
          userId: adminId,
          type,
          title,
          message,
          relatedRequestId,
          dedupeKey: dedupeKeyPrefix ? `${dedupeKeyPrefix}:${adminId}` : undefined,
        });
      })
    );
  } catch (error) {
    console.error('Admin notification error:', error.message);
  }
}

module.exports = {
  NOTIFICATION_TYPES,
  getNotificationsCollection,
  createNotification,
  notifyAdmins,
};
