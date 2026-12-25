// Screen capture for Device Installer: lightweight PNG screencap polling for
// phones/emulators and Waydroid (every Waydroid call goes through `wd` with a
// short lock timeout, low frame rate, and pauses when the panel is hidden).

"use strict";

const { resultError } = require("./tools");

const CAPTURE_TIMEOUT_SECONDS = 6;
const ADB_POLL_INTERVAL_SECONDS = 0.6;
const WAYDROID_POLL_INTERVAL_SECONDS = 1;
const WAYDROID_BUSY_RETRY_SECONDS = 1.5;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_SCREEN_DIMENSION = 20000;

/**
 * @param {number} seconds
 * @returns {Promise<unknown>}
 */
function sleep(seconds) {
  if (typeof task !== "undefined" && task && typeof task.wait === "function") {
    try {
      return task.wait(seconds);
    } catch {
      return Promise.resolve();
    }
  }
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000));
}

/**
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
function isPng(bytes) {
  if (!bytes || bytes.length < 8) return false;
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

/**
 * `adb exec-out` merges warnings into stdout on some devices (e.g. Mesa
 * `amdgpu.ids`). Returns the PNG slice from its signature, or null.
 * @param {Uint8Array | null | undefined} bytes
 * @returns {Uint8Array | null}
 */
function findPngBytes(bytes) {
  if (!bytes || bytes.length < 8) return null;
  if (isPng(bytes)) return bytes;
  const limit = bytes.length - 8;
  for (let i = 1; i <= limit; i += 1) {
    if (
      bytes[i] === 0x89 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x47 &&
      bytes[i + 4] === 0x0d &&
      bytes[i + 5] === 0x0a &&
      bytes[i + 6] === 0x1a &&
      bytes[i + 7] === 0x0a
    ) {
      return bytes.slice(i);
    }
  }
  return null;
}

/**
 * Reads PNG width/height from the IHDR chunk.
 * @param {Uint8Array | null | undefined} bytes
 * @returns {{width: number, height: number} | null}
 */
function parsePngSize(bytes) {
  if (!bytes || bytes.length < 24 || !isPng(bytes)) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const width =
    ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
  const height =
    ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
  if (width <= 0 || height <= 0 || width > MAX_SCREEN_DIMENSION || height > MAX_SCREEN_DIMENSION) return null;
  return { width, height };
}

/**
 * Polling capture controller. One request is in flight at a time, frames are
 * awaited before the next poll, and `refresh()` wakes the wait so user input
 * shows up on the next frame without hammering the device.
 * @param {{
 *   tools: any,
 *   onFrame: (frame: {bytes: Uint8Array, width: number, height: number, waydroid: boolean}) => any,
 *   onStatus?: (status: {state: string, detail?: string}) => void,
 *   adbIntervalSeconds?: number,
 *   waydroidIntervalSeconds?: number,
 *   timeoutSeconds?: number,
 * }} options
 */
function createCapture(options) {
  /** @type {any} */
  const opts = options || {};
  const tools = opts.tools;
  const onFrame = typeof opts.onFrame === "function" ? opts.onFrame : () => {};
  const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : () => {};
  const adbInterval =
    typeof opts.adbIntervalSeconds === "number" && opts.adbIntervalSeconds > 0
      ? opts.adbIntervalSeconds
      : ADB_POLL_INTERVAL_SECONDS;
  const waydroidInterval =
    typeof opts.waydroidIntervalSeconds === "number" && opts.waydroidIntervalSeconds > 0
      ? opts.waydroidIntervalSeconds
      : WAYDROID_POLL_INTERVAL_SECONDS;
  const timeoutSeconds =
    typeof opts.timeoutSeconds === "number" && opts.timeoutSeconds > 0 ? opts.timeoutSeconds : CAPTURE_TIMEOUT_SECONDS;

  let generation = 0;
  /** @type {{ info: any, target: any } | null} */
  let current = null;

  function alive(info) {
    return !!(info && !info.cancelled && current && current.info === info);
  }

  function emitStatus(info, status) {
    if (!alive(info)) return;
    try {
      onStatus(status);
    } catch {
      // Status updates must never break capture.
    }
  }

  /**
   * Waits up to `seconds`, waking early when `refresh()` asks for a new frame.
   * @param {any} info
   * @param {number} seconds
   * @param {boolean} allowWake
   */
  async function waitSlice(info, seconds, allowWake) {
    const deadline = Date.now() + Math.max(0, seconds) * 1000;
    while (alive(info)) {
      if (allowWake && info.wake) {
        info.wake = false;
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      await sleep(Math.min(0.1, remaining / 1000));
    }
  }

  async function run(info) {
    const target = info.target;
    let failures = 0;
    emitStatus(info, { state: "connecting" });
    while (alive(info)) {
      let res;
      try {
        res = await tools.screencapPng(target.serial, target.waydroid, timeoutSeconds);
      } catch (err) {
        res = { ok: false, error: String(err && err.message ? err.message : err) };
      }
      if (!alive(info)) return;
      if (target.waydroid && res && res.code === 75) {
        failures = 0;
        info.busyStreak = (info.busyStreak || 0) + 1;
        emitStatus(info, { state: "busy", detail: "" });
        const busyWait = Math.min(8, WAYDROID_BUSY_RETRY_SECONDS * Math.pow(1.5, info.busyStreak - 1));
        await waitSlice(info, busyWait, false);
        continue;
      }
      info.busyStreak = 0;
      const raw = res && res.ok && res.stdoutBytes ? res.stdoutBytes : null;
      const png = raw && raw.length <= MAX_FRAME_BYTES ? findPngBytes(raw) : null;
      if (png) {
        failures = 0;
        const size = parsePngSize(png) || { width: 0, height: 0 };
        try {
          await onFrame({ bytes: png, width: size.width, height: size.height, waydroid: target.waydroid });
        } catch {
          // A render callback error must not kill capture.
        }
        if (!alive(info)) return;
        await waitSlice(info, target.waydroid ? waydroidInterval : adbInterval, true);
        continue;
      }
      failures += 1;
      const detail = resultError(res || { ok: false, error: "No screenshot" });
      emitStatus(info, {
        state: failures >= 2 ? "error" : "connecting",
        detail: detail.slice(0, 220),
      });
      // Back off exponentially so a wedged device does not keep taking the
      // Waydroid global lock for every failed capture.
      const backoff = Math.min(8, 0.5 * Math.pow(1.8, Math.max(0, failures - 1)));
      await waitSlice(info, backoff, false);
    }
  }

  return {
    /**
     * @param {{serial: string, kind: string, name?: string}} target
     */
    start(target) {
      if (!target || typeof target.serial !== "string" || !target.serial) return;
      const kind = typeof target.kind === "string" && target.kind ? target.kind : "phone";
      if (current && current.target.serial === target.serial && current.target.kind === kind) return;
      this.stop();
      generation += 1;
      const info = {
        gen: generation,
        target: {
          serial: target.serial,
          kind,
          waydroid: kind === "waydroid",
          name: target.name || target.serial,
        },
        cancelled: false,
        wake: false,
      };
      current = { info, target: info.target };
      const runTask = () => {
        run(info).catch((err) => {
          emitStatus(info, {
            state: "error",
            detail: String(err && err.message ? err.message : err).slice(0, 220),
          });
        });
      };
      if (typeof task !== "undefined" && task && typeof task.spawn === "function") {
        try {
          task.spawn(runTask);
          return;
        } catch {
          // fall through
        }
      }
      Promise.resolve().then(runTask).catch(() => {});
    },

    stop() {
      const cur = current;
      if (!cur) return;
      cur.info.cancelled = true;
      current = null;
      generation += 1;
    },

    /** Asks the loop for the next frame right away after user input. */
    refresh() {
      if (current) current.info.wake = true;
    },

    /** @returns {{serial: string, kind: string} | null} */
    currentTarget() {
      return current ? { serial: current.target.serial, kind: current.target.kind } : null;
    },
  };
}

module.exports = {
  createCapture,
  isPng,
  findPngBytes,
  parsePngSize,
  CAPTURE_TIMEOUT_SECONDS,
  ADB_POLL_INTERVAL_SECONDS,
  WAYDROID_POLL_INTERVAL_SECONDS,
};
