import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED_PERMISSIONS = ["activeTab", "contextMenus", "storage", "scripting"];
const FORBIDDEN_PERMISSIONS = new Set([
  "<all_urls>",
  "http://*/*",
  "https://*/*",
  "*://*/*",
  "tabs",
  "webRequest",
  "cookies",
]);

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Manifest validation failed: ${message}`);
  }
}

export function validateDistManifest(target) {
  const dir = path.join(REPO_ROOT, "dist", target);
  const manifestPath = path.join(dir, "manifest.json");
  assert(fs.existsSync(manifestPath), `${manifestPath} does not exist`);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert(manifest.manifest_version === 3, `${target}: manifest_version must be 3`);
  assert(typeof manifest.name === "string" && manifest.name.length > 0, `${target}: missing name`);
  assert(
    typeof manifest.version === "string" && /^\d+\.\d+\.\d+/.test(manifest.version),
    `${target}: invalid version`,
  );

  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const hostPermissions = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];

  for (const req of REQUIRED_PERMISSIONS) {
    assert(permissions.includes(req), `${target}: missing required permission "${req}"`);
  }

  for (const perm of [...permissions, ...hostPermissions]) {
    assert(!FORBIDDEN_PERMISSIONS.has(perm), `${target}: forbidden permission "${perm}"`);
  }

  assert(
    hostPermissions.length === 1 && hostPermissions[0] === "http://127.0.0.1/*",
    `${target}: host_permissions must be strictly ["http://127.0.0.1/*"], got ${JSON.stringify(hostPermissions)}`,
  );

  // Verify referenced files exist inside dist/<target>
  assert(
    fs.existsSync(path.join(dir, manifest.action.default_popup)),
    `${target}: missing popup ${manifest.action.default_popup}`,
  );
  assert(
    fs.existsSync(path.join(dir, manifest.options_ui.page)),
    `${target}: missing options page ${manifest.options_ui.page}`,
  );
  for (const iconPath of Object.values(manifest.icons ?? {})) {
    assert(fs.existsSync(path.join(dir, String(iconPath))), `${target}: missing icon ${iconPath}`);
  }

  if (target === "chrome") {
    assert(
      manifest.background?.service_worker === "background.js",
      "chrome: background.service_worker must be background.js",
    );
    assert(fs.existsSync(path.join(dir, "background.js")), "chrome: missing background.js");
  }

  if (target === "firefox") {
    const gecko = manifest.browser_specific_settings?.gecko;
    assert(
      gecko?.id === "magpie-ext@motherlodelab.com",
      `firefox: unexpected gecko.id "${gecko?.id}"`,
    );
    assert(
      gecko?.strict_min_version === "121.0",
      `firefox: unexpected gecko.strict_min_version "${gecko?.strict_min_version}"`,
    );
    assert(
      Array.isArray(manifest.background?.scripts) &&
        manifest.background.scripts.includes("background.js"),
      "firefox: background.scripts must include background.js",
    );
    assert(fs.existsSync(path.join(dir, "background.js")), "firefox: missing background.js");
  }

  return manifest;
}

export function validateAllManifests() {
  validateDistManifest("chrome");
  validateDistManifest("firefox");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  validateAllManifests();
  console.log("Manifest validation passed for dist/chrome and dist/firefox.");
}
