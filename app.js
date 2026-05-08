const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const { apiLimiter } = require("./middleware/rateLimitMiddleware");
const { errorHandler } = require("./middleware/errorMiddleware");

require("dotenv").config();

const app = express();
app.set("trust proxy", 1); // Trust the first proxy (e.g. Railway, Heroku, Nginx)

app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" } // Required for Google OAuth popup
}));
app.use(cors({
    origin: "https://front1-production-a03b.up.railway.app", // No trailing slash
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    credentials: true
}));

app.use(express.json());
app.use(apiLimiter);

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "https://front1-production-a03b.up.railway.app", credentials: true } });

app.use(errorHandler);

module.exports = { app, server, io };
