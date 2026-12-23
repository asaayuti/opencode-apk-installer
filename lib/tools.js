// Host-process helpers for Device Installer: tool discovery, adb/AVD/Waydroid
// commands, and workspace APK discovery. No shell interpolation of device input.

"use strict";

const { isValidSerial, isValidAvdName } = require("./devices");

const PROBE_SCRIPT = [
  'printf \'HOME\\t%s\\n\' "${HOME:-}"',
  'for n in adb emulator ffmpeg wd waydroid find sh; do',
  '  p="$(command -v "$n" 2>/dev/null || true)"',
  '  if [ -n "$p" ]; then printf \'TOOL_%s\\t%s\\n\' "$n" "$p"; fi',
  "done",
  'for p in "${HOME:-}/Android/Sdk/platform-tools/adb" "${HOME:-}/Android/Sdk/emulator/emulator" "${ANDROID_HOME:-}/platform-tools/adb" "${ANDROID_HOME:-}/emulator/emulator" "${ANDROID_SDK_ROOT:-}/platform-tools/adb" "${ANDROID_SDK_ROOT:-}/emulator/emulator" "${HOME:-}/.local/bin/wd" "${HOME:-}/.local/bin/waydroid"; do',
  '  if [ -n "$p" ] && [ -x "$p" ]; then printf \'FOUND\\t%s\\n\' "$p"; fi',
  "done",
  'printf \'ENV_ANDROID_HOME\\t%s\\n\' "${ANDROID_HOME:-}"',
  'printf \'ENV_ANDROID_SDK_ROOT\\t%s\\n\' "${ANDROID_SDK_ROOT:-}"',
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
   * Resolves host paths once (HOME, adb, emulator, ffmpeg, wd, waydroid, find, sh, SDK).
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
        ffmpeg: "ffmpeg",
        wd: "wd",
        waydroid: "waydroid",
        find: "/usr/bin/find",
        sh: "/bin/sh",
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
      info.ffmpeg = tool("ffmpeg") || "/usr/bin/ffmpeg";
      info.wd = tool("wd") || pickFound("/wd") || (info.home ? info.home + "/.local/bin/wd" : "wd");
      info.waydroid = tool("waydroid") || pickFound("/waydroid") || "waydroid";
      info.find = tool("find") || "/usr/bin/find";
      info.sh = tool("sh") || "/bin/sh";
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
   * @param {string} ip
   * @returns {Promise<any>}
   */
  async function connectWaydroid(ip) {
    if (typeof ip !== "string" || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
      return { ok: false, error: "Invalid Waydroid IP address", stdout: "", stderr: "" };
    }
    const t = await resolve();
    return run(t.wd, ["--timeout", "3", t.adb, "connect", ip + ":5555"], { timeout: 8 });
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
   * @param {string} serial
   * @param {boolean} waydroid
   * @param {number} [timeoutSeconds]
   * @returns {Promise<any>}
   */
  async function screencapPng(serial, waydroid, timeoutSeconds) {
    if (!isValidSerial(serial)) return { ok: false, error: "Invalid serial", stdoutBytes: undefined };
    const t = await resolve();
    const seconds = typeof timeoutSeconds === "number" && timeoutSeconds > 0 ? timeoutSeconds : 10;
    if (waydroid) {
      return run(t.wd, ["--timeout", "2", t.adb, "-s", serial, "exec-out", "screencap", "-p"], {
        timeout: seconds,
        encoding: "bytes",
      });
    }
    return run(t.adb, ["-s", serial, "exec-out", "screencap", "-p"], {
      timeout: seconds,
      encoding: "bytes",
    });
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

  return {
    resolve,
    run,
    adbDevices,
    listAvds,
    emuAvdName,
    waydroidStatus,
    connectWaydroid,
    waydroidStart,
    screencapPng,
    startAvd,
    stopAvd,
    discoverApks,
  };
}

module.exports = {
  createTools,
  resultError,
  messageOf,
};
