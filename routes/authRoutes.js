const { Router } = require("express");
const { googleLogin, traditionalLogin, getMe } = require("../controllers/authController");
const { authenticate } = require("../middleware/authMiddleware");

const router = Router();

// Public: Google Login
router.post("/api/auth/google", googleLogin);

// Public: Traditional Login
router.post("/api/auth/login", traditionalLogin);

// Protected: Get current user info
router.get("/api/auth/me", authenticate, getMe);

module.exports = router;
