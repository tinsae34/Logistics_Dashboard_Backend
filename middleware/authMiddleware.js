const jwt = require("jsonwebtoken");

/**
 * Middleware to verify JWT token for drivers
 */
const authenticateDriver = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Access denied. No token provided." });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "your-default-secret");
    req.driver = decoded;
    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid token." });
  }
};

/**
 * Middleware to verify internal API key for service-to-service communication
 */
const authenticateInternal = (req, res, next) => {
  const internalKey = req.headers["x-internal-key"];
  const secretKey = process.env.INTERNAL_KEY || "tolo_internal_secret_2024";

  if (!internalKey || internalKey !== secretKey) {
    console.warn(`🔒 Internal Auth Failed: Expected ${secretKey}, got ${internalKey}`);
    return res.status(403).json({ error: "Access denied. Invalid internal key." });
  }
  next();
};

/**
 * Standard Dashboard JWT Authentication
 */
const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Access denied. No token provided." });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "your-default-secret");
    req.user = decoded; // Attach user info (userId, email, role)
    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid token." });
  }
};

/**
 * Role-Based Authorization
 */
const authorize = (roles = []) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Access denied: Insufficient permissions." });
    }
    next();
  };
};

/**
 * Middleware to allow EITHER internal key OR JWT authentication
 */
const authenticateEither = (req, res, next) => {
  const internalKey = req.headers["x-internal-key"];
  const secretKey = process.env.INTERNAL_KEY || "tolo_internal_secret_2024";

  // 1. Try Internal Key first
  if (internalKey && internalKey === secretKey) {
    return next();
  }

  // 2. Try JWT next
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET || "your-default-secret");
      req.user = decoded;
      return next();
    } catch (error) {
      // If token is invalid but was provided, we can log it but move to error
    }
  }

  // 3. If neither worked
  return res.status(403).json({ error: "Access denied. Valid token or internal key required." });
};

module.exports = {
  authenticate,
  authorize,
  authenticateDriver,
  authenticateInternal,
  authenticateEither,
};
