"use strict";

const Stripe = require("stripe");
const config = require("../../config");
const logger = require("../../shared/logger");

const stripe = new Stripe(config.stripe.secretKey, {
  apiVersion: "2024-11-20.acacia",
});

async function createPaymentIntent({ amountCents, currency, customerId, metadata }) {
  const intent = await stripe.paymentIntents.create({
    amount: amountCents,
    currency,
    customer: customerId,
    metadata,
    automatic_payment_methods: { enabled: true },
  });
  logger.debug("stripe_intent_created", { id: intent.id, amount: amountCents });
  return intent;
}

async function capturePaymentIntent(intentId) {
  return stripe.paymentIntents.capture(intentId);
}

async function refundCharge(chargeId, amountCents) {
  const params = { charge: chargeId };
  if (amountCents) {
    params.amount = amountCents;
  }
  return stripe.refunds.create(params);
}

function constructWebhookEvent(rawBody, signature) {
  return stripe.webhooks.constructEvent(rawBody, signature, config.stripe.webhookSecret);
}

module.exports = {
  stripe,
  createPaymentIntent,
  capturePaymentIntent,
  refundCharge,
  constructWebhookEvent,
};