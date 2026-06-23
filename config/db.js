const { MongoClient } = require("mongodb");

const MONGO_URI = "mongodb://mongo:oBVNFifLpSpPRhPGUkkubXTTSvDkmMJQ@gondola.proxy.rlwy.net:21344";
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
  merchantUsersCol: null,  // HR-managed customer/merchant user directory
  salesAgentsCol: null,   // CRM: Sales agent profiles
  leadsCol: null,         // CRM: Lead contacts
  reactivationsCol: null, // CRM: Reactivation engine records
  incentivesCol: null,    // CRM: Agent incentive tracking
  notificationsCol: null, // CRM: In-app notifications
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
  collections.merchantUsersCol = ordersDB.collection("merchant_users");

  // CRM Collections
  collections.salesAgentsCol  = ordersDB.collection("sales_agents");
  collections.leadsCol        = ordersDB.collection("leads");
  collections.reactivationsCol = ordersDB.collection("reactivations");
  collections.incentivesCol   = ordersDB.collection("incentives");
  collections.notificationsCol = ordersDB.collection("crm_notifications");

  const driversDB = client.db(DRIVERS_DB);
  collections.driversCol = driversDB.collection(DRIVERS_COL);

  // Create indexes for fast queries — runs once, no-op if already exist
  await collections.ordersCol.createIndex({ status: 1 });
  await collections.ordersCol.createIndex({ assigned_driver_id: 1 });
  await collections.ordersCol.createIndex({ createdAt: -1 });
  await collections.ordersCol.createIndex({ sender_phone: 1 });
  await collections.ordersCol.createIndex({ pickupLocation: "2dsphere" });
  await collections.driversCol.createIndex({ is_online: 1 });
  await collections.driversCol.createIndex({ location: "2dsphere" });
  await collections.merchantUsersCol.createIndex({ phone: 1 }, { unique: true });
  await collections.merchantUsersCol.createIndex({ merchant_id: 1 }, { sparse: true });
  await collections.merchantUsersCol.createIndex({ role: 1 });
  await collections.merchantUsersCol.createIndex({ sales_agent_id: 1 }, { sparse: true });

  // CRM Indexes
  await collections.salesAgentsCol.createIndex({ agent_id: 1 }, { unique: true });
  await collections.salesAgentsCol.createIndex({ email: 1 }, { sparse: true });
  await collections.leadsCol.createIndex({ phone: 1 });
  await collections.leadsCol.createIndex({ status: 1 });
  await collections.leadsCol.createIndex({ assigned_agent_id: 1 }, { sparse: true });
  await collections.leadsCol.createIndex({ created_at: -1 });
  await collections.reactivationsCol.createIndex({ merchant_id: 1 });
  await collections.reactivationsCol.createIndex({ agent_id: 1 });
  await collections.reactivationsCol.createIndex({ status: 1 });
  await collections.incentivesCol.createIndex({ agent_id: 1 });
  await collections.notificationsCol.createIndex({ user_id: 1 });
  await collections.notificationsCol.createIndex({ is_read: 1 });
  await collections.notificationsCol.createIndex({ created_at: -1 });

  console.log(" ✅ MongoDB connected (orders & drivers) — indexes ensured");
}

module.exports = { initDb, collections };
