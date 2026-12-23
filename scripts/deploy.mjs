// Installs the already-built static bundle into Pixcall's per-user plugins folder.
// Backs up plugins.db and any previous ysm-studio install; never edits the registry directly.
import { cp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "dist");
const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
const appData = join(homedir(), "AppData", "Roaming", "Pixcall");
const target = join(appData, "plugins", manifest.id);
const db = join(homedir(), "AppData", "Local", "Pixcall", "database", "plugins.db");
if (manifest.id !== "ysm-studio" || manifest.version !== "0.4.18") throw new Error("unexpected manifest identity/version");
for (const required of ["index.html", "assets", "icons/icon.png", "l10n/zh-CN.json", "LICENSES/YSMParser-MIT.txt"]) {
  await stat(join(source, required));
}
if (!existsSync(db)) throw new Error("Pixcall plugins.db was not found; launch Pixcall once before installing");
const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const backup = join(root, "..", "_ref", `ysm-studio-install-backup-${stamp}`);
await mkdir(backup, { recursive: true });
await cp(db, join(backup, "plugins.db.bak"));
if (existsSync(target)) await cp(target, join(backup, "ysm-studio.before"), { recursive: true });
await mkdir(dirname(target), { recursive: true });
if (existsSync(target)) await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });
const files = [];
const walk = async (dir, rel = "") => { for (const entry of await readdir(dir, { withFileTypes: true })) { const next = rel ? `${rel}/${entry.name}` : entry.name; if (entry.isDirectory()) await walk(join(dir, entry.name), next); else files.push(next); } };
await walk(target);
const installed = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"));
console.log(JSON.stringify({ installed: `${installed.name}@${installed.version}`, target, backup, files: files.length, assets: files.filter((file) => file.startsWith("assets/")), entry: installed.contributes.viewers[0] }, null, 2));
