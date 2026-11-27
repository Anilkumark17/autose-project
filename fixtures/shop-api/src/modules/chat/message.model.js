"use strict";

const mongoose = require("mongoose");

const messageSchema = new mongoose.Schema(
  {
    threadId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["user", "assistant", "system"], required: true },
    content: { type: String, required: true },
    tokens: { type: Number, default: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ChatMessage", messageSchema);