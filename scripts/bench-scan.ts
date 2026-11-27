import path from "node:path";
import { buildFacts } from "../src/facts/build-facts.js";

const target = process.argv[2];
if (!target) {
  console.error("Usage: pnpm bench:scan <repoRoot>");
  process.exit(1);
}

const repoRoot = path.resolve(target);
const { stats } = await buildFacts(repoRoot);
console.log(JSON.stringify(stats, null, 2));