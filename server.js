const { app, server, io } = require("./app");
const { initDb, collections } = require("./config/db");
const { initRedis } = require("./config/redis");
const { registerSocketHandlers } = require("./sockets");
const { startLocationSyncWorker } = require("./workers/locationSync");

//Routes
const orderRoutes = require("./routes/orderRoutes")(io);
const driverRoutes = require("./routes/driverRoutes")(io);
const smsRoutes = require("./routes/smsRoutes");
const telegramRoutes = require("./routes/telegramRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const internalRoutes = require("./routes/internalRoutes")(io);

const PORT = process.env.PORT;

(async () => {
  //Connect MongoDB + create indexes
  await initDb();

  // Connect Redis + wire Socket.IO adapter
  await initRedis(io);

  // 3. Register HTTP routes
  app.use(orderRoutes);
  app.use(driverRoutes);
  app.use(smsRoutes);
  app.use(telegramRoutes);
  app.use(analyticsRoutes);
  app.use(internalRoutes);

  //Register Socket.IO handlers
  registerSocketHandlers(io);

  //Start background workers
  startLocationSyncWorker(collections.driversCol);

  //Start server
  server.listen(PORT, () =>
    console.log(`Server running on port ${PORT}`)
  );
})();
