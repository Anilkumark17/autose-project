"use strict";

const express = require("express");
const orderController = require("./order.controller");
const { requireAuth } = require("../../middleware/auth.middleware");

const router = express.Router();

router.use(requireAuth);

router.get("/", orderController.listOrders);
router.post("/", orderController.createOrder);
router.get("/:orderId", orderController.getOrder);
router.post("/:orderId/submit", orderController.submitOrder);
router.get("/:orderId/payment-status", orderController.paymentStatus);

module.exports = router;