import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixtureRoot = path.join(repoRoot, "fixtures", "shop-api");
const oraclePath = path.join(fixtureRoot, "expected.json");
const makeScript = path.join(fixtureRoot, "make-expected.cjs");

function readOracle() {
  return JSON.parse(fs.readFileSync(oraclePath, "utf8")) as {
    files: string[];
    planted: Array<{ id: string; rule: string; file: string; line: number }>;
    internalEdges: unknown[];
    routes: unknown[];
  };
}

describe("fixtures/shop-api", () => {
  it("regenerates expected.json identical to the committed oracle", () => {
    const before = readOracle();
    execFileSync(process.execPath, [makeScript], { cwd: fixtureRoot, stdio: "pipe" });
    const after = readOracle();
    expect(after).toEqual(before);
  });

  it("meets fixture shape checks (files, planted issues, god file)", () => {
    const oracle = readOracle();
    expect(oracle.files).toHaveLength(29);
    expect(oracle.files).toContain("package.json");
    expect(new Set(oracle.planted.map((p) => p.id))).toEqual(
      new Set(["P1", "P2", "P3", "P4", "P5", "P6"])
    );
    expect(oracle.planted).toHaveLength(7);

    const paymentPath = path.join(fixtureRoot, "src/modules/payment/payment.service.js");
    const paymentLines = fs.readFileSync(paymentPath, "utf8").split(/\r?\n/).length;
    expect(paymentLines).toBeGreaterThanOrEqual(400);

    const p5 = oracle.planted.find((p) => p.id === "P5");
    expect(p5?.file).toBe("src/modules/payment/payment.service.js");

    expect(oracle.internalEdges.length).toBeGreaterThan(30);
    expect(oracle.routes.length).toBeGreaterThanOrEqual(10);
  });

  it("keeps GK-PLANTED markers at oracle line numbers", () => {
    const oracle = readOracle();
    for (const planted of oracle.planted) {
      const abs = path.join(fixtureRoot, planted.file);
      const line = fs.readFileSync(abs, "utf8").split(/\r?\n/)[planted.line - 1] ?? "";
      expect(line).toMatch(new RegExp(`GK-PLANTED:\\s*${planted.id}`));
    }
  });
});