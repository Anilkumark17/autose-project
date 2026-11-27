"use strict";

const OpenAI = require("openai");
const config = require("../../config");
const logger = require("../../shared/logger");

const client = new OpenAI({ apiKey: config.openai.apiKey });

async function completeChat(messages) {
  if (!config.openai.apiKey) {
    return {
      role: "assistant",
      content: "Support chat is offline in this environment.",
      tokens: 0,
    };
  }
  const response = await client.chat.completions.create({
    model: config.openai.model,
    messages,
    temperature: 0.4,
  });
  const choice = response.choices[0];
  const content = choice.message?.content || "";
  logger.debug("llm_completion", { tokens: response.usage?.total_tokens || 0 });
  return {
    role: "assistant",
    content,
    tokens: response.usage?.total_tokens || 0,
  };
}

module.exports = { completeChat };