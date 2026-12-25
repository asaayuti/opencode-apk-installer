// Pure device discovery/parsing helpers for Device Installer (no host APIs).
// Works in the Rune GUI VM and in Node (tests): ES2021, typed arrays/strings only.

"use strict";

const SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,127}$/;
const AVD_NAME_RE = /^[A-Za-z0-9._-]{1,80}$/;
const ADB_STATES = [
  "device",
  "offline",
  "unauthorized",
  "recovery",
  "sideload",
  "bootloader",
  "host",
  "authorizing",
  "connecting",
  "no permissions",
];

/**
 * @param {string} value
 * @returns {boolean}
 */
function isValidSerial(value) {
  return typeof value === "string" && SERIAL_RE.test(value);
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isValidAvdName(value) {
  return typeof value === "string" && AVD_NAME_RE.test(value);
}

/**
 * Turns Android's underscore-separated `ro.product.model` into words for display.
 * @param {string} value
 * @returns {string}
 */
function cleanModel(value) {
  if (!value) return "";
  return String(value).replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Parses `adb devices -l` into stable, plain records.
 * @param {string} text
 * @returns {Array<{serial: string, state: string, model: string, product: string, device: string, transportId: string}>}
 */
function parseAdbDevices(text) {
  /** @type {Array<{serial: string, state: string, model: string, product: string, device: string, transportId: string}>} */
  const devices = [];
  const lines = String(text || "").split(/\r?\n/);
  for (const line of lines) {
    const raw = line.trim();
    if (!raw) continue;
    if (/^List of devices/i.test(raw)) continue;
    if (/^\*/.test(raw)) continue;
    if (/^(adb server|daemon)\b/i.test(raw)) continue;
    const firstSpace = raw.search(/\s/);
    if (firstSpace <= 0) continue;
    const serial = raw.slice(0, firstSpace);
    if (!isValidSerial(serial)) continue;
    const rest = raw.slice(firstSpace).trim();
    let state = "";
    for (const candidate of ADB_STATES) {
      if (rest === candidate || rest.startsWith(candidate + " ") || rest.startsWith(candidate + "\t")) {
        state = candidate;
        break;
      }
    }
    if (!state) continue;
    const attrText = rest.slice(state.length).trim();
    /** @type {Record<string, string>} */
    const fields = {};
    if (attrText) {
      for (const token of attrText.split(/\s+/)) {
        const colon = token.indexOf(":");
        if (colon > 0) fields[token.slice(0, colon)] = token.slice(colon + 1);
      }
    }
    devices.push({
      serial,
      state,
      model: fields.model || "",
      product: fields.product || "",
      device: fields.device || "",
      transportId: fields.transport_id || "",
    });
  }
  return devices;
}

/**
 * Parses `waydroid status` key/value lines (tabs or spaces after the colon).
 * @param {string} text
 * @returns {{ok: boolean, session: string, container: string, ip: string, vendor: string, sessionRunning: boolean, containerRunning: boolean, containerFrozen: boolean}}
 */
function parseWaydroidStatus(text) {
  /** @type {Record<string, string>} */
  const fields = {};
  const source = String(text || "");
  for (const line of source.split(/\r?\n/)) {
    const match = /^([^:]+):[ \t]*(.*)$/.exec(line.trim());
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    const value = match[2].trim();
    if (key && !(key in fields)) fields[key] = value;
  }
  const session = fields.session || "";
  const container = fields.container || "";
  const ipRaw = fields["ip address"] || fields.ip || "";
  const ipMatch = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(ipRaw);
  return {
    ok: Object.keys(fields).length > 0,
    session,
    container,
    ip: ipMatch ? ipMatch[1] : "",
    vendor: fields["vendor type"] || "",
    sessionRunning: /^running\b/i.test(session),
    containerRunning: /^running\b/i.test(container),
    containerFrozen: /^frozen\b/i.test(container),
  };
}

/**
 * Parses `emulator -list-avds` output.
 * @param {string} text
 * @returns {string[]}
 */
function parseEmulatorAvds(text) {
  /** @type {string[]} */
  const names = [];
  const seen = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const name = line.trim();
    if (!name) continue;
    if (/^(info|warn|error|warning)\b/i.test(name)) continue;
    if (!AVD_NAME_RE.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * @param {string} serial
 * @returns {string}
 */
function ipFromSerial(serial) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(String(serial || ""));
  return match ? match[1] : "";
}

/**
 * @param {{serial: string, state: string, model: string, product: string, device: string}} dev
 * @param {{ip?: string} | null} waydroidInfo
 * @returns {"waydroid" | "emulator" | "phone"}
 */
function classifyAdbDevice(dev, waydroidInfo) {
  const serial = String(dev.serial || "").toLowerCase();
  const blob = [dev.model, dev.product, dev.device].join(" ").toLowerCase();
  if (serial.startsWith("emulator-")) return "emulator";
  if (blob.indexOf("waydroid") >= 0) return "waydroid";
  const ip = waydroidInfo && waydroidInfo.ip ? String(waydroidInfo.ip) : "";
  if (ip && (serial === ip + ":5555" || serial.startsWith(ip + ":"))) return "waydroid";
  if (serial.startsWith("adb-") && blob.indexOf("sdk_gphone") >= 0) return "emulator";
  return "phone";
}

/**
 * @param {string} serial
 * @returns {"usb" | "wifi" | "local"}
 */
function transportOfSerial(serial) {
  const value = String(serial || "");
  if (value.indexOf(":") >= 0) return "wifi";
  if (value.indexOf("_adb-tls-connect") >= 0) return "wifi";
  if (value.startsWith("adb-")) return "wifi";
  if (value.startsWith("emulator-")) return "local";
  return "usb";
}

/**
 * @param {any} dev
 * @returns {any}
 */
function makePhone(dev) {
  const name = cleanModel(dev.model) || cleanModel(dev.product) || dev.serial;
  return {
    id: "serial:" + dev.serial,
    kind: "phone",
    name,
    serial: dev.serial,
    avd: "",
    state: dev.state,
    running: dev.state === "device",
    model: dev.model || "",
    product: dev.product || "",
    transport: transportOfSerial(dev.serial),
    ip: "",
  };
}

/**
 * @param {any} dev
 * @param {string} avdName
 * @returns {any}
 */
function makeEmulator(dev, avdName) {
  return {
    id: avdName ? "avd:" + avdName : "serial:" + dev.serial,
    kind: "emulator",
    name: avdName || "Android Emulator",
    serial: dev.serial,
    avd: avdName || "",
    state: dev.state,
    running: dev.state === "device",
    model: dev.model || "",
    product: dev.product || "",
    transport: "local",
    ip: "",
  };
}

/**
 * @param {string} avdName
 * @returns {any}
 */
function makeStoppedAvd(avdName) {
  return {
    id: "avd:" + avdName,
    kind: "emulator",
    name: avdName,
    serial: "",
    avd: avdName,
    state: "stopped",
    running: false,
    model: "",
    product: "",
    transport: "local",
    ip: "",
  };
}

/**
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
function deviceOrder(a, b) {
  const rank = (d) => (d.running ? 0 : d.state === "unauthorized" ? 1 : d.state === "offline" ? 2 : 3);
  const diff = rank(a) - rank(b);
  if (diff !== 0) return diff;
  return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
}

/**
 * Combines adb devices, AVD names, and Waydroid status into one snapshot.
 *
 * @param {{
 *   now?: number,
 *   adbDevices?: any[],
 *   adbError?: string,
 *   avdNames?: string[],
 *   avdError?: string,
 *   avdBySerial?: Record<string, string>,
 *   waydroid?: any | null,
 *   waydroidError?: string,
 * }} input
 */
function buildSnapshot(input) {
  const options = input || {};
  const now = typeof options.now === "number" ? options.now : Date.now();
  const adbDevices = Array.isArray(options.adbDevices) ? options.adbDevices : [];
  const avdNames = Array.isArray(options.avdNames) ? options.avdNames : [];
  const avdBySerial = options.avdBySerial || {};
  const waydroid = options.waydroid || null;
  const errors = {
    adb: typeof options.adbError === "string" ? options.adbError : "",
    emulator: typeof options.avdError === "string" ? options.avdError : "",
    waydroid: typeof options.waydroidError === "string" ? options.waydroidError : "",
  };

  /** @type {any[]} */
  const phones = [];
  /** @type {any[]} */
  const emulators = [];
  /** @type {any[]} */
  const waydroidGroup = [];

  let waydroidAdb = null;
  /** @type {Set<string>} */
  const runningAvdNames = new Set();

  for (const dev of adbDevices) {
    const kind = classifyAdbDevice(dev, waydroid);
    if (kind === "waydroid") {
      if (!waydroidAdb || (waydroidAdb.state !== "device" && dev.state === "device")) waydroidAdb = dev;
      continue;
    }
    if (kind === "emulator") {
      const avdName = dev.serial.startsWith("emulator-") ? String(avdBySerial[dev.serial] || "") : "";
      if (avdName) runningAvdNames.add(avdName);
      emulators.push(makeEmulator(dev, avdName));
      continue;
    }
    phones.push(makePhone(dev));
  }

  for (const name of avdNames) {
    if (runningAvdNames.has(name)) continue;
    if (emulators.some((item) => item.avd === name)) continue;
    emulators.push(makeStoppedAvd(name));
  }

  if (waydroid || waydroidAdb) {
    const sessionRunning = !!(waydroid && waydroid.sessionRunning);
    const containerRunning = !!(waydroid && waydroid.containerRunning);
    const containerFrozen = !!(waydroid && waydroid.containerFrozen);
    let serial = "";
    let running = false;
    let state = "stopped";
    if (waydroidAdb) {
      serial = waydroidAdb.serial;
      if (containerFrozen) {
        state = "frozen";
      } else if (waydroidAdb.state === "device") {
        // With a status reading, trust the session; without one, rely on ADB.
        running = waydroid ? sessionRunning : true;
        state = running ? "device" : "stopped";
      } else {
        state = waydroidAdb.state;
      }
    } else if (waydroid && sessionRunning) {
      state = containerFrozen ? "frozen" : "no-adb";
    }
    waydroidGroup.push({
      id: "waydroid",
      kind: "waydroid",
      name: "Waydroid",
      serial,
      avd: "",
      state,
      running,
      model: waydroidAdb ? waydroidAdb.model : "",
      product: waydroidAdb ? waydroidAdb.product : "",
      transport: "waydroid",
      ip: (waydroid && waydroid.ip) || (serial ? ipFromSerial(serial) : ""),
      sessionRunning,
      containerRunning,
      containerFrozen,
    });
  }

  phones.sort(deviceOrder);
  emulators.sort(deviceOrder);
  const all = phones.concat(emulators, waydroidGroup);
  const waydroidDevice = waydroidGroup[0] || null;
  let defaultId = "";
  if (waydroidDevice && waydroidDevice.running) {
    defaultId = "waydroid";
  } else {
    const firstRunning = all.find((d) => d.running);
    defaultId = firstRunning ? firstRunning.id : all[0] ? all[0].id : "";
  }

  return {
    fetchedAt: now,
    groups: { phones, emulators, waydroid: waydroidGroup },
    all,
    defaultId,
    errors,
    waydroid: {
      available: !!(waydroid || waydroidAdb),
      sessionRunning: !!(waydroid && waydroid.sessionRunning),
      containerRunning: !!(waydroid && waydroid.containerRunning),
      containerFrozen: !!(waydroid && waydroid.containerFrozen),
      ip: (waydroid && waydroid.ip) || (waydroidAdb ? ipFromSerial(waydroidAdb.serial) : ""),
      running: !!(waydroidDevice && waydroidDevice.running),
      serial: waydroidDevice ? waydroidDevice.serial : "",
    },
  };
}

/**
 * @param {any} snapshot
 * @param {string} id
 * @returns {any | null}
 */
function findDevice(snapshot, id) {
  if (!snapshot || !Array.isArray(snapshot.all)) return null;
  for (const dev of snapshot.all) {
    if (dev && dev.id === id) return dev;
  }
  return null;
}

/**
 * Resolves the saved selection, falling back to the snapshot's default target.
 * @param {any} snapshot
 * @param {string} preferredId
 * @returns {any | null}
 */
function resolveSelection(snapshot, preferredId) {
  if (!snapshot || !Array.isArray(snapshot.all) || snapshot.all.length === 0) return null;
  const wanted = typeof preferredId === "string" && preferredId ? preferredId : snapshot.defaultId;
  return findDevice(snapshot, wanted) || findDevice(snapshot, snapshot.defaultId) || snapshot.all[0] || null;
}

/**
 * Human label for the kind of target (not localized; the view localizes).
 * @param {string} kind
 * @returns {"waydroid" | "emulator" | "phone"}
 */
function kindOf(kind) {
  if (kind === "waydroid") return "waydroid";
  if (kind === "emulator") return "emulator";
  return "phone";
}

module.exports = {
  isValidSerial,
  isValidAvdName,
  cleanModel,
  parseAdbDevices,
  parseWaydroidStatus,
  parseEmulatorAvds,
  ipFromSerial,
  classifyAdbDevice,
  transportOfSerial,
  buildSnapshot,
  findDevice,
  resolveSelection,
  kindOf,
};
