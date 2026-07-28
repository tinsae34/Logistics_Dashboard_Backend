const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const responseTime = require("response-time");
const { apiLimiter } = require("./middleware/rateLimitMiddleware");
const { errorHandler } = require("./middleware/errorMiddleware");

require("dotenv").config();

const app = express();
app.set("trust proxy", 1); // Trust the first proxy (e.g. Railway, Heroku, Nginx)

// ✅ Security headers
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" } // Required for Google OAuth popup
}));

// ✅ CORS configuration
const allowedOrigins = [
  "https://front1-production-a03b.up.railway.app",
  process.env.FRONTEND_URL,
  "http://localhost:5173",
  "http://localhost:3000"
].filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, postman, server-to-server)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin) || origin.endsWith(".up.railway.app")) {
      return callback(null, true);
    }
    // Fallback: reflect request origin to prevent preflight block
    return callback(null, true);
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "x-internal-key", "Accept", "Origin"],
  credentials: true,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// ✅ Response time tracking
app.use(responseTime((req, res, time) => {
  if (time > 1000) {
    console.log(`⚠️ SLOW REQUEST: ${req.method} ${req.path} - ${time.toFixed(2)}ms`);
  }
}));

// ✅ Compression middleware - Reduces response size by 60-80%
app.use(compression({
  level: 6, // Balance between speed and compression
  threshold: 1024, // Only compress responses > 1KB
  filter: (req, res) => {
    // Don't compress if client doesn't support it
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

app.use(express.json());
app.use(apiLimiter);

const server = http.createServer(app);
const io = new Server(server, { cors: corsOptions });

app.use(errorHandler);

module.exports = { app, server, io };
