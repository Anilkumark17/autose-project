import path from "node:path";

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

export function collectRouteMountPrefixes(
  repoRoot: string,
  files: Map<string, string>
): Map<string, string> {
  const routerVars = new Map<string, string>();
  const mounts = new Map<string, string>();

  for (const [rel, text] of files) {
    const dir = path.dirname(rel);
    const varRe = /const\s+(\w+)\s*=\s*require\s*\(\s*['"](\.\/[^'"]+)['"]\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = varRe.exec(text)) !== null) {
      let target = toPosix(path.join(dir, m[2].replace(/^\.\//, "")));
      if (!target.endsWith(".js") && !target.endsWith(".ts")) {
        target += ".js";
      }
      routerVars.set(`${rel}::${m[1]}`, target);
    }

    const importRe = /import\s+(\w+)\s+from\s+['"](\.\/[^'"]+)['"]/g;
    while ((m = importRe.exec(text)) !== null) {
      let target = toPosix(path.join(dir, m[2].replace(/^\.\//, "")));
      if (!/\.[jt]sx?$/.test(target)) {
        target += ".js";
      }
      routerVars.set(`${rel}::${m[1]}`, target);
    }

    const useRe = /app\.use\s*\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)\s*\)/g;
    while ((m = useRe.exec(text)) !== null) {
      const routeFile = routerVars.get(`${rel}::${m[2]}`);
      if (routeFile) {
        const prefix = m[1].endsWith("/") ? m[1].slice(0, -1) : m[1];
        mounts.set(routeFile, prefix);
      }
    }
  }

  return mounts;
}

export function applyMountPrefix(routePath: string, prefix?: string): string {
  if (!prefix) {
    return routePath;
  }
  const p = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return `${p}${routePath.startsWith("/") ? routePath : `/${routePath}`}`;
}