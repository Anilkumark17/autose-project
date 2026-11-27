"use strict";

const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const config = require("../../config");
const chatService = require("./chat.service");
const logger = require("../../shared/logger");

function attachChatSocket(httpServer) {
  const io = new Server(httpServer, {
    path: "/socket.io",
    cors: { origin: "*" },
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = jwt.verify(token, config.jwt.secret);
      socket.userId = payload.sub;
      next();
    } catch (err) {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.userId;
    logger.debug("chat_socket_connected", { userId, id: socket.id });

    socket.on("thread:start", async (ack) => {
      try {
        const thread = await chatService.startThread(userId);
        ack?.({ ok: true, thread });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on("thread:message", async ({ threadId, content }, ack) => {
      try {
        const result = await chatService.postUserMessage(userId, threadId, content);
        ack?.({ ok: true, result });
        socket.to(threadId).emit("thread:assistant", result.message);
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on("thread:join", (threadId) => {
      socket.join(threadId);
    });
  });

  return io;
}

module.exports = { attachChatSocket };