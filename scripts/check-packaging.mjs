import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJsonPath = resolve(rootDir, "package.json");
const pkg = JSON.parse(await readFile(packageJsonPath, "utf8"));

function fail(message) {
  throw new Error(`[check-packaging] ${message}`);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

async function readText(relativePath) {
  return await readFile(resolve(rootDir, relativePath), "utf8");
}

function assertFile(relativePath, label) {
  assert(existsSync(resolve(rootDir, relativePath)), `${label} is missing: ${relativePath}`);
}

// 1. Every conditional export target must exist.
for (const [subpath, entry] of Object.entries(pkg.exports ?? {})) {
  if (typeof entry === "string") {
    assertFile(entry, `exports["${subpath}"]`);
    continue;
  }

  for (const [condition, target] of Object.entries(entry)) {
    if (typeof target === "string") {
      assertFile(target, `exports["${subpath}"].${condition}`);
    }
  }
}

// 2. The root entry must not leak SMTP or nodemailer.
for (const file of ["dist/index.js", "dist/index.cjs", "dist/index.d.ts"]) {
  const text = await readText(file);
  assert(!text.includes("nodemailer"), `${file} must not reference nodemailer`);
  assert(!text.includes("SmtpSender"), `${file} must not reference SmtpSender`);
  assert(!text.includes("smtp-sender"), `${file} must not reference the SMTP module`);
}

// 3. The opt-in entry must keep nodemailer external and lazy.
for (const file of ["dist/smtp.js", "dist/smtp.cjs"]) {
  const text = await readText(file);
  assert(text.includes("nodemailer"), `${file} must reference the nodemailer peer`);
}

// 4. The subpath declarations must exist.
for (const file of [
  "dist/transports/smtp/index.d.ts",
  "dist/transports/smtp/smtp-sender.d.ts",
  "dist/transports/smtp/types.d.ts",
]) {
  assertFile(file, "SMTP declaration");
}

function assertErrorIdentity(SmtpSender, ConfigurationError, label) {
  let error;
  try {
    new SmtpSender({ host: "smtp.example.com", from: "" });
  } catch (err) {
    error = err;
  }

  assert(error, `${label}: invalid SmtpSender construction must throw`);
  assert(
    error instanceof ConfigurationError,
    `${label}: SmtpSender errors must be instanceof the root ConfigurationError`,
  );
}

// 5. Both module formats must expose SmtpSender, and error class identity must
// survive the multi-entry code splitting.
const esmRoot = await import(pathToFileURL(resolve(rootDir, "dist/index.js")).href);
const esmSmtp = await import(pathToFileURL(resolve(rootDir, "dist/smtp.js")).href);
assert(typeof esmSmtp.SmtpSender === "function", "dist/smtp.js must export SmtpSender");
assertErrorIdentity(esmSmtp.SmtpSender, esmRoot.ConfigurationError, "ESM");

const require = createRequire(import.meta.url);
const cjsRoot = require(resolve(rootDir, "dist/index.cjs"));
const cjsSmtp = require(resolve(rootDir, "dist/smtp.cjs"));
assert(typeof cjsSmtp.SmtpSender === "function", "dist/smtp.cjs must export SmtpSender");
assertErrorIdentity(cjsSmtp.SmtpSender, cjsRoot.ConfigurationError, "CJS");

console.log("[check-packaging] Root isolation, SMTP exports, and error identity verified.");
