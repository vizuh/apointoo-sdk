#!/usr/bin/env node
// Guards the published package contents.
//
// Runs `npm pack --dry-run --json`, reads the list of files npm would put in
// the tarball, and fails when:
//   - a path matches a forbidden pattern (local tool settings, dotfiles, env
//     files, tests, build caches), or
//   - a file consumers rely on is missing (entry points, every target of the
//     package.json `exports` map, LICENSE, README.md).
//
// `files` in package.json lists whole directories, so anything sitting in the
// packer's working tree under those directories is shipped unless excluded.
// This check is the backstop for that.
//
// Usage: node scripts/check-pack.mjs [extra npm pack flags]
//   e.g. node scripts/check-pack.mjs --ignore-scripts   (skip the prepack build)

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Paths that must never be published. Tested against POSIX style paths. */
const FORBIDDEN = [
  { name: "dotfile or dot-directory", re: /(^|\/)\.[^/]+/ },
  { name: "local override file (*.local, *.local.*)", re: /\.local(\.|$)/ },
  { name: "env file", re: /(^|\/)[^/]*\.env(\.[^/]*)?$/ },
  { name: "test file", re: /\.(test|spec)\.[^/]+$/ },
  { name: "test directory", re: /(^|\/)(__tests__|__mocks__)\// },
  { name: "TypeScript build cache", re: /\.tsbuildinfo$/ },
  { name: "log file", re: /\.log$/ },
  { name: "packed tarball", re: /\.tgz$/ },
  { name: "node_modules", re: /(^|\/)node_modules\// },
];

/** Files that must always be published, besides the `exports` targets. */
const REQUIRED = ["dist/index.js", "dist/index.d.ts", "LICENSE", "README.md"];

function fail(message) {
  console.error(`check-pack: ${message}`);
  process.exit(1);
}

/** Collects every string leaf of an `exports` value (string or nested conditions). */
function exportTargets(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => exportTargets(v, out));
  else if (value && typeof value === "object")
    Object.values(value).forEach((v) => exportTargets(v, out));
  return out;
}

/** Lifecycle scripts may print to stdout ahead of the JSON document. */
function parsePackJson(stdout) {
  const candidates = [stdout, stdout.slice(stdout.search(/^\[\s*$/m))];
  for (const text of candidates) {
    try {
      return JSON.parse(text);
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

function packedPaths(extraArgs) {
  const result = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", ...extraArgs],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === "win32",
    },
  );
  if (result.error) fail(`could not run npm: ${result.error.message}`);
  if (result.status !== 0) {
    fail(
      `npm pack --dry-run exited with ${result.status}\n${result.stdout}${result.stderr}`,
    );
  }
  const parsed = parsePackJson(result.stdout);
  const files = Array.isArray(parsed) ? parsed[0]?.files : undefined;
  if (!Array.isArray(files) || files.length === 0) {
    fail(`could not read a file list from npm output:\n${result.stdout}`);
  }
  return files.map((f) => String(f.path).replace(/\\/g, "/"));
}

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const paths = packedPaths(process.argv.slice(2));
const shipped = new Set(paths);

const forbidden = [];
for (const path of paths) {
  const hit = FORBIDDEN.find((rule) => rule.re.test(path));
  if (hit) forbidden.push(`${path}  (${hit.name})`);
}

const required = new Set(REQUIRED);
for (const target of exportTargets(pkg.exports)) {
  // Wildcard subpath targets cannot be checked as a single file.
  if (!target.includes("*")) required.add(target.replace(/^\.\//, ""));
}
const missing = [...required].filter((path) => !shipped.has(path));

if (forbidden.length > 0) {
  console.error(
    `check-pack: ${forbidden.length} forbidden path(s) would be published:`,
  );
  for (const line of forbidden) console.error(`  - ${line}`);
}
if (missing.length > 0) {
  console.error(
    `check-pack: ${missing.length} required file(s) missing from the package:`,
  );
  for (const path of missing) console.error(`  - ${path}`);
}
if (forbidden.length > 0 || missing.length > 0) process.exit(1);

console.log(
  `check-pack: OK, ${paths.length} files, ${required.size} required files present, no forbidden paths.`,
);
