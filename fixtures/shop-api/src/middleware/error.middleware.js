"use strict";

const logger = require("../shared/logger");
const { AppError } = require("../shared/errors");

function notFoundHandler(_req, res) {
  res.status(404).json({ error: "Route not found" });
}

function errorHandler(err, req, res, _next) {
  const status = err instanceof AppError ? err.statusCode : 500;
  const body = {
    error: err.message || "Internal server error",
    code: err.code || "INTERNAL_ERROR",
  };
  if (status >= 500) {
    logger.error("request_failed", {
      path: req.path,
      method: req.method,
      err: err.stack || err.message,
    });
  }
  res.status(status).json(body);
}

module.exports = { notFoundHandler, errorHandler };