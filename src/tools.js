// Host-process helpers for Device Installer: tool discovery, adb/AVD/Waydroid
// commands, and workspace APK discovery. No shell interpolation of device input.

"use strict";

const {
  isValidSerial,
  isValidAvdName,
  parseAdbHostPort,
  normalizePairingCode,
  parseAdbPairResult,
  parseAdbConnectResult,
  parseAdbDisconnectResult,
} = require("./devices");
const { keyCodeFor, planInputText, MAX_INPUT_TEXT_LENGTH } = require("./input");

// adb install of a release APK over wireless ADB can take minutes.
const INSTALL_TIMEOUT_SECONDS = 300;
const LAUNCH_TIMEOUT_SECONDS = 30;
const WAYDROID_INSTALL_LOCK_WAIT_SECONDS = 60;

const PROBE_SCRIPT = [
  'printf \'HOME\\t%s\\n\' "${HOME:-}"',
  'for n in adb emulator wd waydroid find sh timeout aapt; do',
  '  p="$(command -v "$n" 2>/dev/null || true)"',
  '  if [ -n "$p" ]; then printf \'TOOL_%s\\t%s\\n\' "$n" "$p"; fi',
  "done",
  'for p in "${HOME:-}/Android/Sdk/platform-tools/adb" "${HOME:-}/Android/Sdk/emulator/emulator" "${ANDROID_HOME:-}/platform-tools/adb" "${ANDROID_HOME:-}/emulator/emulator" "${ANDROID_SDK_ROOT:-}/platform-tools/adb" "${ANDROID_SDK_ROOT:-}/emulator/emulator" "${HOME:-}/.local/bin/wd" "${HOME:-}/.local/bin/waydroid" "${HOME:-}/Android/Sdk/build-tools/"*/aapt; do',
  '  if [ -n "$p" ] && [ -x "$p" ]; then printf \'FOUND\\t%s\\n\' "$p"; fi',
  "done",
  'printf \'ENV_ANDROID_HOME\\t%s\\n\' "${ANDROID_HOME:-}"',
  'printf \'ENV_ANDROID_SDK_ROOT\\t%s\\n\' "${ANDROID_SDK_ROOT:-}"',
].join("\n");

const MOBILE_PROJECT_SCRIPT = [
  "dir=$1",
  "findbin=${2:-find}",
  "matches() {",
  '  [ -f "$1" ] || return 1',
  "  pat=$2",
  '  while IFS= read -r line || [ -n "$line" ]; do',
  '    case "$line" in',
  '      *"$pat"*) return 0;;',
  "    esac",
  "  done < \"$1\"",
  "  return 1",
  "}",
  '[ -n "$dir" ] && [ -d "$dir" ] || exit 1',
  // 1) Android Gradle application plugin or applicationId in a module manifest.
  "\"$findbin\" \"$dir\" -maxdepth 4 \\( -name .git -o -name node_modules -o -name build -o -name .gradle -o -name .idea -o -name .kotlin -o -name Pods -o -name .dart_tool -o -name vendor -o -name dist \\) -prune -o -type f \\( -name 'build.gradle' -o -name 'build.gradle.kts' -o -name 'settings.gradle' -o -name 'settings.gradle.kts' \\) -print 2>/dev/null | while IFS= read -r f; do",
  '  if matches "$f" "com.android.application" || matches "$f" "android.application" || matches "$f" "applicationId"; then',
  "    printf 'MOBILE\\tandroid-gradle\\n'",
  "  fi",
  "done",
  // 2) AndroidManifest declaring an <application>.
  "\"$findbin\" \"$dir\" -maxdepth 5 \\( -name .git -o -name node_modules -o -name build -o -name .gradle -o -name .idea -o -name .kotlin -o -name Pods -o -name .dart_tool -o -name vendor -o -name dist \\) -prune -o -type f -name AndroidManifest.xml -print 2>/dev/null | while IFS= read -r f; do",
  '  if matches "$f" "<application"; then',
  "    printf 'MOBILE\\tandroid-manifest\\n'",
  "  fi",
  "done",
  // 3) Flutter app with an Android project folder.
  'if [ -d "$dir/android" ] && [ -f "$dir/pubspec.yaml" ] && matches "$dir/pubspec.yaml" "flutter:"; then',
  "  printf 'MOBILE\\tflutter\\n'",
  "fi",
  // 4) React Native / Expo / Capacitor with an Android project folder.
  'if [ -d "$dir/android" ] && [ -f "$dir/package.json" ]; then',
  "  if matches \"$dir/package.json\" '\"react-native\"' || matches \"$dir/package.json\" '\"expo\"' || matches \"$dir/package.json\" '\"@capacitor/android\"'; then",
  "    printf 'MOBILE\\tandroid-js\\n'",
  "  fi",
  "fi",
  // 5) Expo managed app config, and Capacitor config with android/.
  'if [ -f "$dir/package.json" ] && matches "$dir/package.json" \'"expo"\'; then',
  '  if [ -f "$dir/app.json" ] || [ -f "$dir/app.config.js" ] || [ -f "$dir/app.config.ts" ]; then',
  "    printf 'MOBILE\\texpo\\n'",
  "  fi",
  "fi",
  'if [ -d "$dir/android" ] && { [ -f "$dir/capacitor.config.json" ] || [ -f "$dir/capacitor.config.ts" ] || [ -f "$dir/capacitor.config.js" ]; }; then',
  "  printf 'MOBILE\\tcapacitor\\n'",
  "fi",
  "printf 'OTHER\\n'",
  "exit 0",
].join("\n");

/**
 * @param {unknown} err
 * @returns {string}
 */
function messageOf(err) {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;
  if (typeof err === "object" && typeof err.message === "string") return err.message;
  try {
    return String(err);
  } catch {
    return "Unknown error";
  }
}

/**
 * Turns a Process.RunAsync output (or spawn error) into a short readable message.
 * @param {any} res
 * @returns {string}
 */
function resultError(res) {
  if (!res) return "No result";
  if (res.error) return String(res.error).trim() || "Command failed";
  if (res.timedOut) return "Command timed out";
  const stderr = typeof res.stderr === "string" ? res.stderr.trim() : "";
  const stdout = typeof res.stdout === "string" ? res.stdout.trim() : "";
  const detail = stderr || stdout;
  if (detail) return detail.split(/\r?\n/).slice(0, 3).join(" · ").slice(0, 400);
  if (res.code !== undefined && res.code !== null) return "Exit code " + String(res.code);
  return "Command failed";
}

/**
 * Quotes one argument for a POSIX shell command line.
 * @param {string} arg
 * @returns {string}
 */
function quoteShellArg(arg) {
  const s = String(arg);
  if (s === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * @param {any} Process host Process service
 */
function createTools(Process) {
  /** @type {any | null} */
  let resolved = null;
  /** @type {Promise<any> | null} */
  let resolving = null;

  /**
   * @param {string} program
   * @param {string[]} args
   * @param {{timeout?: number, encoding?: string, env?: Record<string, string>}} [opts]
   * @returns {Promise<any>}
   */
  async function run(program, args, opts) {
    const options = opts || {};
    if (!Process || typeof Process.RunAsync !== "function") {
      return { ok: false, error: "Process service unavailable", stdout: "", stderr: "", code: undefined, timedOut: false };
    }
    try {
      const spec = {
        program,
        args: Array.isArray(args) ? args : [],
        timeout: typeof options.timeout === "number" && options.timeout > 0 ? options.timeout : 15,
        encoding: options.encoding || "utf8",
      };
      if (options.env) spec.env = options.env;
      const res = await Process.RunAsync(spec);
      return res || { ok: false, error: "No result", stdout: "", stderr: "", code: undefined, timedOut: false };
    } catch (err) {
      return { ok: false, error: messageOf(err), stdout: "", stderr: "", code: undefined, timedOut: false };
    }
  }

  /**
   * Resolves host paths once (HOME, adb, emulator, wd, waydroid, find, sh, SDK).
   * @returns {Promise<any>}
   */
  async function resolve() {
    if (resolved) return resolved;
    if (resolving) return resolving;
    resolving = (async () => {
      const info = {
        home: "",
        adb: "adb",
        emulator: "emulator",
        wd: "wd",
        waydroid: "waydroid",
        find: "/usr/bin/find",
        sh: "/bin/sh",
        timeout: "/usr/bin/timeout",
        sdk: "",
      };
      /** @type {Record<string, string>} */
      const parsed = {};
      /** @type {string[]} */
      const found = [];
      const probe = await run("/bin/sh", ["-c", PROBE_SCRIPT], { timeout: 6 });
      if (probe && probe.ok && typeof probe.stdout === "string") {
        for (const line of probe.stdout.split(/\r?\n/)) {
          const tab = line.indexOf("\t");
          if (tab <= 0) continue;
          const key = line.slice(0, tab);
          const value = line.slice(tab + 1).trim();
          if (!value) continue;
          if (key === "FOUND") found.push(value);
          else parsed[key] = value;
        }
      }
      const pickFound = (suffix) => found.find((p) => p === suffix || p.endsWith(suffix)) || "";
      const tool = (name) => parsed["TOOL_" + name] || "";
      info.home = parsed.HOME || "";
      info.adb = tool("adb") || pickFound("/adb") || (info.home ? info.home + "/Android/Sdk/platform-tools/adb" : "adb");
      info.emulator = tool("emulator") || pickFound("/emulator/emulator") || pickFound("/emulator") || (info.home ? info.home + "/Android/Sdk/emulator/emulator" : "emulator");
      info.wd = tool("wd") || pickFound("/wd") || (info.home ? info.home + "/.local/bin/wd" : "wd");
      info.waydroid = tool("waydroid") || pickFound("/waydroid") || "waydroid";
      info.find = tool("find") || "/usr/bin/find";
      info.sh = tool("sh") || "/bin/sh";
      info.timeout = tool("timeout") || "/usr/bin/timeout";
      info.aapt = tool("aapt") || pickFound("/aapt") || "aapt";
      const emuMatch = /^(.*)\/emulator\/emulator$/.exec(info.emulator);
      info.sdk = (emuMatch && emuMatch[1]) || parsed.ENV_ANDROID_HOME || parsed.ENV_ANDROID_SDK_ROOT || (info.home ? info.home + "/Android/Sdk" : "");
      resolved = info;
      return info;
    })();
    try {
      return await resolving;
    } finally {
      resolving = null;
    }
  }

  /** @returns {Promise<any>} */
  async function adbDevices() {
    const t = await resolve();
    return run(t.adb, ["devices", "-l"], { timeout: 6 });
  }

  /** @returns {Promise<any>} */
  async function adbMdnsServices() {
    const t = await resolve();
    return run(t.adb, ["mdns", "services"], { timeout: 6 });
  }

  /**
   * Pairs a phone using Android's wireless debugging pairing endpoint and code.
   * @param {unknown} address host:port shown in "Pair device with pairing code"
   * @param {unknown} code 6-digit pairing code
   * @returns {Promise<any>}
   */
  async function adbPair(address, code) {
    const target = parseAdbHostPort(address);
    const pairingCode = normalizePairingCode(code);
    if (!target) {
      return { ok: false, error: "Invalid ADB pairing address", stdout: "", stderr: "" };
    }
    if (!pairingCode) {
      return { ok: false, error: "Invalid ADB pairing code", stdout: "", stderr: "" };
    }
    const t = await resolve();
    const res = await run(t.adb, ["pair", target, pairingCode], { timeout: 20 });
    const parsed = parseAdbPairResult(res);
    return {
      ...res,
      ok: parsed.ok,
      error: parsed.ok ? "" : parsed.message,
      pairMessage: parsed.message,
      guid: parsed.guid,
    };
  }

  /**
   * Connects to a phone's wireless debugging (TLS) endpoint.
   * @param {unknown} address host:port shown on the Wireless debugging screen
   * @returns {Promise<any>}
   */
  async function adbConnect(address) {
    const target = parseAdbHostPort(address);
    if (!target) {
      return { ok: false, error: "Invalid ADB connect address", stdout: "", stderr: "" };
    }
    const t = await resolve();
    const res = await run(t.adb, ["connect", target], { timeout: 15 });
    const parsed = parseAdbConnectResult(res);
    return {
      ...res,
      ok: parsed.ok,
      error: parsed.ok ? "" : parsed.message,
      connectMessage: parsed.message,
    };
  }

  /**
   * Disconnects one wireless endpoint, or every wireless device when no
   * address is given.
   * @param {unknown} [address]
   * @returns {Promise<any>}
   */
  async function adbDisconnect(address) {
    const raw = String(address === undefined || address === null ? "" : address).trim();
    const target = raw ? parseAdbHostPort(raw) : "";
    if (raw && !target) {
      return { ok: false, error: "Invalid ADB disconnect address", stdout: "", stderr: "" };
    }
    const t = await resolve();
    const args = target ? ["disconnect", target] : ["disconnect"];
    const res = await run(t.adb, args, { timeout: 10 });
    const parsed = parseAdbDisconnectResult(res);
    return {
      ...res,
      ok: parsed.ok,
      error: parsed.ok ? "" : parsed.message,
      disconnectMessage: parsed.message,
    };
  }

  /** @returns {Promise<any>} */
  async function listAvds() {
    const t = await resolve();
    return run(t.emulator, ["-list-avds"], { timeout: 8 });
  }

  /**
   * @param {string} serial
   * @returns {Promise<string>}
   */
  async function emuAvdName(serial) {
    if (!isValidSerial(serial)) return "";
    const t = await resolve();
    const res = await run(t.adb, ["-s", serial, "emu", "avd", "name"], { timeout: 3 });
    if (!res || !res.ok || typeof res.stdout !== "string") return "";
    const lines = res.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return "";
    const name = lines[0];
    if (/^ko:/i.test(name)) return "";
    if (/^OK$/i.test(name)) return "";
    if (!isValidAvdName(name)) return "";
    return name;
  }

  /** @returns {Promise<any>} */
  async function waydroidStatus() {
    const t = await resolve();
    return run(t.wd, ["--timeout", "2", "waydroid", "status"], { timeout: 6 });
  }

  /**
   * Runs an ADB command for Waydroid through `wd`, closing lock fd 9 in the
   * child and wrapping it in an inner `timeout` so a hung adb can never keep
   * the global lock held after the host kills the wrapper.
   * @param {any} t resolved tools
   * @param {string[]} adbArgs
   * @param {{lockWait?: string, innerTimeoutSeconds?: number, timeout?: number, encoding?: string}} [opts]
   * @returns {Promise<any>}
   */
  function runWaydroidAdb(t, adbArgs, opts) {
    const options = opts || {};
    const lockWait = options.lockWait || "2";
    const inner = typeof options.innerTimeoutSeconds === "number" && options.innerTimeoutSeconds > 0
      ? options.innerTimeoutSeconds
      : 6;
    const outer = typeof options.timeout === "number" && options.timeout > inner
      ? options.timeout
      : inner + 3;
    const parts = [t.adb].concat(Array.isArray(adbArgs) ? adbArgs : []);
    let script = "exec 9>&-; exec ";
    if (t.timeout && /^[A-Za-z0-9/._-]+$/.test(t.timeout)) {
      script += quoteShellArg(t.timeout) + " -k 1 " + String(inner) + " ";
    }
    script += parts.map(quoteShellArg).join(" ");
    const runOpts = { timeout: outer, encoding: options.encoding || "utf8" };
    return run(t.wd, ["--timeout", lockWait, t.sh, "-c", script], runOpts);
  }

  /**
   * Installs an APK directly with `adb install -r -t`. Waydroid installs use
   * the `wd` lock so other sessions do not touch the device mid-install.
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {string} apkPath
   * @returns {Promise<any>}
   */
  async function installApk(serial, waydroid, apkPath) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    if (typeof apkPath !== "string" || !apkPath || apkPath.charAt(0) !== "/" || !/\.apk$/i.test(apkPath)) {
      return { ok: false, error: "Invalid APK path", stdout: "", stderr: "" };
    }
    const t = await resolve();
    const args = ["-s", serial, "install", "-r", "-t", apkPath];
    if (waydroid) {
      return runWaydroidAdb(t, args, {
        lockWait: String(WAYDROID_INSTALL_LOCK_WAIT_SECONDS),
        innerTimeoutSeconds: INSTALL_TIMEOUT_SECONDS,
        timeout: WAYDROID_INSTALL_LOCK_WAIT_SECONDS + INSTALL_TIMEOUT_SECONDS + 3,
      });
    }
    return run(t.adb, args, { timeout: INSTALL_TIMEOUT_SECONDS });
  }

  /**
   * Reads the package name and launcher activity from an APK using aapt.
   * @param {string} apkPath
   * @returns {Promise<{packageName: string, activityName: string}>}
   */
  async function apkLaunchInfo(apkPath) {
    const empty = { packageName: "", activityName: "" };
    if (typeof apkPath !== "string" || !apkPath || apkPath.charAt(0) !== "/" || !/\.apk$/i.test(apkPath)) {
      return empty;
    }
    const t = await resolve();
    const res = await run(t.aapt, ["dump", "badging", apkPath], { timeout: 10 });
    if (!res || !res.ok || typeof res.stdout !== "string") return empty;
    const pkg = /^package:\s+name='([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)'/m.exec(res.stdout);
    const act = /^launchable-activity:\s+name='([^']+)'/m.exec(res.stdout);
    const packageName = pkg ? pkg[1] : "";
    let activityName = act ? act[1].trim() : "";
    if (
      !activityName ||
      !/^[A-Za-z_.][A-Za-z0-9_.$]*$/.test(activityName) ||
      activityName.includes("..")
    ) {
      activityName = "";
    }
    return { packageName, activityName };
  }

  /**
   * Reads the package name from an APK using aapt.
   * @param {string} apkPath
   * @returns {Promise<string>}
   */
  async function apkPackageName(apkPath) {
    return (await apkLaunchInfo(apkPath)).packageName;
  }

  /**
   * Launches an installed app. Prefers an explicit `am start -n` component
   * from the APK's launchable activity, falling back to monkey.
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {string} packageName
   * @param {string} [activityName]
   * @returns {Promise<any>}
   */
  async function launchApk(serial, waydroid, packageName, activityName) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    if (typeof packageName !== "string" || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(packageName)) {
      return { ok: false, error: "Invalid package name", stdout: "", stderr: "" };
    }
    const hasActivity =
      typeof activityName === "string" &&
      /^[A-Za-z_.][A-Za-z0-9_.$]*$/.test(activityName) &&
      !activityName.includes("..");
    if (hasActivity) {
      const res = await adbShell(
        serial,
        waydroid,
        ["am", "start", "-n", packageName + "/" + activityName],
        LAUNCH_TIMEOUT_SECONDS
      );
      if (!res || res.ok || res.timedOut) return res;
    }
    return adbShell(
      serial,
      waydroid,
      ["monkey", "-p", packageName, "-c", "android.intent.category.LAUNCHER", "1"],
      LAUNCH_TIMEOUT_SECONDS
    );
  }

  /**
   * @param {string} ip
   * @returns {Promise<any>}
   */
  async function connectWaydroid(ip) {
    if (typeof ip !== "string" || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
      return { ok: false, error: "Invalid Waydroid IP address", stdout: "", stderr: "" };
    }
    const t = await resolve();
    return runWaydroidAdb(t, ["connect", ip + ":5555"], { lockWait: "3", innerTimeoutSeconds: 6, timeout: 9 });
  }

  /**
   * Starts Waydroid's user session from a detached child. Runs through `wd` so the
   * global lock is taken, closes fd 9 in the background child so the lock is
   * released when `wd` exits, and never starts anything headless.
   * @returns {Promise<any>}
   */
  async function waydroidStart() {
    const t = await resolve();
    if (!t.wd) return { ok: false, error: "wd wrapper not found", stdout: "", stderr: "" };
    const waydroid = /^[A-Za-z0-9/._-]+$/.test(t.waydroid) ? t.waydroid : "waydroid";
    const script =
      "nohup " + waydroid + " session start >/tmp/waydroid-session-opencode.log 2>&1 </dev/null 9>&- &";
    return run(t.wd, ["--timeout", "5", t.sh, "-c", script], { timeout: 8 });
  }

  /**
   * Runs `adb -s <serial> shell ...`; Waydroid serials always go through `wd`
   * with a short lock timeout.
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {string[]} shellArgs
   * @param {number} timeoutSeconds
   * @returns {Promise<any>}
   */
  async function adbShell(serial, waydroid, shellArgs, timeoutSeconds) {
    const t = await resolve();
    const args = ["-s", serial, "shell"].concat(shellArgs);
    if (waydroid) {
      return runWaydroidAdb(t, args, {
        lockWait: "2",
        innerTimeoutSeconds: 6,
        timeout: Math.max(9, timeoutSeconds + 1),
      });
    }
    return run(t.adb, args, { timeout: timeoutSeconds });
  }

  /**
   * Captures one PNG screenshot. For Waydroid the `wd` lock wait is kept short
   * (1 second) so preview polling never blocks other device work.
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {number} [timeoutSeconds]
   * @returns {Promise<any>}
   */
  async function screencapPng(serial, waydroid, timeoutSeconds) {
    if (!isValidSerial(serial)) {
      return { ok: false, error: "Invalid serial", stdout: "", stderr: "", stdoutBytes: undefined };
    }
    const t = await resolve();
    const seconds = typeof timeoutSeconds === "number" && timeoutSeconds > 0 ? timeoutSeconds : 6;
    const args = ["-s", serial, "exec-out", "screencap", "-p"];
    if (waydroid) {
      return runWaydroidAdb(t, args, {
        lockWait: "1",
        innerTimeoutSeconds: Math.max(3, Math.min(6, seconds - 1)),
        timeout: seconds + 2,
        encoding: "bytes",
      });
    }
    return run(t.adb, args, { timeout: seconds, encoding: "bytes" });
  }

  /**
   * @param {unknown} value
   * @returns {number | null}
   */
  function validCoordinate(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const rounded = Math.round(n);
    if (rounded < 0 || rounded > 100000) return null;
    return rounded;
  }

  /**
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {unknown} x
   * @param {unknown} y
   * @returns {Promise<any>}
   */
  async function inputTap(serial, waydroid, x, y) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    const px = validCoordinate(x);
    const py = validCoordinate(y);
    if (px === null || py === null) return { ok: false, error: "Invalid tap coordinate", stdout: "", stderr: "" };
    return adbShell(serial, waydroid, ["input", "tap", String(px), String(py)], 8);
  }

  /**
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {unknown} x1
   * @param {unknown} y1
   * @param {unknown} x2
   * @param {unknown} y2
   * @param {unknown} durationMs
   * @returns {Promise<any>}
   */
  async function inputSwipe(serial, waydroid, x1, y1, x2, y2, durationMs) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    const ax = validCoordinate(x1);
    const ay = validCoordinate(y1);
    const bx = validCoordinate(x2);
    const by = validCoordinate(y2);
    if (ax === null || ay === null || bx === null || by === null) {
      return { ok: false, error: "Invalid swipe coordinate", stdout: "", stderr: "" };
    }
    const raw = Number(durationMs);
    const duration = Number.isFinite(raw) ? Math.max(50, Math.min(5000, Math.round(raw))) : 300;
    return adbShell(serial, waydroid, ["input", "swipe", String(ax), String(ay), String(bx), String(by), String(duration)], 8);
  }

  /**
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {string} key
   * @returns {Promise<any>}
   */
  async function inputKey(serial, waydroid, key) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    const code = keyCodeFor(key);
    if (!code) return { ok: false, error: "Unsupported key", stdout: "", stderr: "" };
    return adbShell(serial, waydroid, ["input", "keyevent", code], 8);
  }

  /**
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {string} text
   * @returns {Promise<any>}
   */
  async function inputText(serial, waydroid, text) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    if (typeof text !== "string" || text.length === 0) {
      return { ok: false, error: "Text is required", stdout: "", stderr: "" };
    }
    if (text.length > MAX_INPUT_TEXT_LENGTH) {
      return { ok: false, error: "Text is too long (max " + MAX_INPUT_TEXT_LENGTH + " characters)", stdout: "", stderr: "" };
    }
    const steps = planInputText(text);
    if (steps.length === 0) return { ok: true, code: 0, stdout: "", stderr: "" };
    let last = { ok: true, code: 0, stdout: "", stderr: "" };
    for (const step of steps) {
      const shellArgs =
        step.kind === "key"
          ? ["input", "keyevent", step.keycode]
          : ["input", "text", step.value];
      last = await adbShell(serial, waydroid, shellArgs, 8);
      if (!last || !last.ok) return last || { ok: false, error: "Input failed", stdout: "", stderr: "" };
    }
    return last;
  }

  /**
   * Launches a stopped AVD with its visible emulator window (never `-no-window`).
   * @param {string} avdName
   * @returns {Promise<{ok: boolean, handle?: any, error?: string}>}
   */
  async function startAvd(avdName) {
    if (!isValidAvdName(avdName)) return { ok: false, error: "Invalid AVD name" };
    const t = await resolve();
    if (!Process || typeof Process.Spawn !== "function") return { ok: false, error: "Process service unavailable" };
    const env = { ANDROID_HOME: t.sdk, ANDROID_SDK_ROOT: t.sdk };
    if (t.home) env.HOME = t.home;
    try {
      const handle = Process.Spawn({
        program: t.emulator,
        args: ["-avd", avdName, "-gpu", "auto"],
        env,
        detached: true,
      });
      if (!handle) return { ok: false, error: "Emulator did not start" };
      return { ok: true, handle };
    } catch (err) {
      return { ok: false, error: messageOf(err) };
    }
  }

  /**
   * @param {string} serial
   * @returns {Promise<any>}
   */
  async function stopAvd(serial) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdout: "", stderr: "" };
    const t = await resolve();
    return run(t.adb, ["-s", serial, "emu", "kill"], { timeout: 8 });
  }

  /**
   * @param {string} relPath
   * @returns {string}
   */
  function variantOf(relPath) {
    const lower = String(relPath || "").toLowerCase();
    if (/(^|[._/-])debug([._/-]|$)/.test(lower)) return "debug";
    if (/(^|[._/-])release([._/-]|$)/.test(lower)) return "release";
    if (/(^|[._/-])profile([._/-]|$)/.test(lower)) return "profile";
    return "";
  }

  /**
   * @param {string} p
   * @returns {string}
   */
  function baseName(p) {
    const idx = p.lastIndexOf("/");
    return idx >= 0 ? p.slice(idx + 1) : p;
  }

  /**
   * Finds APKs under a workspace directory, newest first.
   * @param {string} directory absolute workspace folder
   * @returns {Promise<{ok: boolean, items: any[], error: string}>}
   */
  async function discoverApks(directory) {
    const dir = typeof directory === "string" ? directory.replace(/\/+$/, "") : "";
    if (!dir || dir.charAt(0) !== "/") return { ok: false, items: [], error: "Workspace directory is required" };
    const t = await resolve();
    const skipNames = [".git", "node_modules", ".gradle", ".idea", ".cxx", ".dart_tool", ".kotlin", ".expo", ".hg", ".svn", "Pods"];
    const args = [dir, "("];
    for (let i = 0; i < skipNames.length; i += 1) {
      if (i > 0) args.push("-o");
      args.push("-name", skipNames[i]);
    }
    args.push(")", "-prune", "-o", "-type", "f", "-name", "*.apk", "-printf", "%T@\\t%s\\t%p\\n");
    const res = await run(t.find, args, { timeout: 25 });
    const stdout = res && typeof res.stdout === "string" ? res.stdout : "";
    const prefix = dir + "/";
    /** @type {any[]} */
    const items = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) continue;
      const first = line.indexOf("\t");
      const second = first >= 0 ? line.indexOf("\t", first + 1) : -1;
      if (first < 0 || second < 0) continue;
      const mtime = Number.parseFloat(line.slice(0, first));
      const size = Number.parseInt(line.slice(first + 1, second), 10);
      const filePath = line.slice(second + 1);
      if (!filePath || !/\.apk$/i.test(filePath)) continue;
      if (!(filePath === dir || filePath.startsWith(prefix))) continue;
      if (seen.has(filePath)) continue;
      seen.add(filePath);
      const relPath = filePath.slice(prefix.length);
      items.push({
        path: filePath,
        relPath,
        name: baseName(filePath),
        sizeBytes: Number.isFinite(size) && size > 0 ? size : 0,
        mtimeMs: Number.isFinite(mtime) && mtime > 0 ? Math.round(mtime * 1000) : 0,
        variant: variantOf(relPath),
      });
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPath.localeCompare(b.relPath));
    const limited = items.slice(0, 40);
    if (limited.length === 0 && res && !res.ok) {
      return { ok: false, items: [], error: resultError(res) };
    }
    return { ok: true, items: limited, error: "" };
  }

  /**
   * Detects whether a workspace folder is a mobile app project that can build
   * an Android app (Android Gradle app module or application manifest,
   * Flutter/React Native/Expo/Capacitor with Android, Expo managed config).
   * @param {string} directory absolute workspace folder
   * @returns {Promise<{ok: boolean, mobile: boolean, kind: string, error: string}>}
   */
  async function detectMobileProject(directory) {
    const dir = typeof directory === "string" ? directory.replace(/\/+$/, "") : "";
    const miss = { ok: false, mobile: false, kind: "", error: "Workspace directory is required" };
    if (!dir || dir.charAt(0) !== "/") return miss;
    const t = await resolve();
    const res = await run(t.sh, ["-c", MOBILE_PROJECT_SCRIPT, "sh", dir, t.find], { timeout: 8 });
    if (!res || !res.ok) {
      return { ok: false, mobile: false, kind: "", error: resultError(res) };
    }
    const stdout = typeof res.stdout === "string" ? res.stdout : "";
    let kind = "";
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.split("\t");
      if (parts.length >= 2 && parts[0] === "MOBILE") {
        kind = parts[1];
        break;
      }
    }
    return { ok: true, mobile: !!kind, kind, error: "" };
  }

  return {
    resolve,
    run,
    adbDevices,
    adbMdnsServices,
    adbPair,
    adbConnect,
    adbDisconnect,
    listAvds,
    emuAvdName,
    waydroidStatus,
    connectWaydroid,
    waydroidStart,
    installApk,
    apkLaunchInfo,
    apkPackageName,
    launchApk,
    screencapPng,
    inputTap,
    inputSwipe,
    inputKey,
    inputText,
    startAvd,
    stopAvd,
    discoverApks,
    detectMobileProject,
  };
}

module.exports = {
  createTools,
  resultError,
  messageOf,
  quoteShellArg,
  INSTALL_TIMEOUT_SECONDS,
};
