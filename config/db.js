const { MongoClient } = require("mongodb");

const MONGO_URI = process.env.MONGO_URI || "mongodb://mongodb:27017/tolo_delivery";
const ORDERS_DB = process.env.ORDERS_DB || "tolo_delivery";
const ORDERS_COL = process.env.ORDERS_COL || "deliveries";
const DRIVERS_DB = process.env.DRIVERS_DB || "tolo_delivery";
const DRIVERS_COL = process.env.DRIVERS_COL || "drivers";

// Shared collection references — populated after initDb()
const collections = {
  ordersCol: null,
  driversCol: null,
  usersCol: null,
  loginLogsCol: null,
};

async function initDb() {
  console.log(`📡 Connecting to MongoDB`);
  const client = new MongoClient(MONGO_URI, {
    maxPoolSize: 200,
    minPoolSize: 10,
    maxIdleTimeMS: 30000
  });
  await client.connect();

  const ordersDB = client.db(ORDERS_DB);
  collections.ordersCol = ordersDB.collection(ORDERS_COL);
  collections.usersCol = ordersDB.collection("users");
  collections.loginLogsCol = ordersDB.collection("login_logs");

  const driversDB = client.db(DRIVERS_DB);
  collections.driversCol = driversDB.collection(DRIVERS_COL);

  // Create indexes for fast queries — runs once, no-op if already exist
  await collections.ordersCol.createIndex({ status: 1 });
  await collections.ordersCol.createIndex({ assigned_driver_id: 1 });
  await collections.ordersCol.createIndex({ createdAt: -1 });
  await collections.ordersCol.createIndex({ pickupLocation: "2dsphere" });
  await collections.driversCol.createIndex({ is_online: 1 });
  await collections.driversCol.createIndex({ location: "2dsphere" });

  console.log(" ✅ MongoDB connected (orders & drivers) — indexes ensured");
}

module.exports = { initDb, collections };
