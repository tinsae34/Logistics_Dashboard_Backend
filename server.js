/**
 * Tolo Delivery Backend — Entry Point
 * 
 * Boots MongoDB, Redis, registers routes + sockets, starts HTTP server.
 * All business logic lives in /controllers, /services, /sockets, /workers.
 */

const { app, server, io } = require("./app");
const { initDb, collections } = require("./config/db");
const { initRedis } = require("./config/redis");
const { registerSocketHandlers } = require("./sockets");
const { startLocationSyncWorker } = require("./workers/locationSync");

// Routes (io is injected where needed for real-time events)
const orderRoutes = require("./routes/orderRoutes")(io);
const driverRoutes = require("./routes/driverRoutes")(io);
const smsRoutes = require("./routes/smsRoutes");
const telegramRoutes = require("./routes/telegramRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const internalRoutes = require("./routes/internalRoutes")(io);

const PORT = process.env.PORT || 5001;

(async () => {
  // 1. Connect MongoDB + create indexes
  await initDb();

  // 2. Connect Redis + wire Socket.IO adapter
  await initRedis(io);

  // 3. Register HTTP routes
  app.use(orderRoutes);
  app.use(driverRoutes);
  app.use(smsRoutes);
  app.use(telegramRoutes);
  app.use(analyticsRoutes);
  app.use(internalRoutes);

  // 4. Register Socket.IO handlers
  registerSocketHandlers(io);

  // 5. Start background workers
  startLocationSyncWorker(collections.driversCol);

  // 6. Start server
  server.listen(PORT, () =>
    console.log(`🚀 Server running on port ${PORT}`)
  );
})();
