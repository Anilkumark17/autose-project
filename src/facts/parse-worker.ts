import { parentPort, workerData } from "node:worker_threads";
import { parseFile } from "./parse.js";

interface WorkerInput {
  items: Array<{ path: string; text: string }>;
}

const input = workerData as WorkerInput;
const results = input.items.map((item) => ({
  path: item.path,
  parsed: parseFile(item.path, item.text),
}));

parentPort?.postMessage(results);