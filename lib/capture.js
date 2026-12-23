// Live screen capture for Device Installer: H.264 screenrecord + ffmpeg stream
// for phones/emulators, PNG screencap polling as fallback and for Waydroid
// (every Waydroid call goes through the `wd` lock wrapper).

"use strict";

const { resultError } = require("./tools");

const FFMPEG_ARGS = [
  "-hide_banner",
  "-loglevel",
  "error",
  "-flags",
  "low_delay",
  "-threads",
  "1",
  "-probesize",
  "4096",
  "-analyzeduration",
  "0",
  "-f",
  "h264",
  "-i",
  "pipe:0",
  "-an",
  "-vf",
  "scale=360:-2:flags=fast_bilinear",
  "-c:v",
  "mjpeg",
  "-threads",
  "1",
  "-q:v",
  "5",
  "-flush_packets",
  "1",
  "-f",
  "mpjpeg",
  "pipe:1",
];

const SCREENRECORD_ARGS = [
  "exec-out",
  "screenrecord",
  "--output-format=h264",
  "--bit-rate",
  "4000000",
  "--time-limit",
  "170",
  "-",
];

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const FIRST_FRAME_TIMEOUT_MS = 8000;
const MIN_FRAME_INTERVAL_MS = 80;
const POLL_INTERVAL_SECONDS = 0.12;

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
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {Uint8Array}
 */
function concatBytes(a, b) {
  if (!a || a.length === 0) return b ? b.slice() : new Uint8Array(0);
  if (!b || b.length === 0) return a.slice();
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * @param {Uint8Array} bytes
 * @param {number} max
 * @returns {string}
 */
function bytesToAscii(bytes, max) {
  if (!bytes || bytes.length === 0) return "";
  const limit = Math.min(bytes.length, typeof max === "number" && max > 0 ? max : 512);
  let out = "";
  for (let i = 0; i < limit; i += 1) {
    const c = bytes[i];
    if (c === 10 || c === 13 || c === 9 || (c >= 32 && c <= 126)) out += String.fromCharCode(c);
    else if (c === 0) out += "";
    else out += " ";
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * Finds the first Annex-B start code (00 00 01 or 00 00 00 01).
 * @param {Uint8Array} bytes
 * @returns {number} offset of the first zero in the start code, or -1
 */
function findAnnexBStart(bytes) {
  const length = bytes.length;
  for (let i = 0; i + 2 < length; i += 1) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) return i;
    if (i + 3 < length && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) return i;
  }
  return -1;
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
 * `adb exec-out` merges the device's stderr into stdout, and some devices print
 * warnings (e.g. Mesa `amdgpu.ids`) before the PNG. Returns the PNG slice from
 * its signature, or null when none is present.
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
 * Finds JPEG SOI/EOI markers in an ffmpeg mpjpeg stream and returns full JPEGs.
 * @param {number} maxBytes
 */
function createJpegExtractor(maxBytes) {
  let buffer = new Uint8Array(0);
  const cap = typeof maxBytes === "number" && maxBytes > 0 ? maxBytes : MAX_FRAME_BYTES;

  /**
   * @param {Uint8Array} bytes
   * @param {number} marker
   * @param {number} from
   * @returns {number}
   */
  function findMarker(bytes, marker, from) {
    let i = bytes.indexOf(0xff, from);
    while (i >= 0 && i < bytes.length - 1) {
      if (bytes[i + 1] === marker) return i;
      i = bytes.indexOf(0xff, i + 1);
    }
    return -1;
  }

  return {
    /**
     * @param {Uint8Array} chunk
     * @returns {Uint8Array[]}
     */
    push(chunk) {
      /** @type {Uint8Array[]} */
      const frames = [];
      if (!chunk || chunk.length === 0) return frames;
      buffer = concatBytes(buffer, chunk);
      if (buffer.length > cap) buffer = buffer.slice(buffer.length - Math.floor(cap / 2));
      for (;;) {
        const soi = findMarker(buffer, 0xd8, 0);
        if (soi < 0) {
          // Keep a trailing 0xFF in case SOI is split across chunks.
          if (buffer.length > 1) buffer = buffer.slice(buffer.length - 1);
          break;
        }
        if (soi > 0) buffer = buffer.slice(soi);
        const eoi = findMarker(buffer, 0xd9, 2);
        if (eoi < 0) {
          if (buffer.length > cap) buffer = new Uint8Array(0);
          break;
        }
        frames.push(buffer.slice(0, eoi + 2));
        buffer = buffer.slice(eoi + 2);
        if (frames.length >= 12) break;
      }
      return frames;
    },
    reset() {
      buffer = new Uint8Array(0);
    },
  };
}

/**
 * @param {{ Process?: any, tools: any, onFrame: (frame: {bytes: Uint8Array, mime: string, mode: string}) => void, onStatus: (status: any) => void }} options
 */
function createCapture(options) {
  const Process = options.Process;
  const tools = options.tools;
  const onFrame = options.onFrame;
  const onStatus = options.onStatus;
  let generation = 0;
  /** @type {{ info: any, target: any } | null} */
  let current = null;

  /** @param {any} info */
  function alive(info) {
    return !!(info && !info.cancelled && current && current.info === info);
  }

  /**
   * @param {any} info
   * @param {any} status
   */
  function emitStatus(info, status) {
    if (!alive(info)) return;
    try {
      onStatus(status);
    } catch {
      // Status updates must never break capture.
    }
  }

  /**
   * @param {any} info
   * @param {Uint8Array} jpeg
   */
  function emitStreamFrame(info, jpeg) {
    if (!alive(info)) return;
    emitStatus(info, { state: "live", mode: "stream" });
    try {
      onFrame({ bytes: jpeg, mime: "image/jpeg", mode: "stream" });
    } catch {
      // A render callback error must not kill capture.
    }
  }

  /**
   * @param {any} info
   * @param {Uint8Array} png
   */
  function emitPollFrame(info, png) {
    if (!alive(info)) return;
    try {
      onFrame({ bytes: png, mime: "image/png", mode: "poll" });
    } catch {
      // A render callback error must not kill capture.
    }
  }

  /**
   * @param {any} info
   * @returns {Promise<{hadFrames: boolean}>}
   */
  async function streamOnce(info) {
    if (!Process || typeof Process.Spawn !== "function") return { hadFrames: false };
    let resolved;
    try {
      resolved = await tools.resolve();
    } catch {
      return { hadFrames: false };
    }
    if (!alive(info)) return { hadFrames: false };
    const target = info.target;

    let adb = null;
    let ffmpeg = null;
    try {
      adb = Process.Spawn({
        program: resolved.adb,
        args: ["-s", target.serial].concat(SCREENRECORD_ARGS),
        encoding: "bytes",
      });
    } catch {
      adb = null;
    }
    if (!adb) return { hadFrames: false };
    try {
      ffmpeg = Process.Spawn({
        program: resolved.ffmpeg,
        args: FFMPEG_ARGS,
        encoding: "bytes",
        keepStdin: true,
      });
    } catch {
      ffmpeg = null;
    }
    if (!ffmpeg) {
      try {
        adb.Kill();
      } catch {
        // ignore
      }
      return { hadFrames: false };
    }

    let closed = false;
    let frameCount = 0;
    let videoStarted = false;
    let pendingHead = new Uint8Array(0);
    let adbText = "";
    let ffText = "";
    let adbExit = null;
    let ffExit = null;
    let adbExitAt = 0;
    let lastEmitAt = 0;
    /** @type {Uint8Array | null} */
    let pendingFrame = null;
    /** @type {any} */
    let flushHandle = null;
    /** @type {any[]} */
    const connections = [];
    const extractor = createJpegExtractor(MAX_FRAME_BYTES);

    /** @param {any} signal @param {(...args: any[]) => void} callback */
    function connect(signal, callback) {
      if (!signal || typeof signal.Connect !== "function") return;
      try {
        const conn = signal.Connect(callback);
        if (conn) connections.push(conn);
      } catch {
        // A missing signal just means that output is unavailable.
      }
    }

    function cleanup() {
      if (closed) return;
      closed = true;
      if (flushHandle && typeof task !== "undefined" && task && typeof task.cancel === "function") {
        try {
          task.cancel(flushHandle);
        } catch {
          // ignore
        }
      }
      flushHandle = null;
      pendingFrame = null;
      for (const conn of connections.splice(0)) {
        try {
          if (conn && typeof conn.Disconnect === "function") conn.Disconnect();
        } catch {
          // ignore
        }
      }
      try {
        ffmpeg.Kill();
      } catch {
        // ignore
      }
      try {
        adb.Kill();
      } catch {
        // ignore
      }
      const idx = info.killers.indexOf(cleanup);
      if (idx >= 0) info.killers.splice(idx, 1);
    }
    info.killers.push(cleanup);

    /**
     * @param {Uint8Array} jpeg
     */
    function emitNow(jpeg) {
      lastEmitAt = Date.now();
      frameCount += 1;
      emitStreamFrame(info, jpeg);
    }

    /**
     * Caps decoded frame handling at ~12 fps; keeps the newest frame for a trailing flush.
     * @param {Uint8Array} jpeg
     */
    function offer(jpeg) {
      if (closed || !alive(info)) return;
      const now = Date.now();
      if (now - lastEmitAt >= MIN_FRAME_INTERVAL_MS) {
        pendingFrame = null;
        emitNow(jpeg);
        return;
      }
      pendingFrame = jpeg;
      if (flushHandle) return;
      if (typeof task !== "undefined" && task && typeof task.delay === "function") {
        const delaySeconds = Math.max(0.01, (MIN_FRAME_INTERVAL_MS - (now - lastEmitAt)) / 1000);
        try {
          flushHandle = task.delay(delaySeconds, () => {
            flushHandle = null;
            if (closed || !alive(info)) return;
            const next = pendingFrame;
            pendingFrame = null;
            if (next) emitNow(next);
          });
        } catch {
          flushHandle = null;
          emitNow(jpeg);
        }
      } else {
        emitNow(jpeg);
      }
    }

    connect(adb.OutputBytes, (stream, chunk) => {
      if (closed || !chunk || chunk.length === 0) return;
      if (stream && stream !== "stdout") {
        if (adbText.length < 800) adbText += " " + bytesToAscii(chunk, 300);
        return;
      }
      if (videoStarted) {
        try {
          ffmpeg.WriteBytes(chunk);
        } catch {
          // ffmpeg went away; its exit ends the attempt.
        }
        return;
      }
      const head = concatBytes(pendingHead, chunk);
      const offset = findAnnexBStart(head);
      if (offset < 0) {
        if (head.length > 8192) {
          adbText = bytesToAscii(head.slice(0, 500), 500);
          pendingHead = head.slice(head.length - 3);
        } else {
          pendingHead = head;
        }
        return;
      }
      videoStarted = true;
      if (offset > 0) adbText = bytesToAscii(head.slice(0, Math.min(offset, 400)), 400);
      pendingHead = new Uint8Array(0);
      const video = offset > 0 ? head.slice(offset) : head;
      try {
        ffmpeg.WriteBytes(video);
      } catch {
        // ignore
      }
    });

    connect(ffmpeg.OutputBytes, (stream, chunk) => {
      if (closed || !alive(info) || !chunk || chunk.length === 0) return;
      if (stream && stream !== "stdout") {
        if (ffText.length < 800) ffText += " " + bytesToAscii(chunk, 300);
        return;
      }
      const frames = extractor.push(chunk);
      for (const frame of frames) {
        if (closed || !alive(info)) return;
        if (frame.length >= 2) offer(frame);
      }
    });

    connect(adb.Exited, (exit) => {
      if (closed) return;
      adbExit = exit || { code: -1 };
      adbExitAt = Date.now();
      if (!videoStarted && pendingHead.length > 0 && !adbText) {
        adbText = bytesToAscii(pendingHead.slice(0, 400), 400);
      }
      try {
        ffmpeg.WriteBytes(new Uint8Array(0), true);
      } catch {
        // ignore
      }
    });

    connect(ffmpeg.Exited, (exit) => {
      if (closed) return;
      ffExit = exit || { code: -1 };
    });

    // Wait for the first frame or an early failure.
    const startedAt = Date.now();
    while (alive(info) && !closed && frameCount === 0) {
      if (adbExit || ffExit) break;
      if (Date.now() - startedAt > FIRST_FRAME_TIMEOUT_MS) break;
      await sleep(0.1);
    }
    if (!alive(info) || closed || frameCount === 0) {
      if (adbExit && !videoStarted && adbText) {
        info.lastStreamError = (adbText || ffText).trim().slice(0, 200);
      } else if (ffExit && ffText) {
        info.lastStreamError = ffText.trim().slice(0, 200);
      }
      cleanup();
      return { hadFrames: false };
    }

    // Keep streaming until the recording ends (170 s), fails, or the target changes.
    while (alive(info) && !closed && !ffExit) {
      if (adbExit && Date.now() - adbExitAt > 1200) break;
      if (Date.now() - startedAt > 190000) break;
      await sleep(0.15);
    }
    cleanup();
    return { hadFrames: true };
  }

  /**
   * @param {any} info
   * @returns {Promise<void>}
   */
  async function pollLoop(info) {
    const target = info.target;
    let failures = 0;
    let liveReported = false;
    while (alive(info)) {
      let res;
      try {
        res = await tools.screencapPng(target.serial, target.kind === "waydroid", 10);
      } catch (err) {
        res = { ok: false, error: String(err && err.message ? err.message : err) };
      }
      if (!alive(info)) return;
      if (target.kind === "waydroid" && res && res.code === 75) {
        emitStatus(info, { state: "busy", mode: "poll" });
        await sleep(0.5);
        continue;
      }
      const bytes = res && res.stdoutBytes ? res.stdoutBytes : null;
      const png = res && res.ok && bytes ? findPngBytes(bytes) : null;
      if (png) {
        failures = 0;
        if (!liveReported) {
          liveReported = true;
          emitStatus(info, { state: "live", mode: "poll" });
        }
        emitPollFrame(info, png);
        await sleep(POLL_INTERVAL_SECONDS);
        continue;
      }
      failures += 1;
      const detail = resultError(res || { ok: false, error: "No screenshot" });
      emitStatus(info, {
        state: failures >= 2 ? "error" : "connecting",
        mode: "poll",
        detail: detail.slice(0, 200),
      });
      await sleep(Math.min(1.5, 0.35 * failures));
    }
  }

  /**
   * @param {any} info
   */
  async function runLoop(info) {
    const target = info.target;
    if (target.kind === "waydroid") {
      emitStatus(info, { state: "connecting", mode: "poll" });
      await pollLoop(info);
      return;
    }
    emitStatus(info, { state: "connecting", mode: "stream" });
    while (alive(info)) {
      let result;
      try {
        result = await streamOnce(info);
      } catch {
        result = { hadFrames: false };
      }
      if (!alive(info)) return;
      if (result.hadFrames) {
        await sleep(0.45);
        continue;
      }
      break;
    }
    if (alive(info)) {
      emitStatus(info, { state: "connecting", mode: "poll" });
      await pollLoop(info);
    }
  }

  return {
    /**
     * @param {{serial: string, kind: string, name?: string}} target
     */
    start(target) {
      if (!target || !target.serial) return;
      if (current && current.target.serial === target.serial && current.target.kind === target.kind) return;
      this.stop();
      generation += 1;
      const info = {
        gen: generation,
        target: { serial: target.serial, kind: target.kind, name: target.name || target.serial },
        cancelled: false,
        /** @type {Array<() => void>} */
        killers: [],
        lastStreamError: "",
      };
      current = { info, target: info.target };
      const run = () => {
        runLoop(info).catch((err) => {
          emitStatus(info, {
            state: "error",
            mode: info.target.kind === "waydroid" ? "poll" : "stream",
            detail: String(err && err.message ? err.message : err).slice(0, 200),
          });
        });
      };
      if (typeof task !== "undefined" && task && typeof task.spawn === "function") task.spawn(run);
      else void run();
    },

    stop() {
      const cur = current;
      if (!cur) return;
      cur.info.cancelled = true;
      current = null;
      const killers = cur.info.killers.slice();
      cur.info.killers.length = 0;
      for (const killer of killers) {
        try {
          killer();
        } catch {
          // ignore
        }
      }
      try {
        onStatus({ state: "stopped" });
      } catch {
        // ignore
      }
    },

    /** @returns {{serial: string, kind: string} | null} */
    currentTarget() {
      return current ? { serial: current.target.serial, kind: current.target.kind } : null;
    },
  };
}

module.exports = {
  createCapture,
  createJpegExtractor,
  findAnnexBStart,
  isPng,
  findPngBytes,
  FFMPEG_ARGS,
  SCREENRECORD_ARGS,
};
