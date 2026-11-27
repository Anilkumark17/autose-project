"use strict";

// GK-PLANTED: P4
const paymentService = require("../modules/payment/payment.service");

class AppError extends Error {
  constructor(message, statusCode = 500, code = "INTERNAL_ERROR") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}

class NotFoundError extends AppError {
  constructor(resource = "Resource") {
    super(`${resource} not found`, 404, "NOT_FOUND");
  }
}

class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized") {
    super(message, 401, "UNAUTHORIZED");
  }
}

function enrichPaymentContext(err, paymentId) {
  if (!paymentId) {
    return err;
  }
  try {
    const snapshot = paymentService.describePaymentFailure(paymentId);
    err.paymentSnapshot = snapshot;
  } catch (_) {
    /* ignore enrichment failures */
  }
  return err;
}

module.exports = {
  AppError,
  NotFoundError,
  UnauthorizedError,
  enrichPaymentContext,
};