const { Router } = require("express");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { OAuth2Client } = require("google-auth-library");
const { collections } = require("../config/db");

const router = Router();
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

/**
 * Helper to log security events
 */
async function logLogin(userId, email, method, req) {
  try {
    const { loginLogsCol } = collections;
    await loginLogsCol.insertOne({
      userId,
      email,
      method,
      ip: req.ip || req.headers["x-forwarded-for"] || req.connection.remoteAddress,
      userAgent: req.headers["user-agent"],
      timestamp: new Date()
    });
  } catch (err) {
    console.error("Failed to log login event:", err);
  }
}
router.post("/api/login/google", async (req, res) => {
  try {
    const { credential, role } = req.body;

    if (!credential) {
      return res.status(400).json({ error: "Google credential is required." });
    }

    // Verify Google ID Token
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const { email, name, picture, sub: googleId } = ticket.getPayload();
    const { usersCol } = collections;

    // Upsert user
    let user = await usersCol.findOne({ email: email.toLowerCase() });

    if (!user) {
      console.log(`🆕 Creating new user via Google: ${email}`);
      const newUser = {
        email: email.toLowerCase(),
        googleId,
        name,
        picture,
        role: role || "call-center",
        createdAt: new Date(),
      };
      const result = await usersCol.insertOne(newUser);
      user = { ...newUser, _id: result.insertedId };
    } else {
      // Update info if needed
      await usersCol.updateOne(
        { _id: user._id },
        { $set: { name, picture, googleId, lastLogin: new Date() } }
      );
    }

    // Generate Dashboard JWT
    const payload = {
      userId: user._id,
      email: user.email,
      role: user.role,
      type: "admin",
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET || "your-default-secret", {
      expiresIn: "7d",
    });

    // Log success
    await logLogin(user._id, user.email, "google", req);

    res.json({
      success: true,
      token,
      user: {
        email: user.email,
        name: user.name,
        picture: user.picture,
        role: user.role,
      },
    });
  } catch (error) {
    console.error("Google login error:", error);
    res.status(401).json({ error: "Invalid Google token." });
  }
});

/**
 * Traditional Email/Password Login (Fallback)
 */
router.post("/api/login", async (req, res) => {
  try {
    const { email, password, role } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required." });
    }

    const { usersCol } = collections;
    
    // Find user by email
    let user = await usersCol.findOne({ email: email.toLowerCase() });

    if (!user) {
      // FIRST TIME SIGN UP: Store data
      console.log(`🆕 Creating new user: ${email} (${role})`);
      const hashedPassword = await bcrypt.hash(password, 10);
      
      const newUser = {
        email: email.toLowerCase(),
        password: hashedPassword,
        role: role || "call-center",
        createdAt: new Date()
      };

      const result = await usersCol.insertOne(newUser);
      user = { ...newUser, _id: result.insertedId };
    } else {
      // RETURNING USER: Verify password
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        return res.status(401).json({ error: "Invalid credentials." });
      }
      
      // Update role if changed (optional)
      if (role && role !== user.role) {
        await usersCol.updateOne({ _id: user._id }, { $set: { role } });
        user.role = role;
      }
    }

    // Generate JWT
    const payload = {
      userId: user._id,
      email: user.email,
      role: user.role,
      type: "admin" // Dashboard type
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET || "your-default-secret", { 
      expiresIn: "7d" 
    });

    // Log success
    await logLogin(user._id, user.email, "password", req);

    res.json({
      success: true,
      token,
      user: {
        email: user.email,
        role: user.role
      }
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "An error occurred during login." });
  }
});

module.exports = router;
