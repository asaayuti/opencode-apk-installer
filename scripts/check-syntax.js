// Syntax-checks every shipped JavaScript file (CommonJS GUI files run in Rune).

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const files = ["init.js"];
for (const dir of ["src", "scripts", "tests"]) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) continue;
  for (const name of fs.readdirSync(full)) {
    if (name.endsWith(".js")) files.push(path.join(dir, name));
  }
}

let failed = 0;
for (const rel of files) {
  if (rel === "scripts/check-syntax.js") continue;
  const res = spawnSync(process.execPath, ["--check", path.join(root, rel)], { encoding: "utf8" });
  if (res.status !== 0) {
    failed += 1;
    process.stderr.write(`Syntax error in ${rel}:\n${res.stderr}\n`);
  }
}
if (failed > 0) process.exit(1);
console.log(`Syntax OK (${files.length} files)`);
