import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

const root = path.dirname(fileURLToPath(import.meta.url));
const fixtureParent = path.resolve(root, "..", "..", "..", "Minecraft", "个人YSM", "miku");

function findMikuRoot(): string {
  if (!fs.existsSync(fixtureParent)) throw new Error(`G1 fixture parent missing: ${fixtureParent}`);
  const stack = [fixtureParent];
  while (stack.length) {
    const dir = stack.pop()!;
    if (fs.existsSync(path.join(dir, "ysm.json"))) return dir;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) stack.push(path.join(dir, ent.name));
    }
  }
  throw new Error(`G1 fixture ysm.json missing under: ${fixtureParent}`);
}

function g1Fixture(): Plugin {
  return {
    name: "ysm-g1-readonly-fixture",
    configureServer(server) {
      const fixtureRoot = findMikuRoot();
      server.middlewares.use("/__g1/miku", (req, res) => {
        try {
          const rel = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
          const file = path.resolve(fixtureRoot, rel);
          if (!file.startsWith(fixtureRoot + path.sep) || !fs.statSync(file).isFile()) {
            res.statusCode = 404;
            res.end("fixture path not found");
            return;
          }
          res.setHeader("Content-Type", file.endsWith(".json") ? "application/json; charset=utf-8" : "image/png");
          res.setHeader("Cache-Control", "no-store");
          fs.createReadStream(file).pipe(res);
        } catch {
          res.statusCode = 400;
          res.end("invalid fixture path");
        }
      });
    },
  };
}

function g2EncryptedSamples(): Plugin {
  return {
    name: "ysm-g2-readonly-samples",
    configureServer(server) {
      const sampleRoot = path.resolve(fixtureParent, "..");
      const allowed = new Map<string, { file: string; depth: number }>();
      const walk = (dir: string, depth: number): void => {
        if (depth > 4) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(file, depth + 1);
          else if (entry.isFile() && entry.name.toLowerCase().endsWith(".ysm")) {
            const previous = allowed.get(entry.name);
            if (!previous || depth < previous.depth) allowed.set(entry.name, { file, depth });
          }
        }
      };
      walk(sampleRoot, 0);
      server.middlewares.use("/__g2/sample", (req, res) => {
        try {
          const name = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
          const entry = allowed.get(name);
          if (!entry || name.includes("/") || name.includes("\\")) {
            res.statusCode = 404;
            res.end("sample not found");
            return;
          }
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Cache-Control", "no-store");
          fs.createReadStream(entry.file).pipe(res);
        } catch {
          res.statusCode = 400;
          res.end("invalid sample name");
        }
      });
    },
  };
}

export default defineConfig({
  base: "./",
  resolve: { alias: { "@": path.resolve(root, "src/vendor/ysm-upstream") } },
  plugins: [
    g1Fixture(), g2EncryptedSamples(),
    viteStaticCopy({ targets: [
      { src: "manifest.json", dest: "." },
      { src: "icons/**/*", dest: "icons", rename: { stripBase: true } },
      { src: "l10n/*", dest: "l10n", rename: { stripBase: true } },
      { src: "LICENSE", dest: "." },
      { src: "NOTICE", dest: "." },
      { src: "THIRD-PARTY-NOTICES.md", dest: "." },
      { src: "LICENSES/*", dest: "LICENSES", rename: { stripBase: true } },
    ] }),
  ],
  build: {
    target: "es2022",
    rollupOptions: { input: path.resolve(root, "index.html") },
  },
});
