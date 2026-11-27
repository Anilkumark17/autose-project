"use strict";

const http = require("http");
const app = require("./app");
const config = require("./config");
const { connectDatabase } = require("./config/db");
const { attachChatSocket } = require("./modules/chat/chat.socket");
const logger = require("./shared/logger");

async function main() {
  await connectDatabase();
  const server = http.createServer(app);
  attachChatSocket(server);
  server.listen(config.port, () => {
    logger.info("shop_api_listening", { port: config.port, env: config.env });
  });
}

main().catch((err) => {
  logger.error("boot_failed", { message: err.message, stack: err.stack });
  process.exit(1);
});