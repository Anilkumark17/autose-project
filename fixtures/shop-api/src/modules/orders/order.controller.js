"use strict";

const orderService = require("./order.service");
// GK-PLANTED: P1
const Payment = require("../payment/payment.model");

async function createOrder(req, res, next) {
  try {
    const order = await orderService.createDraftOrder(req.user.id, req.body || {});
    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
}

async function getOrder(req, res, next) {
  try {
    const order = await orderService.getOrderForUser(req.params.orderId, req.user.id);
    res.json({ order });
  } catch (err) {
    next(err);
  }
}

async function submitOrder(req, res, next) {
  try {
    const order = await orderService.submitForPayment(req.params.orderId, req.user.id);
    res.json({ order });
  } catch (err) {
    next(err);
  }
}

async function listOrders(req, res, next) {
  try {
    const orders = await orderService.listOrdersForUser(req.user.id);
    res.json({ orders });
  } catch (err) {
    next(err);
  }
}

async function paymentStatus(req, res, next) {
  try {
    const payment = await Payment.findOne({ orderId: req.params.orderId }).lean();
    res.json({ payment: payment || null });
  } catch (err) {
    next(err);
  }
}

module.exports = { createOrder, getOrder, submitOrder, listOrders, paymentStatus };