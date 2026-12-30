"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseAdbDevices,
  parseWaydroidStatus,
  parseEmulatorAvds,
  buildSnapshot,
  resolveSelection,
  isValidSerial,
  isValidAvdName,
  parseAdbHostPort,
  normalizePairingCode,
  parseAdbPairResult,
  parseAdbConnectResult,
  parseAdbDisconnectResult,
  parseAdbMdnsConnect,
  cleanModel,
} = require("../src/devices");

const ADB_TEXT = [
  "List of devices attached",
  "192.168.240.112:5555   device product:lineage_waydroid_x86_64 model:WayDroid_x86_64_Device device:waydroid_x86_64 transport_id:4",
  "adb-ABC123-XYZ._adb-tls-connect._tcp device product:serenity_p_id model:25028PC03G device:serenity transport_id:1",
  "emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:2",
  "R58M12345              unauthorized usb:1-1",
  "192.168.1.50:5555      offline",
  "",
].join("\n");

const WAYDROID_STATUS = [
  "Session:\tRUNNING",
  "Container:\tRUNNING",
  "Vendor type:\tMAINLINE",
  "IP address:\t192.168.240.112",
  "Session user:\tsayuti(1000)",
  "Wayland display:\twayland-0",
].join("\n");

test("ADB wireless validators normalize endpoints and pairing codes", () => {
  assert.equal(parseAdbHostPort(" 192.168.1.8:37123 "), "192.168.1.8:37123");
  assert.equal(parseAdbHostPort("Pixel.Local:40001"), "pixel.local:40001");
  assert.equal(parseAdbHostPort("[FD00::1]:5555"), "[fd00::1]:5555");
  assert.equal(parseAdbHostPort("192.168.1.8"), "");
  assert.equal(parseAdbHostPort(":5555"), "");
  assert.equal(parseAdbHostPort("192.168.1.999:5555"), "");
  assert.equal(parseAdbHostPort("192.168.1.8:0"), "");
  assert.equal(parseAdbHostPort("192.168.1.8:70000"), "");
  assert.equal(parseAdbHostPort("192.168.1.8:55; rm -rf /"), "");
  assert.equal(parseAdbHostPort("host:abc"), "");
  assert.equal(normalizePairingCode("123 456"), "123456");
  assert.equal(normalizePairingCode("123-456"), "123456");
  assert.equal(normalizePairingCode("12345"), "");
  assert.equal(normalizePairingCode("12ab56"), "");
});

test("ADB pair/connect result parsers trust output text over exit code", () => {
  const paired = parseAdbPairResult({
    ok: true,
    code: 0,
    stdout: "Successfully paired to 192.168.1.8:37123 [guid=adb-ABC-123]",
    stderr: "",
  });
  assert.equal(paired.ok, true);
  assert.equal(paired.guid, "adb-ABC-123");
  assert.match(paired.message, /Successfully paired/);

  const failedPair = parseAdbPairResult({ ok: true, code: 0, stdout: "Failed: Wrong password", stderr: "" });
  assert.equal(failedPair.ok, false);
  assert.match(failedPair.message, /Wrong password/);

  const connected = parseAdbConnectResult({ ok: true, code: 0, stdout: "already connected to 192.168.1.8:40001", stderr: "" });
  assert.equal(connected.ok, true);

  const failedConnect = parseAdbConnectResult({
    ok: true,
    code: 0,
    stdout: "failed to connect to '192.168.1.8:5555': Connection refused",
    stderr: "",
  });
  assert.equal(failedConnect.ok, false);
  assert.match(failedConnect.message, /failed to connect/);
});

test("ADB disconnect parser accepts specific/all success and rejects text errors", () => {
  const specific = parseAdbDisconnectResult({
    ok: true,
    code: 0,
    stdout: "disconnected 192.168.1.8:40001",
    stderr: "",
  });
  assert.equal(specific.ok, true);
  assert.match(specific.message, /192\.168\.1\.8:40001/);

  const all = parseAdbDisconnectResult({ ok: true, code: 0, stdout: "disconnected everything", stderr: "" });
  assert.equal(all.ok, true);

  const missing = parseAdbDisconnectResult({
    ok: true,
    code: 0,
    stdout: "error: no such device '192.168.1.8:5555'",
    stderr: "",
  });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /no such device/);
});

test("ADB mDNS parser finds the TLS connect endpoint for a paired guid", () => {
  const text = [
    "List of discovered mdns services",
    "adb-ABC-123._adb-tls-connect._tcp.\tadb-ABC-123._adb-tls-connect._tcp.\t192.168.1.8:40001",
    "adb-OTHER-999._adb-tls-connect._tcp.\tadb-OTHER-999._adb-tls-connect._tcp.\t192.168.1.9:5555",
    "adb-ABC-123._adb-tls-pairing._tcp.\tadb-ABC-123._adb-tls-pairing._tcp.\t192.168.1.8:37123",
  ].join("\n");
  assert.equal(parseAdbMdnsConnect(text, "adb-ABC-123"), "192.168.1.8:40001");
  assert.equal(parseAdbMdnsConnect(text, "adb-MISSING"), "");
  assert.equal(parseAdbMdnsConnect(text, ""), "");
});

test("parseAdbDevices parses wired, wireless, emulator and offline records", () => {
  const devices = parseAdbDevices(ADB_TEXT);
  assert.equal(devices.length, 5);
  const waydroid = devices[0];
  assert.equal(waydroid.serial, "192.168.240.112:5555");
  assert.equal(waydroid.state, "device");
  assert.equal(waydroid.model, "WayDroid_x86_64_Device");
  assert.equal(waydroid.transportId, "4");
  const phone = devices[1];
  assert.equal(phone.serial, "adb-ABC123-XYZ._adb-tls-connect._tcp");
  assert.equal(phone.model, "25028PC03G");
  const emulator = devices[2];
  assert.equal(emulator.serial, "emulator-5554");
  assert.equal(emulator.product, "sdk_gphone64_x86_64");
  assert.equal(devices[3].state, "unauthorized");
  assert.equal(devices[4].state, "offline");
});

test("parseAdbDevices ignores daemon noise and malformed lines", () => {
  const text = [
    "* daemon not running; starting now at tcp:5037",
    "* daemon started successfully",
    "List of devices attached",
    "not a device line",
    "",
  ].join("\n");
  assert.deepEqual(parseAdbDevices(text), []);
});

test("parseWaydroidStatus reads session, container, vendor and IP", () => {
  const status = parseWaydroidStatus(WAYDROID_STATUS);
  assert.equal(status.ok, true);
  assert.equal(status.sessionRunning, true);
  assert.equal(status.containerRunning, true);
  assert.equal(status.ip, "192.168.240.112");
  assert.equal(status.vendor, "MAINLINE");

  const stopped = parseWaydroidStatus("Session:\tSTOPPED\nContainer:\tRUNNING\nIP address:\t192.168.240.112");
  assert.equal(stopped.sessionRunning, false);
  assert.equal(stopped.containerRunning, true);
  assert.equal(stopped.containerFrozen, false);

  const frozen = parseWaydroidStatus("Session:\tRUNNING\nContainer:\tFROZEN\nIP address:\t192.168.240.112");
  assert.equal(frozen.sessionRunning, true);
  assert.equal(frozen.containerRunning, false);
  assert.equal(frozen.containerFrozen, true);
});

test("buildSnapshot marks a frozen Waydroid container as frozen and not running", () => {
  const devices = parseAdbDevices(ADB_TEXT);
  const snapshot = buildSnapshot({
    now: 1234,
    adbDevices: devices,
    avdNames: [],
    avdBySerial: {},
    waydroid: parseWaydroidStatus("Session:\tRUNNING\nContainer:\tFROZEN\nIP address:\t192.168.240.112"),
  });
  const wd = snapshot.groups.waydroid[0];
  assert.equal(wd.state, "frozen");
  assert.equal(wd.running, false);
  assert.equal(wd.containerFrozen, true);
  assert.equal(wd.containerRunning, false);
  assert.equal(snapshot.waydroid.containerFrozen, true);
});

test("parseEmulatorAvds keeps valid AVD names and skips noise", () => {
  const names = parseEmulatorAvds("Medium_Phone\n\nPixel_6_API36\nERROR: something\nbad name!/\nMedium_Phone\n");
  assert.deepEqual(names, ["Medium_Phone", "Pixel_6_API36"]);
});

test("buildSnapshot merges phones, running/stopped AVDs, and Waydroid", () => {
  const devices = parseAdbDevices(ADB_TEXT);
  const waydroid = parseWaydroidStatus(WAYDROID_STATUS);
  const snapshot = buildSnapshot({
    now: 1234,
    adbDevices: devices,
    avdNames: ["Medium_Phone", "Pixel_6_API36"],
    avdBySerial: { "emulator-5554": "Pixel_6_API36" },
    waydroid,
  });

  assert.equal(snapshot.fetchedAt, 1234);
  assert.equal(snapshot.groups.phones.length, 3);
  assert.equal(snapshot.groups.emulators.length, 2);
  assert.equal(snapshot.groups.waydroid.length, 1);

  const runningAvd = snapshot.groups.emulators.find((d) => d.running);
  assert.ok(runningAvd);
  assert.equal(runningAvd.id, "avd:Pixel_6_API36");
  assert.equal(runningAvd.serial, "emulator-5554");
  assert.equal(runningAvd.avd, "Pixel_6_API36");

  const stoppedAvd = snapshot.groups.emulators.find((d) => !d.running);
  assert.ok(stoppedAvd);
  assert.equal(stoppedAvd.id, "avd:Medium_Phone");
  assert.equal(stoppedAvd.state, "stopped");

  const wd = snapshot.groups.waydroid[0];
  assert.equal(wd.id, "waydroid");
  assert.equal(wd.running, true);
  assert.equal(wd.serial, "192.168.240.112:5555");
  assert.equal(wd.state, "device");
  assert.equal(snapshot.defaultId, "waydroid");

  const phone = snapshot.groups.phones.find((d) => d.name === "25028PC03G");
  assert.ok(phone);
  assert.equal(phone.id, "serial:adb-ABC123-XYZ._adb-tls-connect._tcp");
  assert.equal(phone.transport, "wifi");
  assert.equal(phone.running, true);
});

test("buildSnapshot does not duplicate a running AVD as a stopped entry", () => {
  const snapshot = buildSnapshot({
    adbDevices: parseAdbDevices("emulator-5554 device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1\n"),
    avdNames: ["Pixel_6_API36", "Medium_Phone"],
    avdBySerial: { "emulator-5554": "Pixel_6_API36" },
    waydroid: null,
  });
  const ids = snapshot.groups.emulators.map((d) => d.id);
  assert.deepEqual(ids.sort(), ["avd:Medium_Phone", "avd:Pixel_6_API36"]);
  assert.equal(snapshot.defaultId, "avd:Pixel_6_API36");
});

test("buildSnapshot falls back to an ADB Waydroid device when status fails", () => {
  const snapshot = buildSnapshot({
    adbDevices: parseAdbDevices(ADB_TEXT),
    waydroid: null,
    waydroidError: "wd lock busy",
    avdNames: [],
  });
  const wd = snapshot.groups.waydroid[0];
  assert.ok(wd);
  assert.equal(wd.running, true);
  assert.equal(wd.serial, "192.168.240.112:5555");
  assert.equal(snapshot.errors.waydroid, "wd lock busy");
});

test("buildSnapshot marks Waydroid no-adb when session runs without an ADB serial", () => {
  const snapshot = buildSnapshot({
    adbDevices: [],
    waydroid: parseWaydroidStatus(WAYDROID_STATUS),
    avdNames: [],
  });
  const wd = snapshot.groups.waydroid[0];
  assert.equal(wd.running, false);
  assert.equal(wd.state, "no-adb");
  assert.equal(wd.ip, "192.168.240.112");
  assert.equal(wd.sessionRunning, true);
});

test("buildSnapshot marks Waydroid stopped when status says stopped", () => {
  const snapshot = buildSnapshot({
    adbDevices: parseAdbDevices(ADB_TEXT),
    waydroid: parseWaydroidStatus("Session:\tSTOPPED\nContainer:\tRUNNING\nIP address:\t192.168.240.112"),
    avdNames: [],
  });
  const wd = snapshot.groups.waydroid[0];
  assert.equal(wd.running, false);
  assert.equal(wd.state, "stopped");
  assert.equal(snapshot.defaultId !== "waydroid", true);
});

test("resolveSelection keeps a valid saved target and falls back otherwise", () => {
  const snapshot = buildSnapshot({
    adbDevices: parseAdbDevices(ADB_TEXT),
    avdNames: ["Medium_Phone"],
    avdBySerial: { "emulator-5554": "Pixel_6_API36" },
    waydroid: parseWaydroidStatus(WAYDROID_STATUS),
  });
  assert.equal(resolveSelection(snapshot, "avd:Medium_Phone").id, "avd:Medium_Phone");
  assert.equal(resolveSelection(snapshot, "serial:missing").id, "waydroid");
  assert.equal(resolveSelection(snapshot, "").id, "waydroid");
  assert.equal(resolveSelection(buildSnapshot({}), "x"), null);
});

test("validators reject shell metacharacters and keep valid names", () => {
  assert.equal(isValidSerial("192.168.240.112:5555"), true);
  assert.equal(isValidSerial("adb-ABC._adb-tls-connect._tcp"), true);
  assert.equal(isValidSerial("192.168.1.2:5555;rm -rf /"), false);
  assert.equal(isValidSerial(""), false);
  assert.equal(isValidAvdName("Medium_Phone"), true);
  assert.equal(isValidAvdName("Pixel_6_API36"), true);
  assert.equal(isValidAvdName("bad name"), false);
  assert.equal(cleanModel("WayDroid_x86_64_Device"), "WayDroid x86 64 Device");
});
