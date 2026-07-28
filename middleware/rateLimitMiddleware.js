const rateLimit = require("express-rate-limit");

/**
 * General API rate limiter
 * 5000 requests per 15 minutes (generous for real-time dashboard)
 */
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5000, // Increased from 100 to 5000
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === "OPTIONS",
  validate: { trustProxy: false },
  message: {
    error: "Too many requests from this IP, please try again after 15 minutes",
  },
});

/**
 * Authentication rate limiter
 * 30 requests per 15 minutes
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30, // Increased from 10 to 30
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === "OPTIONS",
  validate: { trustProxy: false },
  message: {
    error: "Too many login attempts, please try again after 15 minutes",
  },
});

module.exports = {
  apiLimiter,
  authLimiter,
};
