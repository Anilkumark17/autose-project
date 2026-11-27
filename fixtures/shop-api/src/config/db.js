"use strict";

const mongoose = require("mongoose");
const config = require("./index");
const logger = require("../shared/logger");

let connected = false;

async function connectDatabase() {
  if (connected) {
    return mongoose.connection;
  }
  mongoose.set("strictQuery", true);
  await mongoose.connect(config.mongoUri, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 5000,
  });
  connected = true;
  logger.info("MongoDB connected", { uri: config.mongoUri.replace(/\/\/.*@/, "//***@") });
  return mongoose.connection;
}

function isDbReady() {
  return connected && mongoose.connection.readyState === 1;
}

module.exports = { connectDatabase, isDbReady };