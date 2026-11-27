"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;

const EXTERNAL_LABELS = {
  express: "Express",
  mongoose: "MongoDB",
  stripe: "Stripe",
  jsonwebtoken: "JWT",
  bcrypt: "bcrypt",
  "socket.io": "Socket.IO",
  openai: "OpenAI",
  nodemailer: "Nodemailer",
  ioredis: "Redis",
  winston: "Winston",
  http: "Node",
};

const PLANTED_RULES = {
  P1: "forbidden-dep",
  P2: "cycle",
  P3: "cross-internal",
  P4: "forbidden-dep",
  P5: "oversized",
  P6: "n-plus-one",
};

function walkJsFiles(dir, base = ROOT) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsFiles(abs, base));
    } else if (entry.name.endsWith(".js")) {
      out.push(toPosix(path.relative(base, abs)));
    }
  }
  return out.sort();
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function readLines(rel) {
  const abs = path.join(ROOT, rel);
  const text = fs.readFileSync(abs, "utf8");
  return text.split(/\r?\n/);
}

function resolveRelative(fromFile, spec) {
  if (!spec.startsWith(".")) {
    return null;
  }
  const fromDir = path.dirname(path.join(ROOT, fromFile));
  let resolved = path.resolve(fromDir, spec);
  if (!fs.existsSync(resolved)) {
    if (fs.existsSync(resolved + ".js")) {
      resolved += ".js";
    } else if (fs.existsSync(path.join(resolved, "index.js"))) {
      resolved = path.join(resolved, "index.js");
    } else {
      return toPosix(path.relative(ROOT, resolved));
    }
  }
  if (fs.statSync(resolved).isDirectory()) {
    resolved = path.join(resolved, "index.js");
  }
  return toPosix(path.relative(ROOT, resolved));
}

function collectImports(file, lines) {
  const edges = [];
  const externals = new Set();
  const re = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  lines.forEach((line, idx) => {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(line)) !== null) {
      const spec = match[1];
      const lineNo = idx + 1;
      if (spec.startsWith(".")) {
        const to = resolveRelative(file, spec);
        edges.push({ from: file, to, line: lineNo });
      } else if (EXTERNAL_LABELS[spec]) {
        externals.add(EXTERNAL_LABELS[spec]);
      }
    }
  });
  return { edges, externals: [...externals].sort() };
}

function collectRoutes(file, lines, mountPrefix = "") {
  const routes = [];
  const re = /router\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi;
  lines.forEach((line, idx) => {
    let match;
    while ((match = re.exec(line)) !== null) {
      const method = match[1].toUpperCase();
      let routePath = match[2];
      if (mountPrefix) {
        const prefix = mountPrefix.endsWith("/") ? mountPrefix.slice(0, -1) : mountPrefix;
        routePath = `${prefix}${routePath.startsWith("/") ? routePath : `/${routePath}`}`;
      }
      routes.push({ file, method, path: routePath, line: idx + 1 });
    }
  });
  return routes;
}

function parseAppMounts(lines) {
  const routerVars = {};
  const varRe = /const\s+(\w+)\s*=\s*require\s*\(\s*['"](\.\/[^'"]+)['"]\s*\)/;
  lines.forEach((line) => {
    const m = line.match(varRe);
    if (m) {
      routerVars[m[1]] = toPosix(path.join("src", m[2].replace(/^\.\//, "")));
      if (!routerVars[m[1]].endsWith(".js")) {
        routerVars[m[1]] += ".js";
      }
    }
  });

  const mounts = [];
  const useRe = /app\.use\s*\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)\s*\)/;
  lines.forEach((line) => {
    const m = line.match(useRe);
    if (m && routerVars[m[2]]) {
      mounts.push({ prefix: m[1], routeFile: routerVars[m[2]] });
    }
  });
  return mounts;
}

function collectPlanted(file, lines) {
  const planted = [];
  lines.forEach((line, idx) => {
    const m = line.match(/\/\/\s*GK-PLANTED:\s*(P\d+)/);
    if (m) {
      const id = m[1];
      planted.push({
        id,
        rule: PLANTED_RULES[id],
        file,
        line: idx + 1,
      });
    }
  });
  return planted;
}

function subsystemGlobs() {
  return {
    auth: ["src/modules/auth/**"],
    payment: ["src/modules/payment/**"],
    orders: ["src/modules/orders/**"],
    chat: ["src/modules/chat/**"],
    notify: ["src/modules/notify/**"],
    shared: ["src/shared/**", "src/middleware/**", "src/config/**", "src/app.js", "src/server.js"],
  };
}

function main() {
  const files = ["package.json", ...walkJsFiles(path.join(ROOT, "src"))];
  const internalEdges = [];
  const externals = {};
  let routes = [];
  let planted = [];

  const appLines = readLines("src/app.js");
  const mounts = parseAppMounts(appLines);

  for (const file of files) {
    if (!file.endsWith(".js")) {
      continue;
    }
    const lines = readLines(file);
    const { edges, externals: ext } = collectImports(file, lines);
    internalEdges.push(...edges);
    if (ext.length) {
      externals[file] = ext;
    }
    planted.push(...collectPlanted(file, lines));

    const mount = mounts.find((m) => m.routeFile === file);
    routes.push(...collectRoutes(file, lines, mount?.prefix || ""));
  }

  const healthIdx = appLines.findIndex((l) => /app\.get\s*\(\s*['"]\/health['"]/.test(l));
  routes.push({ file: "src/app.js", method: "GET", path: "/health", line: healthIdx + 1 });

  const paymentFile = "src/modules/payment/payment.service.js";
  const paymentLines = readLines(paymentFile).length;

  const p2Files = planted.filter((p) => p.id === "P2");
  if (p2Files.length >= 2) {
    p2Files[0].target = p2Files[1].file;
    p2Files[1].target = p2Files[0].file;
  }

  const p1 = planted.find((p) => p.id === "P1");
  if (p1) {
    p1.target = "src/modules/payment/payment.model.js";
  }
  const p3 = planted.find((p) => p.id === "P3");
  if (p3) {
    p3.target = "src/modules/auth/user.model.js";
  }
  const p4 = planted.find((p) => p.id === "P4");
  if (p4) {
    p4.target = "src/modules/payment/payment.service.js";
  }

  const oracle = {
    files,
    subsystems: subsystemGlobs(),
    internalEdges: internalEdges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line),
    routes: routes.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    externals,
    planted: planted.sort((a, b) => a.id.localeCompare(b.id) || a.file.localeCompare(b.file)),
  };

  const outPath = path.join(ROOT, "expected.json");
  fs.writeFileSync(outPath, JSON.stringify(oracle, null, 2) + "\n");
  console.log("Wrote", outPath);
  console.log("payment.service.js lines:", paymentLines);
  console.log("planted:", planted.map((p) => `${p.id} ${p.file}:${p.line}`).join(", "));
}

main();