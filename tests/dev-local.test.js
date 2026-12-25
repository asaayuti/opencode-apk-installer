"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "dev-local.mjs");
const remoteSpec = "github:asaayuti/opencode-device-installer";

function run(configPath, command) {
  return spawnSync(process.execPath, [script, command], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, OPENCODE_CONFIG: configPath },
  });
}

test("dev-local switches the plugin source between remote and local checkout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-installer-dev-local-"));
  const configPath = path.join(dir, "opencode.json");
  const original = {
    plugins: ["opencode-snip", remoteSpec],
    provider: {},
  };
  fs.writeFileSync(configPath, JSON.stringify(original, null, 2) + "\n", "utf8");

  let res = run(configPath, "status");
  assert.equal(res.status, 0);
  assert.match(res.stdout, /REMOTE\s+github:asaayuti\/opencode-device-installer/);

  res = run(configPath, "local");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Plugin source -> /);
  let parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(parsed.plugins, ["opencode-snip", root]);
  const backups = fs.readdirSync(dir).filter((name) => name.startsWith("opencode.json.bak-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, backups[0]), "utf8")), original);

  res = run(configPath, "status");
  assert.match(res.stdout, new RegExp(`LOCAL\\s+${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

  res = run(configPath, "local");
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Already local:/);
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith("opencode.json.bak-")).length, 1);

  res = run(configPath, "remote");
  assert.equal(res.status, 0, res.stderr);
  parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(parsed.plugins, ["opencode-snip", remoteSpec]);
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith("opencode.json.bak-")).length, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("dev-local adds the plugin when no entry exists and rejects unknown commands", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-installer-dev-local-"));
  const configPath = path.join(dir, "opencode.json");
  fs.writeFileSync(configPath, JSON.stringify({ plugins: ["opencode-snip"] }, null, 2) + "\n", "utf8");

  let res = run(configPath, "status");
  assert.equal(res.status, 0);
  assert.match(res.stdout, /No opencode-device-installer entry found/);

  res = run(configPath, "nope");
  assert.equal(res.status, 1);
  assert.match(res.stdout, /Usage: node scripts\/dev-local\.mjs/);

  res = run(configPath, "local");
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(parsed.plugins, ["opencode-snip", root]);

  fs.rmSync(dir, { recursive: true, force: true });
});
