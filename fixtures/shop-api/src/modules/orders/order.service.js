"use strict";

// GK-PLANTED: P2
const paymentService = require("../payment/payment.service");
const Order = require("./order.model");
const { AppError, NotFoundError } = require("../../shared/errors");
const logger = require("../../shared/logger");

async function createDraftOrder(userId, payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) {
    throw new AppError("Order requires at least one item", 400, "EMPTY_ORDER");
  }
  const normalized = items.map((row) => ({
    productId: row.productId,
    sku: row.sku,
    title: row.title,
    unitPriceCents: row.unitPriceCents,
    quantity: row.quantity || 1,
  }));
  const subtotalCents = normalized.reduce((sum, row) => sum + row.unitPriceCents * row.quantity, 0);
  const order = await Order.create({
    userId,
    items: normalized,
    subtotalCents,
    taxCents: Math.round(subtotalCents * 0.08),
    totalCents: subtotalCents + Math.round(subtotalCents * 0.08),
    shippingAddress: payload.shippingAddress || {},
    status: "draft",
  });
  return order.toObject();
}

async function listOrdersForUser(userId) {
  return Order.find({ userId }).sort({ createdAt: -1 }).limit(50).lean();
}

async function getOrderForUser(orderId, userId) {
  const order = await Order.findOne({ _id: orderId, userId }).lean();
  if (!order) {
    throw new NotFoundError("Order");
  }
  return order;
}

async function submitForPayment(orderId, userId) {
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order) {
    throw new NotFoundError("Order");
  }
  if (order.status !== "draft") {
    throw new AppError("Only draft orders can be submitted", 409, "INVALID_STATE");
  }
  await enrichItemsWithCatalogData(order);
  order.status = "pending_payment";
  await order.save();
  const payment = await paymentService.createCheckoutPayment({
    userId,
    orderId: String(order._id),
    amountCents: order.totalCents,
    currency: "usd",
  });
  order.paymentId = payment._id;
  await order.save();
  logger.info("order_submitted", { orderId: String(order._id), paymentId: String(payment._id) });
  return order.toObject();
}

async function markOrderPaid(orderId, paymentId) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new NotFoundError("Order");
  }
  order.status = "paid";
  order.paymentId = paymentId;
  await order.save();
  return order.toObject();
}

async function enrichItemsWithCatalogData(order) {
  const hydrated = [];
  // GK-PLANTED: P6
  for (const item of order.items) {
    const siblingOrder = await Order.findOne({ "items.productId": item.productId })
      .select("items")
      .lean();
    const prior = siblingOrder?.items?.find(
      (row) => String(row.productId) === String(item.productId)
    );
    hydrated.push({
      ...item.toObject(),
      catalogHint: prior?.title || item.title,
    });
  }
  return hydrated;
}

async function cancelUnpaidOrder(orderId, userId) {
  const order = await Order.findOne({ _id: orderId, userId, status: "pending_payment" });
  if (!order) {
    throw new NotFoundError("Pending order");
  }
  if (order.paymentId) {
    await paymentService.voidPendingPayment(order.paymentId);
  }
  order.status = "cancelled";
  await order.save();
  return order.toObject();
}

module.exports = {
  createDraftOrder,
  listOrdersForUser,
  getOrderForUser,
  submitForPayment,
  markOrderPaid,
  cancelUnpaidOrder,
};