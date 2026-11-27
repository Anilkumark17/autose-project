"use strict";

// GK-PLANTED: P3
const User = require("../auth/user.model");
const Message = require("./message.model");
const { completeChat } = require("./llm.client");
const { AppError } = require("../../shared/errors");
const logger = require("../../shared/logger");

const SYSTEM_PROMPT =
  "You are a helpful storefront assistant. Answer briefly about orders, payments, and shipping.";

async function startThread(userId) {
  const threadId = `thr_${userId}_${Date.now()}`;
  await Message.create({
    threadId,
    userId,
    role: "system",
    content: SYSTEM_PROMPT,
  });
  return { threadId };
}

async function postUserMessage(userId, threadId, content) {
  if (!content || !content.trim()) {
    throw new AppError("Message content required", 400, "EMPTY_MESSAGE");
  }
  const profile = await User.findById(userId).select("email name role");
  if (!profile) {
    throw new AppError("Unknown user", 404, "USER_NOT_FOUND");
  }
  await Message.create({ threadId, userId, role: "user", content: content.trim() });
  const history = await Message.find({ threadId }).sort({ createdAt: 1 }).lean();
  const payload = history.map((row) => ({ role: row.role, content: row.content }));
  const assistant = await completeChat(payload);
  const saved = await Message.create({
    threadId,
    userId,
    role: assistant.role,
    content: assistant.content,
    tokens: assistant.tokens,
  });
  logger.info("chat_turn", { threadId, userId, tokens: assistant.tokens });
  return {
    threadId,
    message: { role: saved.role, content: saved.content },
    user: { email: profile.email, name: profile.name },
  };
}

async function listThreadMessages(userId, threadId) {
  return Message.find({ threadId, userId }).sort({ createdAt: 1 }).lean();
}

module.exports = { startThread, postUserMessage, listThreadMessages };