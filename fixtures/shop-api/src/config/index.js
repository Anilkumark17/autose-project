"use strict";

const path = require("path");

module.exports = {
  env: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 3000),
  jwt: {
    secret: process.env.JWT_SECRET || "dev-shop-secret",
    expiresIn: process.env.JWT_EXPIRES || "7d",
  },
  mongoUri: process.env.MONGO_URI || "mongodb://127.0.0.1:27017/shop",
  redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || "sk_test_placeholder",
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "whsec_placeholder",
  },
  openai: {
    apiKey: process.env.OPENAI_API_KEY || "",
    model: process.env.OPENAI_MODEL || "gpt-4o-mini",
  },
  mail: {
    from: process.env.MAIL_FROM || "noreply@shop.example",
    smtpHost: process.env.SMTP_HOST || "smtp.example",
  },
  paths: {
    root: path.join(__dirname, "..", ".."),
  },
};