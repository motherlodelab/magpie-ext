import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");
const ZIP_PATH = path.join(DIST_DIR, "magpie-ext-source.zip");

const REQUIRED_PATHS = [
  "src",
  "assets",
  "scripts",
  "manifest.chrome.json",
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "README.md",
  "LICENSE",
];

const OPTIONAL_PATHS = ["pnpm-workspace.yaml"];

const EXCLUDED_NAMES = new Set(["node_modules", "dist", ".git", ".DS_Store"]);

function collectFiles(relPath, out) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const stat = fs.statSync(fullPath);

  if (stat.isFile()) {
    out.push(relPath.split(path.sep).join("/"));
    return;
  }

  if (stat.isDirectory()) {
    const entries = fs.readdirSync(fullPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (EXCLUDED_NAMES.has(entry.name)) {
        continue;
      }
      collectFiles(path.join(relPath, entry.name), out);
    }
  }
}

function main() {
  const files = [];

  for (const rel of REQUIRED_PATHS) {
    const full = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required source path: ${rel}`);
    }
    collectFiles(rel, files);
  }

  for (const rel of OPTIONAL_PATHS) {
    const full = path.join(REPO_ROOT, rel);
    if (fs.existsSync(full)) {
      collectFiles(rel, files);
    }
  }

  files.sort((a, b) => a.localeCompare(b));

  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.rmSync(ZIP_PATH, { force: true });

  execFileSync("zip", ["-X", "-q", ZIP_PATH, "-@"], {
    cwd: REPO_ROOT,
    input: `${files.join("\n")}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });

  console.log(`Packed ${path.relative(REPO_ROOT, ZIP_PATH)} (${files.length} files)`);
}

main();
