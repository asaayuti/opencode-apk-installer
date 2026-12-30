"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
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

test("adbPair and adbConnect validate input, run adb directly and detect text failures", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "pair"
        ? {
            ok: true,
            code: 0,
            stdout: "Successfully paired to 192.168.1.8:37123 [guid=adb-ABC-123]",
            stderr: "",
          }
        : null,
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "mdns" && spec.args[1] === "services"
        ? {
            ok: true,
            code: 0,
            stdout:
              "List of discovered mdns services\n" +
              "adb-ABC-123._adb-tls-connect._tcp.\tadb-ABC-123._adb-tls-connect._tcp.\t192.168.1.8:40001",
            stderr: "",
          }
        : null,
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "connect" && spec.args[1] === "192.168.1.8:40001"
        ? { ok: true, code: 0, stdout: "connected to 192.168.1.8:40001", stderr: "" }
        : null,
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "connect"
        ? { ok: true, code: 0, stdout: "failed to connect to '192.168.1.8:5555': Connection refused", stderr: "" }
        : null,
  ]);
  const tools = createTools(fake);

  const badAddress = await tools.adbPair("192.168.1.8; rm -rf /", "123456");
  assert.equal(badAddress.ok, false);
  assert.match(badAddress.error, /address/i);
  const badCode = await tools.adbPair("192.168.1.8:37123", "12ab56");
  assert.equal(badCode.ok, false);
  assert.match(badCode.error, /code/i);
  assert.equal(fake.calls.some((c) => c.program === "/usr/bin/adb"), false);

  const paired = await tools.adbPair("192.168.1.8:37123", "123 456");
  assert.equal(paired.ok, true);
  assert.equal(paired.guid, "adb-ABC-123");
  const pairCall = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "pair");
  assert.deepEqual(pairCall.args, ["pair", "192.168.1.8:37123", "123456"]);

  const mdns = await tools.adbMdnsServices();
  assert.equal(mdns.ok, true);
  const mdnsCall = fake.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "mdns");
  assert.deepEqual(mdnsCall.args, ["mdns", "services"]);

  const failed = await tools.adbConnect("192.168.1.8:5555");
  assert.equal(failed.ok, false);
  assert.match(failed.error, /failed to connect/);

  const connected = await tools.adbConnect("192.168.1.8:40001");
  assert.equal(connected.ok, true);
  const connectCall = fake.calls.find(
    (c) => c.program === "/usr/bin/adb" && c.args[0] === "connect" && c.args[1] === "192.168.1.8:40001"
  );
  assert.deepEqual(connectCall.args, ["connect", "192.168.1.8:40001"]);

  const badConnect = await tools.adbConnect("192.168.1.8");
  assert.equal(badConnect.ok, false);
  assert.match(badConnect.error, /address/i);
});

test("adbDisconnect targets one address, disconnects all when empty, and rejects bad input", async () => {
  const fake = createFakeProcess([
    (spec) => (spec.program === "/bin/sh" ? PROBE : null),
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "disconnect" && spec.args.length === 1
        ? { ok: true, code: 0, stdout: "disconnected everything", stderr: "" }
        : null,
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "disconnect" && spec.args[1] === "192.168.1.8:40001"
        ? { ok: true, code: 0, stdout: "disconnected 192.168.1.8:40001", stderr: "" }
        : null,
    (spec) =>
      spec.program === "/usr/bin/adb" && spec.args[0] === "disconnect"
        ? { ok: true, code: 0, stdout: "error: no such device '192.168.1.8:5555'", stderr: "" }
        : null,
  ]);
  const tools = createTools(fake);

  const bad = await tools.adbDisconnect("192.168.1.8; reboot");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /address/i);
  assert.equal(fake.calls.some((c) => c.program === "/usr/bin/adb"), false);

  const specific = await tools.adbDisconnect("192.168.1.8:40001");
  assert.equal(specific.ok, true);
  const specificCall = fake.calls.filter((c) => c.program === "/usr/bin/adb" && c.args[0] === "disconnect")[0];
  assert.deepEqual(specificCall.args, ["disconnect", "192.168.1.8:40001"]);

  const missing = await tools.adbDisconnect("192.168.1.8:5555");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no such device/);

  const all = await tools.adbDisconnect("");
  assert.equal(all.ok, true);
  const allCall = fake.calls.filter((c) => c.program === "/usr/bin/adb" && c.args[0] === "disconnect").at(-1);
  assert.deepEqual(allCall.args, ["disconnect"]);
});

test("detectMobileProject recognizes Android and cross-platform mobile projects", async (t) => {
  const findBin = ["/usr/bin/find", "/bin/find"].find((candidate) => fs.existsSync(candidate)) || "find";
  const probe = {
    ok: true,
    code: 0,
    stdout: [
      "HOME\t/home/tester",
      "TOOL_sh\t/bin/sh",
      `TOOL_find\t${findBin}`,
    ].join("\n"),
    stderr: "",
  };
  const calls = [];
  const fake = {
    RunAsync(spec) {
      calls.push(spec);
      if (spec.program === "/bin/sh" && spec.args.length === 2) return Promise.resolve(probe);
      return new Promise((resolve) => {
        execFile(spec.program, spec.args, { timeout: 5000 }, (error, stdout, stderr) => {
          resolve({
            ok: !error,
            code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
            stdout: stdout || "",
            stderr: stderr || "",
            timedOut: false,
          });
        });
      });
    },
  };
  const tools = createTools(fake);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "device-installer-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
  };

  write("android/app/build.gradle.kts", 'plugins { id("com.android.application") }\n');
  write("android/app/src/main/AndroidManifest.xml", "<manifest><application /></manifest>\n");
  write("manifest-only/src/main/AndroidManifest.xml", '<manifest><application android:label="X" /></manifest>\n');
  write("flutter/pubspec.yaml", "dependencies:\n  flutter:\n    sdk: flutter\n");
  fs.mkdirSync(path.join(root, "flutter", "android"), { recursive: true });
  write("rn/package.json", '{"dependencies":{"react-native":"0.73.0"}}\n');
  fs.mkdirSync(path.join(root, "rn", "android"), { recursive: true });
  write("expo/package.json", '{"dependencies":{"expo":"~50.0.0"}}\n');
  write("expo/app.json", '{"expo":{"name":"Demo"}}\n');
  write("capacitor/package.json", '{"dependencies":{"@capacitor/android":"5.0.0"}}\n');
  write("capacitor/capacitor.config.ts", "export default {};\n");
  fs.mkdirSync(path.join(root, "capacitor", "android"), { recursive: true });
  write("plain/package.json", '{"name":"web","dependencies":{"react":"18.0.0"}}\n');
  write("ignored/node_modules/pkg/android/AndroidManifest.xml", "<manifest><application /></manifest>\n");

  for (const dir of ["android", "manifest-only", "flutter", "rn", "expo", "capacitor"]) {
    const res = await tools.detectMobileProject(path.join(root, dir));
    assert.equal(res.ok, true, dir);
    assert.equal(res.mobile, true, dir + " should be mobile: " + JSON.stringify(res));
  }
  for (const dir of ["plain", "ignored"]) {
    const res = await tools.detectMobileProject(path.join(root, dir));
    assert.equal(res.ok, true, dir);
    assert.equal(res.mobile, false, dir + " should not be mobile: " + JSON.stringify(res));
  }

  const missing = await tools.detectMobileProject(path.join(root, "does-not-exist"));
  assert.equal(missing.ok, false);
  assert.equal(missing.mobile, false);
  assert.equal((await tools.detectMobileProject("relative/path")).ok, false);
  assert.equal((await tools.detectMobileProject("")).ok, false);

  const detectCall = calls.find((c) => c.program === "/bin/sh" && c.args.length === 5);
  assert.ok(detectCall);
  assert.equal(detectCall.args[0], "-c");
  assert.equal(detectCall.args[2], "sh");
  assert.ok(detectCall.args[3].startsWith("/"));
  assert.equal(detectCall.args[4], findBin);
  assert.equal(detectCall.timeout, 8);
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
