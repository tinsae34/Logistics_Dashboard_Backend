const { app, server, io } = require("./app");
const { initDb, collections } = require("./config/db");
const { initRedis } = require("./config/redis");
const { registerSocketHandlers } = require("./sockets");
const { startLocationSyncWorker } = require("./workers/locationSync");
const { startHeartbeatScheduler } = require("./workers/heartbeatScheduler");
const { startPresenceKeyspaceListener } = require("./workers/presenceKeyspaceListener");

// Routes (io is injected where needed for real-time events)
const orderRoutes = require("./routes/orderRoutes")(io);
const driverRoutes = require("./routes/driverRoutes")(io);
const smsRoutes = require("./routes/smsRoutes");
const telegramRoutes = require("./routes/telegramRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const authRoutes = require("./routes/authRoutes");
const internalRoutes = require("./routes/internalRoutes")(io);
const merchantUserRoutes = require("./routes/merchantUserRoutes");

const PORT = process.env.PORT || 5001;

(async () => {
  // 1. Connect MongoDB + create indexes
  await initDb();

  // 2. Connect Redis + wire Socket.IO adapter
  await initRedis(io);

  // 3. Register HTTP routes - Order matters, but we now use explicit protection
  // to prevent middleware leakage.
  app.use(authRoutes);
  app.use(internalRoutes);
  app.use(smsRoutes);
  app.use(telegramRoutes);
  app.use(orderRoutes);
  app.use(driverRoutes);
  app.use(analyticsRoutes);
  app.use(merchantUserRoutes);

  // CRM Routes
  const salesAgentRoutes    = require("./routes/salesAgentRoutes");
  const leadRoutes          = require("./routes/leadRoutes");
  const reactivationRoutes  = require("./routes/reactivationRoutes");
  const incentiveRoutes     = require("./routes/incentiveRoutes");
  const exportRoutes        = require("./routes/exportRoutes");
  const notificationRoutes  = require("./routes/notificationRoutes");

  app.use(salesAgentRoutes);
  app.use(leadRoutes);
  app.use(reactivationRoutes);
  app.use(incentiveRoutes);
  app.use(exportRoutes);
  app.use(notificationRoutes);

  // 4. Register Socket.IO handlers
  registerSocketHandlers(io);

  // 5. NO WORKERS - Python backend handles driver status
  console.log("⚠️ Node.js workers DISABLED - Python backend handles driver presence");
  // startLocationSyncWorker(collections.driversCol, io);
  // startPresenceKeyspaceListener(collections.driversCol, io);
  // startHeartbeatScheduler(io);

  // 6. Start server
  server.listen(PORT, () =>
    console.log(`🚀 Server running on port ${PORT}`)
  );
})();