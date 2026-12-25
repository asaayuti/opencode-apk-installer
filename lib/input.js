// Pure pointer mapping and `adb shell input` command planning helpers.

"use strict";

const SWIPE_THRESHOLD_NORMALIZED = 0.02;
const INPUT_TEXT_CHUNK = 180;
const MAX_INPUT_TEXT_LENGTH = 500;
const KEY_CODES = {
  back: "4",
  home: "3",
  recents: "187",
  enter: "66",
  delete: "67",
  tab: "61",
};

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Maps a normalized coordinate onto `[0, size - 1]` device pixels.
 * @param {number} n
 * @param {number} size
 * @returns {number}
 */
function clampPixel(n, size) {
  const last = Math.max(0, Math.round(size) - 1);
  return Math.round(clamp(n * size, 0, last));
}

/**
 * Converts a normalized surface pointer event into device pixel coordinates.
 * Returns null when the pointer is outside the fitted image or inputs are invalid.
 * @param {any} ev
 * @param {number} width
 * @param {number} height
 * @returns {{x: number, y: number, nx: number, ny: number} | null}
 */
function surfacePointToDevice(ev, width, height) {
  if (!ev || typeof ev !== "object") return null;
  if (ev.inside === false) return null;
  if (typeof ev.nx !== "number" || typeof ev.ny !== "number") return null;
  if (!Number.isFinite(ev.nx) || !Number.isFinite(ev.ny)) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const nx = clamp(ev.nx, 0, 1);
  const ny = clamp(ev.ny, 0, 1);
  return {
    x: clampPixel(nx, width),
    y: clampPixel(ny, height),
    nx,
    ny,
  };
}

/**
 * Whether two normalized points are far enough apart to count as a swipe.
 * @param {number} nx1
 * @param {number} ny1
 * @param {number} nx2
 * @param {number} ny2
 * @returns {boolean}
 */
function isSwipeDistance(nx1, ny1, nx2, ny2) {
  if (![nx1, ny1, nx2, ny2].every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  const dx = nx2 - nx1;
  const dy = ny2 - ny1;
  return Math.sqrt(dx * dx + dy * dy) > SWIPE_THRESHOLD_NORMALIZED;
}

/**
 * Turns a wheel/trackpad scroll event into a finger swipe across the middle of the screen.
 * @param {any} ev
 * @param {number} width
 * @param {number} height
 * @returns {{x1: number, y1: number, x2: number, y2: number, durationMs: number} | null}
 */
function scrollEventToSwipe(ev, width, height) {
  if (!ev || typeof ev !== "object" || ev.inside === false) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const dx = typeof ev.dx === "number" && Number.isFinite(ev.dx) ? ev.dx : 0;
  const dy = typeof ev.dy === "number" && Number.isFinite(ev.dy) ? ev.dy : 0;
  if (dx === 0 && dy === 0) return null;
  const maxX = Math.max(0, Math.round(width) - 1);
  const maxY = Math.max(0, Math.round(height) - 1);
  const cx = Math.round(maxX / 2);
  const cy = Math.round(maxY / 2);
  if (Math.abs(dy) >= Math.abs(dx)) {
    const dist = Math.max(10, Math.round(height * 0.2));
    const from = dy > 0 ? clamp(cy + dist, 0, maxY) : clamp(cy - dist, 0, maxY);
    const to = dy > 0 ? clamp(cy - dist, 0, maxY) : clamp(cy + dist, 0, maxY);
    if (from === to) return null;
    return { x1: cx, y1: from, x2: cx, y2: to, durationMs: 180 };
  }
  const dist = Math.max(10, Math.round(width * 0.22));
  const from = dx > 0 ? clamp(cx + dist, 0, maxX) : clamp(cx - dist, 0, maxX);
  const to = dx > 0 ? clamp(cx - dist, 0, maxX) : clamp(cx + dist, 0, maxX);
  if (from === to) return null;
  return { x1: from, y1: cy, x2: to, y2: cy, durationMs: 180 };
}

/**
 * Maps a panel key name to its Android keyevent code, or "".
 * @param {string} key
 * @returns {string}
 */
function keyCodeFor(key) {
  const name = String(key || "").trim().toLowerCase();
  if (!name) return "";
  return Object.prototype.hasOwnProperty.call(KEY_CODES, name) ? KEY_CODES[name] : "";
}

/**
 * Escapes one newline-free run of text for `adb shell input text <arg>`:
 * spaces become `%s`, shell-special ASCII is backslash-escaped, control
 * characters are dropped.
 * @param {string} segment
 * @returns {string}
 */
function escapeInputSegment(segment) {
  let out = "";
  for (const ch of String(segment || "")) {
    if (ch === " ") {
      out += "%s";
      continue;
    }
    if (/[A-Za-z0-9_.:@+,=/-]/.test(ch)) {
      out += ch;
      continue;
    }
    const code = ch.codePointAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    if (code < 128) {
      out += "\\" + ch;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Plans typing `text` through `adb shell input`: newlines/tabs become keyevents
 * and the rest goes out as escaped `input text` calls split into safe chunks.
 * A literal `%s` is split across calls because `input text` would turn it into a space.
 * @param {string} text
 * @returns {Array<{kind: "text", value: string} | {kind: "key", keycode: string}>}
 */
function planInputText(text) {
  /** @type {Array<{kind: "text", value: string} | {kind: "key", keycode: string}>} */
  const steps = [];
  let segment = "";
  const flush = () => {
    if (!segment) return;
    for (const part of segment.split(/(?<=%)(?=s)/)) {
      const chars = Array.from(part);
      for (let i = 0; i < chars.length; i += INPUT_TEXT_CHUNK) {
        const escaped = escapeInputSegment(chars.slice(i, i + INPUT_TEXT_CHUNK).join(""));
        if (escaped) steps.push({ kind: "text", value: escaped });
      }
    }
    segment = "";
  };
  const source = String(text === undefined || text === null ? "" : text).replace(/\r\n?/g, "\n");
  for (const ch of source) {
    if (ch === "\n") {
      flush();
      steps.push({ kind: "key", keycode: "KEYCODE_ENTER" });
    } else if (ch === "\t") {
      flush();
      steps.push({ kind: "key", keycode: "KEYCODE_TAB" });
    } else {
      const code = ch.codePointAt(0);
      if (code < 0x20 || code === 0x7f) continue;
      segment += ch;
    }
  }
  flush();
  return steps;
}

module.exports = {
  SWIPE_THRESHOLD_NORMALIZED,
  INPUT_TEXT_CHUNK,
  MAX_INPUT_TEXT_LENGTH,
  KEY_CODES,
  clampPixel,
  surfacePointToDevice,
  isSwipeDistance,
  scrollEventToSwipe,
  keyCodeFor,
  escapeInputSegment,
  planInputText,
};
