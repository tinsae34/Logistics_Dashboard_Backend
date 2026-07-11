const jwt = require("jsonwebtoken");
const { OAuth2Client } = require("google-auth-library");
const { collections } = require("../config/db");

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

exports.googleLogin = async (req, res) => {
  try {
    const { credential, role } = req.body;
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const { email, name, picture, sub: googleId } = ticket.getPayload();
    const { usersCol } = collections;

    // Only allow pre-existing accounts — no auto-registration
    const user = await usersCol.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(403).json({
        error: "Access denied. Your account is not registered in this system. Contact your admin."
      });
    }

    // Role verification: ensure selected access level matches the DB role (or the user has "all" roles)
    if (role && role !== user.role && user.role !== "all") {
      return res.status(403).json({
        error: "Access denied. Selected access level does not match your registered role."
      });
    }

    // Update last login & link Google account info if not already linked
    await usersCol.updateOne(
      { _id: user._id },
      { $set: { lastLogin: new Date(), googleId, picture, name: user.name || name } }
    );

    // If user has "all" role, sign token with the requested role. Otherwise, use stored role.
    const finalRole = (user.role === "all" && ["admin", "hr", "call-center"].includes(role)) ? role : user.role;

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: finalRole },
      process.env.JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({ success: true, token, user: { ...user, _id: String(user._id), role: finalRole } });
  } catch (error) {
    console.error("Auth Error:", error);
    res.status(401).json({ error: "Authentication failed" });
  }
};

exports.traditionalLogin = async (req, res) => {
  try {
    const { email, password, role } = req.body;
    const { usersCol } = collections;
    const bcrypt = require("bcryptjs");

    // Only allow pre-created accounts — no auto-registration
    const user = await usersCol.findOne({ email: email.toLowerCase() });
    if (!user) {
      // Return a generic error to avoid email enumeration
      return res.status(401).json({ error: "Invalid credentials" });
    }

    // Role verification: ensure selected access level matches the DB role (or the user has "all" roles)
    if (role && role !== user.role && user.role !== "all") {
      return res.status(403).json({
        error: "Access denied. Selected access level does not match your registered role."
      });
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.password || "");
    if (!isMatch) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    // Update last login
    await usersCol.updateOne({ _id: user._id }, { $set: { lastLogin: new Date() } });

    // If user has "all" role, sign token with the requested role. Otherwise, use stored role.
    const finalRole = (user.role === "all" && ["admin", "hr", "call-center"].includes(role)) ? role : user.role;

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: finalRole },
      process.env.JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({ success: true, token, user: { ...user, _id: String(user._id), role: finalRole, password: undefined } });
  } catch (error) {
    console.error("traditionalLogin error:", error);
    res.status(500).json({ error: "Login failed" });
  }
};

exports.getMe = async (req, res) => {
  res.json({ user: req.user });
};

// ── Dashboard User Management (admin-only) ───────────────────────────────────

exports.createHrUser = async (req, res) => {
  try {
    const bcrypt = require("bcryptjs");
    const { name, email, password, sales_agent_id, role } = req.body;
    const { usersCol } = collections;

    if (!name || !email || !password) {
      return res.status(400).json({ error: "name, email and password are required" });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    const targetRole = (role && ["admin", "hr", "call-center", "all"].includes(role)) ? role : "hr";

    const existing = await usersCol.findOne({ email: email.toLowerCase() });
    if (existing) {
      return res.status(409).json({ error: "A user with this email already exists" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const newUser = {
      name,
      email: email.toLowerCase(),
      password: hashed,
      role: targetRole,
      sales_agent_id: sales_agent_id || "",
      createdAt: new Date(),
      created_by: req.user?.userId || null,
    };

    const result = await usersCol.insertOne(newUser);
    newUser._id = result.insertedId;
    const { password: _pw, ...safeUser } = newUser;
    res.status(201).json({ success: true, user: safeUser });
  } catch (error) {
    console.error("createHrUser error:", error);
    res.status(500).json({ error: "Failed to create dashboard user" });
  }
};

exports.listHrUsers = async (req, res) => {
  try {
    const { usersCol } = collections;
    const hrUsers = await usersCol
      .find({ role: { $in: ["admin", "hr", "call-center", "all"] } }, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ users: hrUsers });
  } catch (error) {
    console.error("listHrUsers error:", error);
    res.status(500).json({ error: "Failed to fetch dashboard users" });
  }
};

exports.deleteHrUser = async (req, res) => {
  try {
    const { ObjectId } = require("mongodb");
    const { usersCol } = collections;
    const result = await usersCol.deleteOne({
      _id: new ObjectId(req.params.id),
      role: { $in: ["admin", "hr", "call-center", "all"] }
    });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "Dashboard user not found" });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("deleteHrUser error:", error);
    res.status(500).json({ error: "Failed to delete dashboard user" });
  }
};

exports.resetHrPassword = async (req, res) => {
  try {
    const bcrypt = require("bcryptjs");
    const { ObjectId } = require("mongodb");
    const { usersCol } = collections;
    const { password } = req.body;

    if (!password || password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const result = await usersCol.updateOne(
      {
        _id: new ObjectId(req.params.id),
        role: { $in: ["admin", "hr", "call-center", "all"] }
      },
      { $set: { password: hashed, passwordResetAt: new Date(), resetBy: req.user?.userId } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Dashboard user not found" });
    }
    res.json({ success: true, message: "Password reset successfully" });
  } catch (error) {
    console.error("resetHrPassword error:", error);
    res.status(500).json({ error: "Failed to reset password" });
  }
};
