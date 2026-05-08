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
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: false, // Disable CSP to prevent Socket.IO/CORS issues in diverse environments
}));

// More flexible CORS — allows all origins in development, specific one in production if set
const allowedOrigin = process.env.FRONTEND_URL || true; // true allows any origin with credentials

app.use(cors({
    origin: allowedOrigin,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    credentials: true
}));

app.use(express.json());
app.use(apiLimiter);

const server = http.createServer(app);
const io = new Server(server, { 
  cors: { 
    origin: allowedOrigin,
    credentials: true,
    methods: ["GET", "POST"]
  } 
});

app.use(errorHandler);

module.exports = { app, server, io };
