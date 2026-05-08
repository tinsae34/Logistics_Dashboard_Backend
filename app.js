const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const helmet = require("helmet");
const { apiLimiter } = require("./middleware/rateLimitMiddleware");
const { errorHandler } = require("./middleware/errorMiddleware");

require("dotenv").config();

const app = express();
app.set("trust proxy", 1); // Trust the first proxy (e.g. Railway, Heroku, Nginx)

app.use(helmet());
app.use(cors({
    origin: "https://your-frontend-url.railway.app",
    methods: ["GET", "POST", "PUT", "DELETE"],
    credentials: true
}));

app.use(express.json());
app.use(apiLimiter);

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(errorHandler);

module.exports = { app, server, io };
