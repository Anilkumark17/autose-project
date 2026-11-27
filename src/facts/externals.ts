const RULES: Array<{ pattern: RegExp; system: string }> = [
  { pattern: /^mongoose$|^mongodb$/, system: "MongoDB" },
  { pattern: /^pg$|^knex$|^sequelize$|^typeorm$|^@prisma\/client$|^prisma$|^drizzle-orm$|^kysely$/, system: "SQL database" },
  { pattern: /^redis$|^ioredis$/, system: "Redis" },
  { pattern: /^stripe$/, system: "Stripe" },
  { pattern: /^openai$/, system: "OpenAI" },
  { pattern: /^groq-sdk$|^@anthropic-ai\/sdk$/, system: "LLM API" },
  { pattern: /^@pinecone-database\/pinecone$/, system: "Pinecone" },
  { pattern: /^nodemailer$|^@sendgrid\/mail$/, system: "Nodemailer" },
  { pattern: /^jsonwebtoken$/, system: "JWT" },
  { pattern: /^passport$|^passport-jwt$|^next-auth$/, system: "Auth" },
  { pattern: /^socket\.io$|^ws$/, system: "Socket.IO" },
  { pattern: /^axios$|^node-fetch$|^got$/, system: "External HTTP" },
  { pattern: /^aws-sdk$|^@aws-sdk\//, system: "AWS" },
  { pattern: /^winston$|^pino$|^morgan$/, system: "Winston" },
  { pattern: /^express$/, system: "Express" },
  { pattern: /^bcrypt$/, system: "bcrypt" },
];

const NODE_BUILTIN =
  /^(?:node:)?(?:assert|buffer|child_process|cluster|crypto|dgram|dns|events|fs|http|http2|https|module|net|os|path|perf_hooks|process|querystring|readline|repl|stream|string_decoder|timers|tls|tty|url|util|v8|vm|zlib|worker_threads)$/;

export function mapPackageToSystem(spec: string): string | null {
  const bare = spec.replace(/^node:/, "");
  if (NODE_BUILTIN.test(bare) || spec.startsWith("node:")) {
    return "Node";
  }
  const key = bare.split("/")[0] === "@" ? bare.split("/").slice(0, 2).join("/") : bare.split("/")[0];
  for (const rule of RULES) {
    if (rule.pattern.test(key) || rule.pattern.test(bare)) {
      return rule.system;
    }
  }
  return null;
}