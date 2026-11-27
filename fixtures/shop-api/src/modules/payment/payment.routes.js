"use strict";

const express = require("express");
const paymentController = require("./payment.controller");
const webhookController = require("./webhook.controller");
const { requireAuth } = require("../../middleware/auth.middleware");

const router = express.Router();

router.get("/", requireAuth, paymentController.listMine);
router.post("/intents", requireAuth, paymentController.createIntent);
router.post("/:paymentId/capture", requireAuth, paymentController.capture);
router.post("/:paymentId/refund", requireAuth, paymentController.refund);
router.post("/webhooks/stripe", express.raw({ type: "application/json" }), webhookController.handleStripeWebhook);

module.exports = router;