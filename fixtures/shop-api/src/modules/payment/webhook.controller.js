"use strict";

const paymentService = require("./payment.service");
const { constructWebhookEvent } = require("./stripe.client");
const logger = require("../../shared/logger");

async function handleStripeWebhook(req, res, next) {
  try {
    const signature = req.headers["stripe-signature"];
    const event = constructWebhookEvent(req.rawBody || req.body, signature);
    await paymentService.handleStripeEvent(event);
    logger.info("stripe_webhook_processed", { type: event.type, id: event.id });
    res.json({ received: true });
  } catch (err) {
    logger.warn("stripe_webhook_failed", { message: err.message });
    next(err);
  }
}

module.exports = { handleStripeWebhook };