import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");

for (const target of ["chrome", "firefox"]) {
  const srcDir = path.join(DIST_DIR, target);
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing ${srcDir}; run "pnpm run build" first.`);
  }
  const zipPath = path.join(DIST_DIR, `magpie-ext-${target}.zip`);
  fs.rmSync(zipPath, { force: true });
  execFileSync("zip", ["-rq", zipPath, "."], { cwd: srcDir, stdio: "inherit" });
  console.log(`Packed ${path.relative(REPO_ROOT, zipPath)}`);
}
