"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTools, resultError, quoteShellArg, INSTALL_TIMEOUT_SECONDS } = require("../src/tools");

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
    "TOOL_wd\t/home/tester/.local/bin/wd",
    "TOOL_waydroid\t/usr/bin/waydroid",
    "TOOL_find\t/usr/bin/find",
    "TOOL_sh\t/usr/bin/sh",
    "TOOL_aapt\t/usr/bin/aapt",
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

test("screencap and input helpers use wd with short lock timeouts for Waydroid", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) => {
      const joined = spec.args.join(" ");
      if (joined.includes("screencap")) {
        return { ok: true, code: 0, stdout: "", stderr: "", stdoutBytes: new Uint8Array([1, 2]), timedOut: false };
      }
      if (/\binput\b/.test(joined)) {
        return { ok: true, code: 0, stdout: "", stderr: "", timedOut: false };
      }
      return null;
    },
    (spec) => {
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "devices") {
        return { ok: true, code: 0, stdout: "List of devices attached\n", stderr: "" };
      }
      return null;
    },
  ]);
  const tools = createTools(fake);

  const wdCap = await tools.screencapPng("192.168.240.112:5555", true, 6);
  assert.equal(wdCap.ok, true);
  const wdCapCall = fake.calls.find((c) => c.program.endsWith("/wd") && c.args.join(" ").includes("screencap"));
  assert.deepEqual(wdCapCall.args.slice(0, 4), ["--timeout", "1", "/usr/bin/sh", "-c"]);
  assert.equal(
    wdCapCall.args[4],
    "exec 9>&-; exec /usr/bin/timeout -k 1 5 /usr/bin/adb -s 192.168.240.112:5555 exec-out screencap -p"
  );
  assert.equal(wdCapCall.encoding, "bytes");

  await tools.screencapPng("emulator-5554", false, 6);
  const adbCapCall = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args.includes("screencap"));
  assert.deepEqual(adbCapCall.args, ["-s", "emulator-5554", "exec-out", "screencap", "-p"]);
  assert.equal(adbCapCall.encoding, "bytes");

  await tools.inputTap("192.168.240.112:5555", true, 270, 1200);
  const tapCall = fake.calls.find((c) => c.program.endsWith("/wd") && / input tap /.test(c.args.join(" ")));
  assert.deepEqual(tapCall.args.slice(0, 4), ["--timeout", "2", "/usr/bin/sh", "-c"]);
  assert.equal(
    tapCall.args[4],
    "exec 9>&-; exec /usr/bin/timeout -k 1 6 /usr/bin/adb -s 192.168.240.112:5555 shell input tap 270 1200"
  );

  await tools.inputSwipe("emulator-5554", false, 10.4, 20, 30, 40, 250);
  const swipeCall = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args.includes("swipe"));
  assert.deepEqual(swipeCall.args, ["-s", "emulator-5554", "shell", "input", "swipe", "10", "20", "30", "40", "250"]);

  await tools.inputKey("emulator-5554", false, "back");
  const keyCall = fake.calls.find((c) => c.args.includes("keyevent"));
  assert.deepEqual(keyCall.args, ["-s", "emulator-5554", "shell", "input", "keyevent", "4"]);

  const badKey = await tools.inputKey("emulator-5554", false, "back; rm -rf /");
  assert.equal(badKey.ok, false);
  const badSerial = await tools.inputTap("bad serial", false, 1, 2);
  assert.equal(badSerial.ok, false);
  const badCoord = await tools.inputTap("emulator-5554", false, -1, 2);
  assert.equal(badCoord.ok, false);

  const callsBeforeText = fake.calls.length;
  await tools.inputText("192.168.240.112:5555", true, "hi there");
  const textCall = fake.calls.slice(callsBeforeText).find((c) => / input text /.test(c.args.join(" ")));
  assert.deepEqual(textCall.args.slice(0, 4), ["--timeout", "2", "/usr/bin/sh", "-c"]);
  assert.equal(
    textCall.args[4],
    "exec 9>&-; exec /usr/bin/timeout -k 1 6 /usr/bin/adb -s 192.168.240.112:5555 shell input text hi%sthere"
  );

  const callsBeforeMultiline = fake.calls.length;
  await tools.inputText("emulator-5554", false, "a\nb");
  const multi = fake.calls.slice(callsBeforeMultiline);
  assert.deepEqual(multi.map((c) => c.args.slice(c.args.indexOf("input"))), [
    ["input", "text", "a"],
    ["input", "keyevent", "KEYCODE_ENTER"],
    ["input", "text", "b"],
  ]);

  const tooLong = await tools.inputText("emulator-5554", false, "x".repeat(501));
  assert.equal(tooLong.ok, false);
  assert.equal(quoteShellArg("plain/serial:5555"), "plain/serial:5555");
  assert.equal(quoteShellArg("a b'c"), "'a b'\\''c'");
});

test("installApk installs directly with adb and uses wd for Waydroid", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) => (spec.program === "/home/tester/.local/bin/wd" ? { ok: true, code: 0, stdout: "Success\n", stderr: "" } : null),
    (spec) => (spec.program === "/usr/bin/adb" ? { ok: true, code: 0, stdout: "Success\n", stderr: "" } : null),
  ]);
  const tools = createTools(fake);

  const wdRes = await tools.installApk("192.168.240.112:5555", true, "/tmp/app-debug.apk");
  assert.equal(wdRes.ok, true);
  const wdCall = fake.calls.find((c) => c.program.endsWith("/wd"));
  assert.deepEqual(wdCall.args.slice(0, 3), ["--timeout", "60", "/usr/bin/sh"]);
  assert.equal(INSTALL_TIMEOUT_SECONDS, 300);
  assert.equal(
    wdCall.args[4],
    "exec 9>&-; exec /usr/bin/timeout -k 1 300 /usr/bin/adb -s 192.168.240.112:5555 install -r -t /tmp/app-debug.apk"
  );
  assert.equal(wdCall.timeout, 363);

  const adbRes = await tools.installApk("emulator-5554", false, "/tmp/app-debug.apk");
  assert.equal(adbRes.ok, true);
  const adbCall = fake.calls.find((c) => c.program === "/usr/bin/adb");
  assert.deepEqual(adbCall.args, ["-s", "emulator-5554", "install", "-r", "-t", "/tmp/app-debug.apk"]);
  assert.equal(adbCall.timeout, INSTALL_TIMEOUT_SECONDS);

  assert.equal((await tools.installApk("bad serial", false, "/tmp/app-debug.apk")).ok, false);
  assert.equal((await tools.installApk("emulator-5554", false, "relative.apk")).ok, false);
  assert.equal((await tools.installApk("emulator-5554", false, "/tmp/note.txt")).ok, false);
});

test("apkPackageName parses aapt badging and launchApk opens the app", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) =>
      spec.program === "/usr/bin/aapt"
        ? {
            ok: true,
            code: 0,
            stdout:
              "package: name='com.example.demo' versionCode='3' versionName='1.2'\n" +
              "launchable-activity: name='com.example.demo.MainActivity'  label='' icon=''\n",
            stderr: "",
          }
        : null,
    (spec) => (spec.program === "/home/tester/.local/bin/wd" ? { ok: true, code: 0, stdout: "", stderr: "" } : null),
    (spec) => (spec.program === "/usr/bin/adb" ? { ok: true, code: 0, stdout: "", stderr: "" } : null),
  ]);
  const tools = createTools(fake);

  assert.deepEqual(await tools.apkLaunchInfo("/tmp/app-debug.apk"), {
    packageName: "com.example.demo",
    activityName: "com.example.demo.MainActivity",
  });
  assert.equal(await tools.apkPackageName("/tmp/app-debug.apk"), "com.example.demo");
  assert.equal(await tools.apkPackageName("relative.apk"), "");

  const wd = await tools.launchApk("192.168.240.112:5555", true, "com.example.demo");
  assert.equal(wd.ok, true);
  const wdLaunch = fake.calls.find((c) => c.program.endsWith("/wd"));
  assert.deepEqual(wdLaunch.args.slice(0, 4), ["--timeout", "2", "/usr/bin/sh", "-c"]);
  assert.equal(
    wdLaunch.args[4],
    "exec 9>&-; exec /usr/bin/timeout -k 1 6 /usr/bin/adb -s 192.168.240.112:5555 shell monkey -p com.example.demo -c android.intent.category.LAUNCHER 1"
  );

  await tools.launchApk("emulator-5554", false, "com.example.demo", "com.example.demo.MainActivity");
  const adbStart = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args.includes("am"));
  assert.deepEqual(adbStart.args, [
    "-s",
    "emulator-5554",
    "shell",
    "am",
    "start",
    "-n",
    "com.example.demo/com.example.demo.MainActivity",
  ]);
  assert.equal(adbStart.timeout, 30);

  await tools.launchApk("emulator-5554", false, "com.example.demo");
  const adbLaunch = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args.includes("monkey"));
  assert.deepEqual(adbLaunch.args, [
    "-s",
    "emulator-5554",
    "shell",
    "monkey",
    "-p",
    "com.example.demo",
    "-c",
    "android.intent.category.LAUNCHER",
    "1",
  ]);
  assert.equal(adbLaunch.timeout, 30);
  assert.equal((await tools.launchApk("emulator-5554", false, "bad; rm -rf /")).ok, false);
  assert.equal(
    (await tools.launchApk("emulator-5554", false, "com.example.demo", "bad; rm -rf /")).ok,
    true
  );
});
