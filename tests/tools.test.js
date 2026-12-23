"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTools, resultError } = require("../lib/tools");

function createFakeProcess(handlers) {
  const calls = [];
  const spawned = [];
  return {
    calls,
    spawned,
    async RunAsync(spec) {
      calls.push(spec);
      for (const handler of handlers) {
        const result = handler(spec);
        if (result) return result;
      }
      return { ok: false, code: 127, stdout: "", stderr: "not mocked", error: undefined, timedOut: false };
    },
    Spawn(spec) {
      spawned.push(spec);
      return {
        Kill() {},
        Running() {
          return true;
        },
        WaitAsync() {
          return new Promise(() => {});
        },
        Exited: { Connect() { return { Disconnect() {} }; } },
        OutputBytes: { Connect() { return { Disconnect() {} }; } },
      };
    },
  };
}

const PROBE = {
  ok: true,
  code: 0,
  stdout: [
    "HOME\t/home/tester",
    "TOOL_adb\t/usr/bin/adb",
    "TOOL_emulator\t/home/tester/Android/Sdk/emulator/emulator",
    "TOOL_ffmpeg\t/usr/bin/ffmpeg",
    "TOOL_wd\t/home/tester/.local/bin/wd",
    "TOOL_waydroid\t/usr/bin/waydroid",
    "TOOL_find\t/usr/bin/find",
    "TOOL_sh\t/usr/bin/sh",
  ].join("\n"),
  stderr: "",
};

test("waydroid operations go through wd and start releases the lock fd", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) =>
      spec.program === "/home/tester/.local/bin/wd" && spec.args.includes("status")
        ? { ok: true, code: 0, stdout: "Session:\tRUNNING\nIP address:\t192.168.240.112", stderr: "" }
        : null,
    (spec) =>
      spec.program === "/home/tester/.local/bin/wd" && spec.args.includes("status")
        ? null
        : spec.program === "/home/tester/.local/bin/wd"
          ? { ok: true, code: 0, stdout: "", stderr: "" }
          : null,
    (spec) =>
      spec.program === "/home/tester/.local/bin/wd" && spec.args[0] === "--timeout" && spec.args.includes("waydroid")
        ? { ok: true, code: 0, stdout: "", stderr: "" }
        : null,
  ]);
  const tools = createTools(fake);

  const status = await tools.waydroidStatus();
  assert.equal(status.ok, true);
  const statusCall = fake.calls.find((c) => c.program.endsWith("/wd") && c.args.includes("status"));
  assert.deepEqual(statusCall.args, ["--timeout", "2", "waydroid", "status"]);

  const start = await tools.waydroidStart();
  assert.equal(start.ok, true);
  const startCall = fake.calls.find((c) => c.program.endsWith("/wd") && c.args[0] === "--timeout" && c.args.includes("-c"));
  assert.ok(startCall);
  assert.equal(startCall.args[0], "--timeout");
  assert.equal(startCall.args[1], "5");
  const script = startCall.args[startCall.args.length - 1];
  assert.match(script, /nohup \/usr\/bin\/waydroid session start/);
  assert.match(script, /9>&-/);
  assert.match(script, /&$/);

  await tools.screencapPng("192.168.240.112:5555", true);
  const capCall = fake.calls.find((c) => c.encoding === "bytes");
  assert.ok(capCall);
  assert.equal(capCall.program, "/home/tester/.local/bin/wd");
  assert.deepEqual(capCall.args, ["--timeout", "2", "/usr/bin/adb", "-s", "192.168.240.112:5555", "exec-out", "screencap", "-p"]);
});

test("startAvd spawns a visible emulator window with SDK env and rejects bad names", async () => {
  const fake = createFakeProcess([(spec) => (spec.program === "/bin/sh" ? PROBE : null)]);
  const tools = createTools(fake);
  const bad = await tools.startAvd("bad name");
  assert.equal(bad.ok, false);
  const started = await tools.startAvd("Medium_Phone");
  assert.equal(started.ok, true);
  assert.equal(fake.spawned.length, 1);
  const spec = fake.spawned[0];
  assert.equal(spec.program, "/home/tester/Android/Sdk/emulator/emulator");
  assert.deepEqual(spec.args, ["-avd", "Medium_Phone", "-gpu", "auto"]);
  assert.equal(spec.detached, true);
  assert.equal(spec.args.includes("-no-window"), false);
  assert.equal(spec.env.ANDROID_HOME, "/home/tester/Android/Sdk");
});

test("discoverApks parses find output, sorts newest first, and classifies variants", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) =>
      spec.program === "/usr/bin/find"
        ? {
            ok: true,
            code: 0,
            stdout: [
              "1700000000\t1200\t/work/app/app/build/outputs/apk/release/app-release.apk",
              "1700000500\t2400\t/work/app/app/build/outputs/apk/debug/app-debug.apk",
              "1699999000\t900\t/work/app/other/notes.apk",
              "1700000001\t10\t/outside/evil.apk",
            ].join("\n"),
            stderr: "",
          }
        : null,
  ]);
  const tools = createTools(fake);
  const result = await tools.discoverApks("/work/app");
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].name, "app-debug.apk");
  assert.equal(result.items[0].variant, "debug");
  assert.equal(result.items[0].relPath, "app/build/outputs/apk/debug/app-debug.apk");
  assert.equal(result.items[1].variant, "release");
  assert.equal(result.items[2].name, "notes.apk");
  assert.equal(result.items.some((item) => item.path === "/outside/evil.apk"), false);
  const findCall = fake.calls.find((c) => c.program === "/usr/bin/find");
  assert.equal(findCall.args[0], "/work/app");
  assert.ok(findCall.args.includes("-prune"));
  assert.ok(findCall.args.includes("node_modules"));
});

test("adbDevices/listAvds/stopAvd target the resolved adb and emulator binaries", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) => ({ ok: true, code: 0, stdout: "List of devices attached\n", stderr: "" }),
  ]);
  const tools = createTools(fake);
  await tools.adbDevices();
  await tools.listAvds();
  await tools.stopAvd("emulator-5554");
  const adbCall = fake.calls.find((c) => c.args[0] === "devices");
  assert.equal(adbCall.program, "/usr/bin/adb");
  const emuList = fake.calls.find((c) => c.program.endsWith("/emulator/emulator") && c.args[0] === "-list-avds");
  assert.ok(emuList);
  const kill = fake.calls.find((c) => c.args.includes("emu") && c.args.includes("kill"));
  assert.deepEqual(kill.args, ["-s", "emulator-5554", "emu", "kill"]);
});

test("resultError prefers explicit error and trims command output", () => {
  assert.equal(resultError({ ok: false, error: "boom" }), "boom");
  assert.equal(resultError({ ok: false, coded: 0, code: 2, stdout: "", stderr: "line1\nline2\nline3\nline4" }), "line1 · line2 · line3");
  assert.equal(resultError({ ok: false, timedOut: true }), "Command timed out");
});
