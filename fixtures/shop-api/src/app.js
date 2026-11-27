"use strict";

const express = require("express");
const authRoutes = require("./modules/auth/auth.routes");
const paymentRoutes = require("./modules/payment/payment.routes");
const orderRoutes = require("./modules/orders/order.routes");
const { notFoundHandler, errorHandler } = require("./middleware/error.middleware");
const logger = require("./shared/logger");

const app = express();

app.use((req, _res, next) => {
  logger.debug("http_request", { method: req.method, path: req.path });
  next();
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "shop-api" });
});

app.use(express.json({ limit: "1mb" }));

app.use("/api/auth", authRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/orders", orderRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;