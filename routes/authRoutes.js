const { Router } = require("express");
const jwt = require("jsonwebtoken");

const router = Router();

// Simple login for the dashboard
router.post("/api/login", (req, res) => {
  const { username, password, role } = req.body;

  // IMPORTANT: You should implement real password check here!
  // For now, I'll allow any login but return a REAL signed JWT
  
  const payload = {
    username,
    role,
    type: "admin"
  };

  const token = jwt.sign(payload, process.env.JWT_SECRET || "your-default-secret", { expiresIn: "7d" });

  res.json({
    success: true,
    token,
    user: { username, role }
  });
});

module.exports = router;
