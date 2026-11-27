"use strict";

const paymentService = require("./payment.service");

async function createIntent(req, res, next) {
  try {
    const { orderId, amountCents, currency, couponCode } = req.body || {};
    const result = await paymentService.createCheckoutPayment({
      userId: req.user.id,
      orderId,
      amountCents,
      currency,
      couponCode,
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
}

async function capture(req, res, next) {
  try {
    const payment = await paymentService.captureById(req.params.paymentId, req.user.id);
    res.json({ payment });
  } catch (err) {
    next(err);
  }
}

async function refund(req, res, next) {
  try {
    const { amountCents, reason } = req.body || {};
    const payment = await paymentService.refundById(req.params.paymentId, {
      userId: req.user.id,
      amountCents,
      reason,
    });
    res.json({ payment });
  } catch (err) {
    next(err);
  }
}

async function listMine(req, res, next) {
  try {
    const payments = await paymentService.listForUser(req.user.id);
    res.json({ payments });
  } catch (err) {
    next(err);
  }
}

module.exports = { createIntent, capture, refund, listMine };