const { Router } = require("express");
const {
  googleLogin,
  traditionalLogin,
  getMe,
  createHrUser,
  listHrUsers,
  deleteHrUser,
  resetHrPassword,
} = require("../controllers/authController");
const { authenticate, authorize } = require("../middleware/authMiddleware");

const router = Router();

// Public: Google Login
router.post("/api/auth/google", googleLogin);

// Public: Traditional Login
router.post("/api/auth/login", traditionalLogin);

// Protected: Get current user info
router.get("/api/auth/me", authenticate, getMe);

// Admin: Create HR agent login
router.post("/api/auth/hr-users", authenticate, authorize(["admin"]), createHrUser);

// Admin + HR: List HR users (HR needs this to resolve agent names in the dashboard)
router.get("/api/auth/hr-users", authenticate, authorize(["admin", "hr"]), listHrUsers);

// Admin: Delete HR user
router.delete("/api/auth/hr-users/:id", authenticate, authorize(["admin"]), deleteHrUser);

// Admin: Reset HR user password
router.put("/api/auth/hr-users/:id/reset-password", authenticate, authorize(["admin"]), resetHrPassword);

module.exports = router;
