import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { validateAllManifests } from "./validate-manifest.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(REPO_ROOT, "src");
const ICONS_DIR = path.join(REPO_ROOT, "assets", "icons");
const DIST_DIR = path.join(REPO_ROOT, "dist");

const STATIC_FILES = ["popup.html", "options.html", "styles.css"];
const ENTRY_POINTS = ["background.ts", "popup.ts", "options.ts"];

function copyStaticAssets(targetDir) {
  for (const file of STATIC_FILES) {
    fs.copyFileSync(path.join(SRC_DIR, file), path.join(targetDir, file));
  }

  const targetIconsDir = path.join(targetDir, "icons");
  fs.mkdirSync(targetIconsDir, { recursive: true });
  for (const icon of fs.readdirSync(ICONS_DIR)) {
    if (icon.endsWith(".png")) {
      fs.copyFileSync(path.join(ICONS_DIR, icon), path.join(targetIconsDir, icon));
    }
  }
}

function buildFirefoxManifest(chromeManifest) {
  const { background: _chromeBg, ...rest } = chromeManifest;
  return {
    ...rest,
    background: {
      scripts: ["background.js"],
      type: "module",
    },
    browser_specific_settings: {
      gecko: {
        id: "magpie-ext@motherlodelab.com",
        strict_min_version: "121.0",
      },
    },
  };
}

async function main() {
  const chromeManifestPath = path.join(REPO_ROOT, "manifest.chrome.json");
  const chromeManifest = JSON.parse(fs.readFileSync(chromeManifestPath, "utf8"));

  fs.rmSync(DIST_DIR, { recursive: true, force: true });

  for (const target of ["chrome", "firefox"]) {
    const outDir = path.join(DIST_DIR, target);
    fs.mkdirSync(outDir, { recursive: true });

    await build({
      entryPoints: ENTRY_POINTS.map((entry) => path.join(SRC_DIR, entry)),
      outdir: outDir,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: ["chrome120", "firefox121"],
      sourcemap: false,
      minify: false,
      legalComments: "none",
    });

    copyStaticAssets(outDir);

    const manifest =
      target === "firefox" ? buildFirefoxManifest(chromeManifest) : chromeManifest;
    fs.writeFileSync(
      path.join(outDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  }

  validateAllManifests();
  console.log("Built dist/chrome and dist/firefox successfully.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
