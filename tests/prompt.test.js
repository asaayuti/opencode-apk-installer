"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildInstallPrompt, quoteArg } = require("../src/prompt");

const APK = { path: "/home/sayuti/Documents/projects/app/app/build/outputs/apk/debug/app-debug.apk", name: "app-debug.apk" };

test("Waydroid prompt routes every ADB call through the wd wrapper", () => {
  const prompt = buildInstallPrompt({
    apk: APK,
    device: { kind: "waydroid", name: "Waydroid", serial: "192.168.240.112:5555" },
    language: "id",
  });
  assert.match(prompt, /~\/\.local\/bin\/wd --timeout 60 adb -s 192\.168\.240\.112:5555 install -r -t \/home\/sayuti/);
  assert.match(prompt, /Jangan panggil `adb`\/`waydroid` langsung/);
  assert.match(prompt, /jangan hentikan sesi Waydroid/);
  assert.doesNotMatch(prompt, /^adb -s/m);
});

test("Emulator prompt targets the exact serial and forbids headless", () => {
  const prompt = buildInstallPrompt({
    apk: APK,
    device: { kind: "emulator", name: "Pixel_6_API36", serial: "emulator-5554", avd: "Pixel_6_API36" },
    language: "en",
  });
  assert.match(prompt, /adb -s emulator-5554 install -r -t \/home\/sayuti/);
  assert.match(prompt, /AVD `Pixel_6_API36`/);
  assert.match(prompt, /never run it headless/);
  assert.match(prompt, /Target only device `emulator-5554`/);
});

test("Phone prompt uses direct adb and does not mention wd", () => {
  const prompt = buildInstallPrompt({
    apk: APK,
    device: { kind: "phone", name: "25028PC03G", serial: "adb-ABC._adb-tls-connect._tcp" },
    language: "en",
  });
  assert.match(prompt, /adb -s adb-ABC\._adb-tls-connect\._tcp install -r -t/);
  assert.doesNotMatch(prompt, /~\/\.local\/bin\/wd/);
});

test("prompt quotes paths containing spaces and quotes", () => {
  const prompt = buildInstallPrompt({
    apk: { path: "/tmp/my build/app's debug.apk", name: "app's debug.apk" },
    device: { kind: "emulator", name: "Medium_Phone", serial: "emulator-5554", avd: "Medium_Phone" },
    language: "en",
  });
  assert.match(prompt, /'\/tmp\/my build\/app'\\''s debug\.apk'/);
  assert.equal(quoteArg("plain/path.apk"), "plain/path.apk");
});
