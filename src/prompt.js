// Prompt builders for Device Installer. Pure string functions (no host APIs).

"use strict";

const { isValidSerial } = require("./devices");

/**
 * POSIX single-quote a path for a runnable example command inside the prompt.
 * @param {string} value
 * @returns {string}
 */
function quoteArg(value) {
  const text = String(value == null ? "" : value);
  if (text.length > 0 && /^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

/**
 * @param {string} kind
 * @param {"en" | "id"} language
 * @returns {string}
 */
function kindLabel(kind, language) {
  if (language === "id") {
    if (kind === "waydroid") return "Waydroid";
    if (kind === "emulator") return "Android Emulator";
    return "HP Android";
  }
  if (kind === "waydroid") return "Waydroid";
  if (kind === "emulator") return "Android Emulator";
  return "Android phone";
}

/**
 * Builds the install prompt the plugin sends to the composer/session.
 *
 * @param {{ apk: {path: string, name?: string}, device: {kind: string, name: string, serial: string, avd?: string}, language?: string }} input
 * @returns {string}
 */
function buildInstallPrompt(input) {
  const apk = input && input.apk ? input.apk : { path: "" };
  const device = input && input.device ? input.device : { kind: "phone", name: "", serial: "" };
  const language = String(input && input.language || "").toLowerCase().startsWith("id") ? "id" : "en";
  const apkPath = String(apk.path || "");
  const serial = String(device.serial || "");
  const deviceName = String(device.name || serial || "device");
  const kind = device.kind === "waydroid" || device.kind === "emulator" ? device.kind : "phone";
  const safeSerial = isValidSerial(serial) ? serial : "<serial>";
  const quotedApk = quoteArg(apkPath);
  const kindText = kindLabel(kind, language);

  if (language === "id") {
    const lines = [
      "Pasang dan jalankan APK berikut di perangkat Android:",
      "- APK: `" + apkPath + "`",
      "- Perangkat: " + deviceName + " (" + kindText + ", serial `" + safeSerial + "`)",
      "",
      "Langkah:",
    ];
    if (kind === "waydroid") {
      lines.push(
        "1. Perangkat ini Waydroid. Semua akses ADB ke serial ini wajib lewat wrapper `~/.local/bin/wd` agar memakai lock global:",
        "   `~/.local/bin/wd --timeout 60 adb -s " + safeSerial + " install -r -t " + quotedApk + "`",
        "   Jangan panggil `adb`/`waydroid` langsung untuk serial ini, jangan hentikan sesi Waydroid, dan jangan jalankan `adb kill-server`.",
        "2. Setelah terpasang, buka aplikasi yang baru dipasang lalu laporkan hasilnya."
      );
    } else {
      lines.push("1. Pastikan perangkat `" + safeSerial + "` masih terhubung (`adb devices -l`).");
      if (kind === "emulator") {
        lines.push(
          "   Ini Android Emulator" + (device.avd ? " (AVD `" + device.avd + "`)" : "") + "; jangan jalankan emulator tanpa jendela (`-no-window`)."
        );
      }
      lines.push(
        "2. Pasang APK: `adb -s " + safeSerial + " install -r -t " + quotedApk + "`",
        "3. Buka aplikasi yang baru terpasang (cari package name dari APK bila perlu), lalu laporkan hasilnya."
      );
    }
    lines.push("", "Hanya target perangkat `" + safeSerial + "`; jangan memasang ke perangkat lain.");
    return lines.join("\n");
  }

  const lines = [
    "Install and launch this APK on the Android device below:",
    "- APK: `" + apkPath + "`",
    "- Device: " + deviceName + " (" + kindText + ", serial `" + safeSerial + "`)",
    "",
    "Steps:",
  ];
  if (kind === "waydroid") {
    lines.push(
      "1. This device is Waydroid. All ADB access to this serial must go through the `~/.local/bin/wd` wrapper so it takes the global lock:",
      "   `~/.local/bin/wd --timeout 60 adb -s " + safeSerial + " install -r -t " + quotedApk + "`",
      "   Do not call `adb`/`waydroid` directly for this serial, do not stop the Waydroid session, and do not run `adb kill-server`.",
      "2. After installing, launch the app and report the result."
    );
  } else {
    lines.push("1. Confirm the device `" + safeSerial + "` is still connected (`adb devices -l`).");
    if (kind === "emulator") {
      lines.push(
        "   This is an Android Emulator" + (device.avd ? " (AVD `" + device.avd + "`)" : "") + "; never run it headless (`-no-window`)."
      );
    }
    lines.push(
      "2. Install the APK: `adb -s " + safeSerial + " install -r -t " + quotedApk + "`",
      "3. Launch the newly installed app (find its package name from the APK if needed) and report the result."
    );
  }
  lines.push("", "Target only device `" + safeSerial + "`; do not install to any other device.");
  return lines.join("\n");
}

module.exports = {
  quoteArg,
  kindLabel,
  buildInstallPrompt,
};
