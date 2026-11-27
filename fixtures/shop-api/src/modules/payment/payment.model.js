"use strict";

const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", index: true },
    amountCents: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd" },
    status: {
      type: String,
      enum: ["pending", "authorized", "captured", "refunded", "failed"],
      default: "pending",
    },
    stripePaymentIntentId: { type: String, index: true },
    stripeChargeId: { type: String },
    couponCode: { type: String },
    metadata: { type: Map, of: String },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Payment", paymentSchema);