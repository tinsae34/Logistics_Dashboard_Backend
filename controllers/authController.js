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
        const validRoles = ["call-center", "admin", "hr", "sales-agent", "team-leader"];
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
        const validRoles = ["call-center", "admin", "hr", "sales-agent", "team-leader"];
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
