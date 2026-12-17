const { MongoClient } = require('mongodb');

let client;
let db;

/**
 * Connects to MongoDB using process.env.MONGODB_URI and returns the database instance.
 */
async function connectDB() {
  if (db) {
    return db;
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is not defined');
  }

  client = new MongoClient(uri);
  await client.connect();
  db = client.db('ecotrack');
  console.log('Connected to MongoDB');
  return db;
}

/**
 * Returns the active MongoDB database instance.
 */
function getDB() {
  if (!db) {
    throw new Error('Database not initialized. Call connectDB() first.');
  }
  return db;
}

/**
 * Returns the active MongoDB client instance.
 */
function getClient() {
  if (!client) {
    throw new Error('MongoClient not initialized. Call connectDB() first.');
  }
  return client;
}

/**
 * Closes the MongoDB client connection if open.
 */
async function closeDB() {
  if (client) {
    await client.close();
    client = undefined;
    db = undefined;
  }
}

module.exports = { connectDB, getDB, getClient, closeDB };
