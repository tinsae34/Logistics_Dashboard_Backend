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
  // Python backend uses INTERNAL_SECRET_KEY, Node uses INTERNAL_KEY. Accept either for sync.
  const secretKey = process.env.INTERNAL_KEY || process.env.INTERNAL_SECRET_KEY || "e2120ac2ed5c147e985a36ac0db68b11295786c099587a478f15b6c9ab7797cc";

  if (!internalKey || internalKey !== secretKey) {
    console.warn(`[Auth] Blocked internal request. Header: ${internalKey ? 'Present (Mismatch)' : 'Missing'}`);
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

module.exports = {
  authenticate,
  authorize,
  authenticateDriver,
  authenticateInternal,
};
