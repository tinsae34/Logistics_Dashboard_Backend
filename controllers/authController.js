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

    let user = await usersCol.findOne({ email: email.toLowerCase() });

    if (!user) {
      user = {
        email: email.toLowerCase(),
        googleId,
        name,
        picture,
        role: role || "call-center",
        createdAt: new Date(),
      };
      const result = await usersCol.insertOne(user);
      user._id = result.insertedId;
    } else {
      const updateData = { lastLogin: new Date() };
      if (role) {
        const validRoles = ["call-center", "admin", "hr"];
        if (validRoles.includes(role)) {
          updateData.role = role;
          user.role = role;
        }
      }
      await usersCol.updateOne({ _id: user._id }, { $set: updateData });
    }

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({ success: true, token, user });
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

    let user = await usersCol.findOne({ email: email.toLowerCase() });

    if (!user) {
      // Sign up on first login
      const hashedPassword = await bcrypt.hash(password, 10);
      user = {
        email: email.toLowerCase(),
        password: hashedPassword,
        role: role || "call-center",
        createdAt: new Date(),
      };
      const result = await usersCol.insertOne(user);
      user._id = result.insertedId;
    } else {
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) return res.status(401).json({ error: "Invalid credentials" });
      
      if (role && role !== user.role) {
        const validRoles = ["call-center", "admin", "hr"];
        if (validRoles.includes(role)) {
          await usersCol.updateOne({ _id: user._id }, { $set: { role } });
          user.role = role;
        }
      }
    }

    const token = jwt.sign(
      { userId: user._id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({ success: true, token, user });
  } catch (error) {
    res.status(500).json({ error: "Login failed" });
  }
};

exports.getMe = async (req, res) => {
  res.json({ user: req.user });
};

// ── HR User Management (admin-only) ──────────────────────────────────────────

exports.createHrUser = async (req, res) => {
  try {
    const bcrypt = require("bcryptjs");
    const { name, email, password, sales_agent_id } = req.body;
    const { usersCol } = collections;

    if (!name || !email || !password) {
      return res.status(400).json({ error: "name, email and password are required" });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    const existing = await usersCol.findOne({ email: email.toLowerCase() });
    if (existing) {
      return res.status(409).json({ error: "A user with this email already exists" });
    }

    const hashed = await bcrypt.hash(password, 10);
    const newUser = {
      name,
      email: email.toLowerCase(),
      password: hashed,
      role: "hr",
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
    res.status(500).json({ error: "Failed to create HR user" });
  }
};

exports.listHrUsers = async (req, res) => {
  try {
    const { usersCol } = collections;
    const hrUsers = await usersCol
      .find({ role: "hr" }, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ users: hrUsers });
  } catch (error) {
    console.error("listHrUsers error:", error);
    res.status(500).json({ error: "Failed to fetch HR users" });
  }
};

exports.deleteHrUser = async (req, res) => {
  try {
    const { ObjectId } = require("mongodb");
    const { usersCol } = collections;
    const result = await usersCol.deleteOne({ _id: new ObjectId(req.params.id), role: "hr" });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: "HR user not found" });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("deleteHrUser error:", error);
    res.status(500).json({ error: "Failed to delete HR user" });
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
      { _id: new ObjectId(req.params.id), role: "hr" },
      { $set: { password: hashed, passwordResetAt: new Date(), resetBy: req.user?.userId } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "HR user not found" });
    }
    res.json({ success: true, message: "Password reset successfully" });
  } catch (error) {
    console.error("resetHrPassword error:", error);
    res.status(500).json({ error: "Failed to reset password" });
  }
};
