// Window state and actions for Device Installer: device refresh, selection,
// APK discovery, emulator/Waydroid lifecycle, and direct APK install.

"use strict";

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
  parseAdbMdnsConnect,
} = require("./devices");
const { buildInstallPrompt } = require("./prompt");
const { resultError, INSTALL_TIMEOUT_SECONDS } = require("./tools");
const { createCapture } = require("./capture");
const {
  surfacePointToDevice,
  isSwipeDistance,
  scrollEventToSwipe,
} = require("./input");

const PREVIEW_VISIBLE_MS = 4500;
const SCROLL_THROTTLE_MS = 260;
const MOBILE_PROJECT_TTL_MS = 15000;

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
 * @param {() => any} fn
 */
function schedule(fn) {
  if (typeof task !== "undefined" && task && typeof task.spawn === "function") {
    try {
      task.spawn(fn);
      return;
    } catch {
      // fall through
    }
  }
  Promise.resolve().then(fn).catch(() => {});
}

/**
 * @param {any} env
 */
function createState(env) {
  const { I18n, Store, Toast, App, System, Dialog, Popover, Images, changed, tools } = env;
  const t = (key, vars) => I18n.T(key, vars);
  const selectionStore = Store.Value("selection", { deviceId: "", apkPath: "" });
  const initialSelection = selectionStore.Get() || {};
  const preferencesStore = Store.Value("preferences", { titlebarItem: true, composerPill: true });

  const state = {
    disposed: false,
    snapshot: null,
    snapshotSig: "",
    resolvedSnapshotId: "",
    devicesStatus: "idle",
    devicesError: "",
    lastRefreshAt: 0,
    refreshing: null,
    selectedId: typeof initialSelection.deviceId === "string" ? initialSelection.deviceId : "",
    selectedApkPath: typeof initialSelection.apkPath === "string" ? initialSelection.apkPath : "",
    directory: "",
    apks: { status: "idle", items: [], error: "", directory: "", requestedAt: 0 },
    apkBusy: false,
    apkLoadingDir: "",
    apkPromise: null,
    apkToken: 0,
    screen: {
      status: "stopped",
      detail: "",
      image: null,
      width: 0,
      height: 0,
      frames: 0,
      decodeFailures: 0,
      encodedUpdate: true,
      targetSerial: "",
      targetKind: "",
      inputBusy: false,
      inputError: "",
    },
    action: { busy: false, message: "", error: "" },
    wifi: {
      pairing: false,
      connecting: false,
      connectId: "",
      disconnecting: false,
      disconnectId: "",
      pairMessage: "",
      pairError: "",
      connectMessage: "",
      connectError: "",
      remembered: [],
      panelOpen: true,
      pillOpen: false,
    },
    startingAvd: "",
    startingWaydroid: false,
    lastPanelAt: 0,
    lastMenuAt: 0,
    backgroundStarted: false,
  };

  /**
   * @param {string} initial
   */
  function createFieldEditor(initial) {
    try {
      const ctx = env.ctx;
      if (ctx && typeof ctx.CreateEditor === "function") return ctx.CreateEditor(initial);
    } catch {
      // fall through to the in-memory editor
    }
    let text = String(initial || "");
    let version = 0;
    const listeners = new Set();
    const notify = () => {
      version += 1;
      for (const cb of Array.from(listeners)) {
        try {
          cb(text);
        } catch {
          // ignore
        }
      }
    };
    return {
      Text: () => text,
      SetText(value) {
        text = String(value);
        notify();
      },
      Version: () => version,
      Focus() {},
      Blur() {},
      SelectAll() {},
      Focused: () => false,
      Insert(value) {
        text += String(value);
        notify();
      },
      Undo() {},
      Redo() {},
      Changed: {
        Connect(cb) {
          listeners.add(cb);
          return {
            Disconnect() {
              listeners.delete(cb);
            },
          };
        },
      },
    };
  }

  const wirelessEditors = {
    pairAddress: createFieldEditor(""),
    pairCode: createFieldEditor(""),
    connectAddress: createFieldEditor(""),
  };

  /** @type {any[]} */
  let capture = null;
  let frameToken = 0;
  /** @type {any | null} */
  let screenPointer = null;
  let lastScrollAt = 0;

  function redraw() {
    if (!state.disposed) changed.Fire();
  }

  function readPreferences() {
    const current = preferencesStore.Get() || {};
    return {
      titlebarItem: current.titlebarItem !== false,
      composerPill: current.composerPill !== false,
    };
  }

  function writePreferences(patch) {
    const current = readPreferences();
    preferencesStore.Set({
      titlebarItem: patch.titlebarItem !== undefined ? !!patch.titlebarItem : current.titlebarItem,
      composerPill: patch.composerPill !== undefined ? !!patch.composerPill : current.composerPill,
    });
    redraw();
  }

  function titlebarItemVisible() {
    return readPreferences().titlebarItem;
  }

  function composerPillVisible() {
    return readPreferences().composerPill;
  }

  function setTitlebarItemVisible(value) {
    writePreferences({ titlebarItem: !!value });
  }

  function setComposerPillVisible(value) {
    writePreferences({ composerPill: !!value });
  }

  function preferencesVersion() {
    try {
      return typeof preferencesStore.Version === "function" ? Number(preferencesStore.Version()) || 0 : 0;
    } catch {
      return 0;
    }
  }

  /** @type {any[]} */
  const wirelessEditorSubscriptions = [];
  try {
    if (preferencesStore.Changed && typeof preferencesStore.Changed.Connect === "function") {
      wirelessEditorSubscriptions.push(
        preferencesStore.Changed.Connect(() => {
          redraw();
        })
      );
    }
  } catch {
    // ignore host signal errors
  }
  for (const key of ["pairAddress", "pairCode", "connectAddress"]) {
    const editor = wirelessEditors[key];
    try {
      if (editor && editor.Changed && typeof editor.Changed.Connect === "function") {
        wirelessEditorSubscriptions.push(
          editor.Changed.Connect(() => {
            redraw();
          })
        );
      }
    } catch {
      // ignore host signal errors
    }
  }

  /** @returns {number} */
  function wirelessVersion() {
    let total = 0;
    for (const key of ["pairAddress", "pairCode", "connectAddress"]) {
      const editor = wirelessEditors[key];
      try {
        if (editor && typeof editor.Version === "function") total += Number(editor.Version()) || 0;
      } catch {
        // ignore
      }
    }
    return total;
  }

  function readSelection() {
    const current = selectionStore.Get() || {};
    return {
      deviceId: typeof current.deviceId === "string" ? current.deviceId : "",
      apkPath: typeof current.apkPath === "string" ? current.apkPath : "",
    };
  }

  /**
   * @param {{deviceId?: string, apkPath?: string}} patch
   */
  function writeSelection(patch) {
    const current = readSelection();
    selectionStore.Set({
      deviceId: patch.deviceId !== undefined ? patch.deviceId : current.deviceId,
      apkPath: patch.apkPath !== undefined ? patch.apkPath : current.apkPath,
    });
  }

  /** @returns {any | null} */
  function selectedDevice() {
    if (!state.snapshot) return null;
    return resolveSelection(state.snapshot, state.selectedId);
  }

  /** @returns {any | null} */
  function selectedApk() {
    const items = state.apks.items || [];
    if (items.length === 0) return null;
    if (state.selectedApkPath) {
      for (const item of items) {
        if (item && item.path === state.selectedApkPath) return item;
      }
    }
    return items[0] || null;
  }

  // --- Screen preview ---------------------------------------------------------------------

  /** @param {any} image */
  function releaseImage(image) {
    if (!image) return;
    if (Images && typeof Images.Release === "function") {
      try {
        Images.Release(image);
      } catch {
        // ignore
      }
    }
  }

  function releaseScreenImage() {
    const current = state.screen.image;
    state.screen.image = null;
    releaseImage(current);
  }

  /** @returns {any | null} */
  function currentScreenDevice() {
    const dev = selectedDevice();
    if (!dev || !dev.running || !dev.serial || !isValidSerial(dev.serial)) return null;
    return dev;
  }

  /**
   * @param {number} token
   */
  async function applyScreenFrame(frame, token) {
    if (state.disposed || !frame || !frame.bytes || !frame.bytes.length) return;
    if (token !== frameToken || !state.screen.targetSerial) return;
    const active = () => token === frameToken && !!state.screen.targetSerial && !state.disposed;
    if (!Images) {
      state.screen.decodeFailures += 1;
      if (state.screen.decodeFailures >= 2) {
        state.screen.status = "error";
        state.screen.detail = t("panel.screen.unavailable");
        redraw();
      }
      return;
    }
    const width = frame.width > 0 ? frame.width : 0;
    const height = frame.height > 0 ? frame.height : 0;
    if (!width || !height) {
      state.screen.decodeFailures += 1;
      if (state.screen.decodeFailures >= 2) {
        state.screen.status = "error";
        state.screen.detail = t("panel.screen.decodeFailed");
        redraw();
      }
      return;
    }

    let target = state.screen.image;
    let ok = false;

    if (target && state.screen.encodedUpdate && typeof Images.UpdateEncodedAsync === "function") {
      try {
        ok = (await Images.UpdateEncodedAsync(target, frame.bytes)) === true;
      } catch {
        ok = false;
      }
      if (!active()) return;
      if (!ok) state.screen.encodedUpdate = false;
    }

    if (!ok && !target && state.screen.encodedUpdate && typeof Images.CreateSurface === "function" && typeof Images.UpdateEncodedAsync === "function") {
      let surface = null;
      try {
        surface = Images.CreateSurface(width, height);
      } catch {
        surface = null;
      }
      if (!surface) {
        state.screen.encodedUpdate = false;
      } else {
        let updated = false;
        try {
          updated = (await Images.UpdateEncodedAsync(surface, frame.bytes)) === true;
        } catch {
          updated = false;
        }
        if (!active()) {
          releaseImage(surface);
          return;
        }
        if (updated) {
          target = surface;
          ok = true;
        } else {
          state.screen.encodedUpdate = false;
          releaseImage(surface);
        }
      }
    }

    if (!ok && typeof Images.FromEncoded === "function") {
      let fallback = null;
      try {
        fallback = Images.FromEncoded(frame.bytes);
      } catch {
        fallback = null;
      }
      if (!active()) {
        releaseImage(fallback);
        return;
      }
      if (fallback) {
        target = fallback;
        ok = true;
      }
    }

    if (!active()) return;
    if (!ok || !target) {
      state.screen.decodeFailures += 1;
      if (state.screen.decodeFailures >= 2) {
        state.screen.status = "error";
        state.screen.detail = t("panel.screen.decodeFailed");
        redraw();
      }
      return;
    }

    const previous = state.screen.image;
    state.screen.image = target;
    if (previous && previous !== target) releaseImage(previous);
    state.screen.width = width;
    state.screen.height = height;
    state.screen.status = "live";
    state.screen.detail = "";
    state.screen.decodeFailures = 0;
    state.screen.frames += 1;
    redraw();
  }

  /**
   * @param {{state?: string, detail?: string}} status
   * @param {number} token
   */
  function handleCaptureStatus(status, token) {
    if (state.disposed || token !== frameToken || !state.screen.targetSerial || !status) return;
    const nextState = typeof status.state === "string" && status.state ? status.state : "connecting";
    const nextDetail = typeof status.detail === "string" ? status.detail : "";
    if (state.screen.status === nextState && state.screen.detail === nextDetail) return;
    state.screen.status = nextState;
    state.screen.detail = nextDetail;
    redraw();
  }

  function ensureCapture() {
    if (capture) return capture;
    capture = createCapture({
      tools,
      onFrame: (frame) => applyScreenFrame(frame, frameToken),
      onStatus: (status) => handleCaptureStatus(status, frameToken),
    });
    return capture;
  }

  /**
   * @param {boolean} shouldRedraw
   */
  function stopScreenCaptureInternal(shouldRedraw) {
    const had = !!(state.screen.targetSerial || state.screen.image);
    frameToken += 1;
    state.screen.targetSerial = "";
    state.screen.targetKind = "";
    state.screen.status = "stopped";
    state.screen.detail = "";
    state.screen.width = 0;
    state.screen.height = 0;
    state.screen.frames = 0;
    state.screen.decodeFailures = 0;
    state.screen.encodedUpdate = true;
    state.screen.inputBusy = false;
    state.screen.inputError = "";
    screenPointer = null;
    releaseScreenImage();
    if (capture) {
      try {
        capture.stop();
      } catch {
        // ignore
      }
    }
    if (had && shouldRedraw) redraw();
  }

  /** @param {any} dev */
  function startCaptureFor(dev) {
    if (!dev || !dev.running || !dev.serial || !isValidSerial(dev.serial)) return;
    if (state.screen.targetSerial === dev.serial && state.screen.targetKind === dev.kind) return;
    stopScreenCaptureInternal(false);
    frameToken += 1;
    state.screen.targetSerial = dev.serial;
    state.screen.targetKind = dev.kind;
    state.screen.status = "connecting";
    state.screen.detail = "";
    state.screen.width = 0;
    state.screen.height = 0;
    state.screen.frames = 0;
    state.screen.decodeFailures = 0;
    state.screen.encodedUpdate = true;
    state.screen.inputBusy = false;
    state.screen.inputError = "";
    screenPointer = null;
    ensureCapture().start({ serial: dev.serial, kind: dev.kind, name: dev.name });
    redraw();
  }

  function previewVisible() {
    return state.lastPanelAt > 0 && Date.now() - state.lastPanelAt <= PREVIEW_VISIBLE_MS;
  }

  function syncCapture() {
    if (state.disposed) return;
    // Screen preview is removed from the panel; keep capture disabled.
    if (state.screen.targetSerial) stopScreenCaptureInternal(true);
  }

  // --- Device discovery --------------------------------------------------------------------

  /**
   * @param {any} snapshot
   * @returns {string}
   */
  function signatureOf(snapshot) {
    if (!snapshot) return "";
    try {
      return JSON.stringify([snapshot.groups, snapshot.errors, snapshot.defaultId]);
    } catch {
      return String(snapshot.fetchedAt);
    }
  }

  /**
   * @param {{quiet?: boolean, force?: boolean}} [options]
   * @returns {Promise<void>}
   */
  function refreshDevices(options) {
    if (state.disposed) return Promise.resolve();
    if (state.refreshing) return state.refreshing;
    const quiet = !!(options && options.quiet) && !!state.snapshot;
    if (!quiet) {
      state.devicesStatus = "loading";
      state.devicesError = "";
      redraw();
    }
    const work = (async () => {
      try {
        const results = await Promise.all([
          tools.adbDevices(),
          tools.listAvds(),
          tools.waydroidStatus(),
        ]);
        if (state.disposed) return;
        const adbRes = results[0] || {};
        const avdRes = results[1] || {};
        const wdRes = results[2] || {};
        const adbDevs = adbRes.ok ? parseAdbDevices(adbRes.stdout || "") : [];
        const adbError = adbRes.ok ? "" : resultError(adbRes);
        const avdNames = avdRes.ok ? parseEmulatorAvds(avdRes.stdout || "") : [];
        const avdError = avdRes.ok ? "" : resultError(avdRes);
        const waydroidInfo = wdRes.ok ? parseWaydroidStatus(wdRes.stdout || "") : null;
        let waydroidError = "";
        if (!wdRes.ok) {
          waydroidError = wdRes.code === 75 ? t("panel.waydroid.lockBusy") : resultError(wdRes);
        }

        /** @type {Record<string, string>} */
        const avdBySerial = {};
        const toProbe = adbDevs
          .filter((d) => d.serial.startsWith("emulator-") && d.state === "device")
          .slice(0, 8);
        if (toProbe.length > 0) {
          const names = await Promise.all(toProbe.map((d) => tools.emuAvdName(d.serial)));
          for (let i = 0; i < toProbe.length; i += 1) {
            if (names[i]) avdBySerial[toProbe[i].serial] = names[i];
          }
        }
        if (state.disposed) return;

        const snapshot = mergeRememberedDevices(
          buildSnapshot({
            now: Date.now(),
            adbDevices: adbDevs,
            adbError,
            avdNames,
            avdError,
            avdBySerial,
            waydroid: waydroidInfo,
            waydroidError,
          })
        );
        const signature = signatureOf(snapshot);
        const changedSnapshot = signature !== state.snapshotSig;
        state.snapshot = snapshot;
        state.snapshotSig = signature;
        state.devicesStatus = "ready";
        state.devicesError = adbError;
        state.lastRefreshAt = Date.now();
        syncCapture();
        if (!quiet || changedSnapshot) {
          redraw();
        }
      } catch (err) {
        if (state.disposed) return;
        state.devicesStatus = "error";
        state.devicesError = String(err && err.message ? err.message : err);
        state.lastRefreshAt = Date.now();
        redraw();
      } finally {
        state.refreshing = null;
      }
    })();
    state.refreshing = work;
    return work;
  }

  // --- Workspace APKs ----------------------------------------------------------------------

  /**
   * @param {string} directory
   * @param {boolean} force
   * @returns {Promise<void>}
   */
  async function loadApks(directory, force) {
    const target = typeof directory === "string" && directory ? directory : state.directory;
    if (!target) return;
    if (
      !force &&
      state.apks.directory === target &&
      state.apks.status === "ready" &&
      Date.now() - state.apks.requestedAt < 5000
    ) {
      return;
    }
    if (state.apkPromise && state.apkLoadingDir === target) return state.apkPromise;
    const token = ++state.apkToken;
    state.apkBusy = true;
    if (state.apks.directory !== target) {
      state.apks = { status: "loading", items: [], error: "", directory: target, requestedAt: 0 };
    } else if (state.apks.status === "error" && state.apks.items.length === 0) {
      state.apks.status = "loading";
      state.apks.error = "";
    }
    redraw();
    const work = (async () => {
      try {
        const result = await tools.discoverApks(target);
        if (state.disposed || token !== state.apkToken) return;
        if (result.ok) {
          state.apks = {
            status: "ready",
            items: result.items || [],
            error: "",
            directory: target,
            requestedAt: Date.now(),
          };
        } else {
          state.apks = {
            status: "error",
            items: [],
            error: result.error || t("panel.apks.error"),
            directory: target,
            requestedAt: Date.now(),
          };
        }
      } catch (err) {
        if (state.disposed || token !== state.apkToken) return;
        state.apks = {
          status: "error",
          items: [],
          error: String(err && err.message ? err.message : err),
          directory: target,
          requestedAt: Date.now(),
        };
      } finally {
        if (token === state.apkToken) {
          state.apkBusy = false;
          if (state.apkPromise === work) {
            state.apkPromise = null;
            state.apkLoadingDir = "";
          }
          redraw();
        }
      }
    })();
    state.apkPromise = work;
    state.apkLoadingDir = target;
    try {
      await work;
    } catch {
      // handled above
    }
  }

  /**
   * @param {string} directory
   */
  function noteDirectory(directory) {
    if (typeof directory !== "string" || !directory || directory === state.directory) return;
    state.directory = directory;
    state.apks = { status: "loading", items: [], error: "", directory, requestedAt: 0 };
    state.apkBusy = false;
    state.apkLoadingDir = "";
    state.apkPromise = null;
    state.apkToken += 1;
    schedule(() => loadApks(directory, true));
  }

  function refreshApks() {
    if (!state.directory) return Promise.resolve();
    return loadApks(state.directory, true);
  }

  // --- Background visibility and polling ---------------------------------------------------

  function startBackground() {
    if (state.backgroundStarted) return;
    state.backgroundStarted = true;
    const loop = async () => {
      await sleep(0.8);
      if (!state.disposed && !state.snapshot) {
        void refreshDevices({ quiet: true });
      }
      while (!state.disposed) {
        await sleep(1);
        if (state.disposed) return;
        const now = Date.now();
        const panelActive = state.lastPanelAt > 0 && now - state.lastPanelAt <= 6500;
        const menuActive = state.lastMenuAt > 0 && now - state.lastMenuAt <= 6500;
        if (panelActive) {
          // Heartbeat keeps the panel visible and its device list fresh.
          redraw();
        }
        syncCapture();
        if (panelActive || menuActive) {
          if (!state.refreshing && now - state.lastRefreshAt > 3500) {
            void refreshDevices({ quiet: !!state.snapshot });
          }
        }
      }
    };
    if (typeof task !== "undefined" && task && typeof task.spawn === "function") task.spawn(loop);
    else void loop();
  }

  // --- Mobile project detection -------------------------------------------------------------

  /** @type {Map<string, {mobile: boolean, status: string, kind: string, checkedAt: number, checking: boolean}>} */
  const projectCache = new Map();

  /**
   * @param {string} directory
   * @param {{mobile: boolean, status: string, kind: string, checkedAt: number, checking: boolean}} entry
   */
  function startProjectCheck(directory, entry) {
    entry.checking = true;
    schedule(() => {
      Promise.resolve()
        .then(() => tools.detectMobileProject(directory))
        .then((res) => {
          entry.checking = false;
          if (state.disposed) return;
          const ok = !!(res && res.ok);
          const mobile = ok && !!res.mobile;
          const nextStatus = ok ? "ready" : "error";
          const changedProject = mobile !== entry.mobile || entry.status !== nextStatus;
          entry.mobile = mobile;
          entry.status = nextStatus;
          entry.kind = ok && res && res.kind ? res.kind : "";
          entry.checkedAt = Date.now();
          if (changedProject) redraw();
        })
        .catch(() => {
          entry.checking = false;
          entry.status = "error";
          entry.mobile = false;
          entry.kind = "";
          entry.checkedAt = Date.now();
          if (!state.disposed) redraw();
        });
    });
  }

  /**
   * Whether a workspace folder is a mobile app project (Android Gradle app or
   * manifest, Flutter/React Native/Expo/Capacitor). The check is asynchronous:
   * until it confirms a mobile project the composer pill stays hidden.
   * @param {string} directory
   * @returns {boolean}
   */
  function projectIsMobile(directory) {
    const dir = typeof directory === "string" ? directory.replace(/\/+$/, "") : "";
    if (!dir) return false;
    let entry = projectCache.get(dir);
    if (!entry) {
      entry = { mobile: false, status: "idle", kind: "", checkedAt: 0, checking: false };
      projectCache.set(dir, entry);
    }
    if (entry.checking) return entry.mobile;
    if (!entry.checkedAt || Date.now() - entry.checkedAt > MOBILE_PROJECT_TTL_MS) {
      if (projectCache.size > 24) {
        for (const [key, value] of projectCache) {
          if (key !== dir && !value.checking) projectCache.delete(key);
          if (projectCache.size <= 12) break;
        }
      }
      startProjectCheck(dir, entry);
    }
    return entry.mobile;
  }

  // --- User actions ------------------------------------------------------------------------

  /** @param {string} id */
  function selectDevice(id) {
    if (typeof id !== "string" || !id) return;
    const previous = state.selectedId;
    state.selectedId = id;
    writeSelection({ deviceId: id });
    state.action.error = "";
    state.action.message = "";
    screenPointer = null;
    if (previous !== id) {
      state.screen.inputError = "";
      syncCapture();
    }
    redraw();
  }

  /** @param {string} apkPath */
  function selectApk(apkPath) {
    if (typeof apkPath !== "string" || !apkPath) return;
    state.selectedApkPath = apkPath;
    writeSelection({ apkPath });
    redraw();
  }

  function notePanel(directory) {
    state.lastPanelAt = Date.now();
    noteDirectory(directory);
    startBackground();
    schedule(() => {
      if (!state.disposed) syncCapture();
    });
  }

  function noteMenu(directory) {
    state.lastMenuAt = Date.now();
    noteDirectory(directory);
    startBackground();
  }

  function onPanelFocus(directory) {
    state.lastPanelAt = Date.now();
    noteDirectory(directory);
    startBackground();
    syncCapture();
    if (!state.refreshing) void refreshDevices({ quiet: !!state.snapshot });
    void loadApks(state.directory, true);
  }

  function onPanelClose() {
    state.lastPanelAt = 0;
    screenPointer = null;
    if (state.screen.targetSerial) stopScreenCaptureInternal(true);
  }

  /**
   * @param {string} avdName
   */
  async function startAvd(avdName) {
    if (state.startingAvd) return;
    const name = typeof avdName === "string" ? avdName.trim() : "";
    if (!isValidAvdName(name)) {
      Toast.Error(t("toast.startFailed.title"), t("toast.startFailed.invalidAvd"));
      return;
    }
    const knownSerials = new Set(
      (state.snapshot && state.snapshot.all ? state.snapshot.all : [])
        .filter((d) => d.kind === "emulator" && d.running && d.serial)
        .map((d) => d.serial)
    );
    state.startingAvd = name;
    state.action.error = "";
    redraw();
    let exitInfo = null;
    try {
      const started = await tools.startAvd(name);
      if (!started.ok || !started.handle) {
        Toast.Error(t("toast.startFailed.title"), started.error || t("toast.startFailed.detail", { name }));
        return;
      }
      const handle = started.handle;
      if (typeof handle.WaitAsync === "function") {
        handle.WaitAsync().then(
          (info) => {
            exitInfo = info || {};
          },
          () => {
            exitInfo = { error: "process failed" };
          }
        );
      }
      const deadline = Date.now() + 150000;
      let found = null;
      let failure = "";
      while (!state.disposed && Date.now() < deadline) {
        await sleep(1.4);
        if (state.disposed) return;
        if (exitInfo) {
          failure = exitInfo.error || t("toast.startFailed.exited", { code: exitInfo.code === undefined ? "?" : exitInfo.code });
          break;
        }
        await refreshDevices({ quiet: true });
        const snap = state.snapshot;
        if (!snap) continue;
        found = snap.all.find((d) => {
          if (!d || d.kind !== "emulator" || !d.running) return false;
          if (d.avd === name) return true;
          return !!d.serial && !knownSerials.has(d.serial);
        });
        if (found) break;
      }
      if (found) {
        state.selectedId = found.id;
        writeSelection({ deviceId: found.id });
        Toast.Success(t("toast.started.title"), found.name);
      } else {
        Toast.Error(t("toast.startFailed.title"), failure || t("toast.startFailed.timeout", { name }));
      }
    } catch (err) {
      Toast.Error(t("toast.startFailed.title"), String(err && err.message ? err.message : err));
    } finally {
      state.startingAvd = "";
      redraw();
    }
  }

  /** @param {any} dev */
  async function stopAvd(dev) {
    if (!dev || dev.kind !== "emulator" || !dev.running || !dev.serial) return;
    let confirmed = true;
    if (Dialog && typeof Dialog.ConfirmAsync === "function") {
      try {
        confirmed = await Dialog.ConfirmAsync({
          title: t("dialog.stopAvd.title"),
          body: t("dialog.stopAvd.body", { name: dev.name }),
          confirmLabel: t("dialog.stopAvd.confirm"),
          cancelLabel: t("common.cancel"),
          destructive: true,
        });
      } catch {
        confirmed = false;
      }
    }
    if (!confirmed) return;
    try {
      const res = await tools.stopAvd(dev.serial);
      if (!res.ok) {
        Toast.Error(t("toast.stopFailed.title"), resultError(res));
        return;
      }
      Toast.Success(t("toast.stopped.title"), dev.name);
      await sleep(0.5);
      await refreshDevices({ quiet: true });
    } catch (err) {
      Toast.Error(t("toast.stopFailed.title"), String(err && err.message ? err.message : err));
    }
  }

  async function startWaydroid() {
    if (state.startingWaydroid) return;
    state.startingWaydroid = true;
    state.action.error = "";
    redraw();
    try {
      const started = await tools.waydroidStart();
      if (!started.ok) {
        Toast.Error(t("toast.waydroidFailed.title"), resultError(started));
        return;
      }
      const deadline = Date.now() + 75000;
      let found = null;
      let connectTried = "";
      while (!state.disposed && Date.now() < deadline) {
        await sleep(1.8);
        if (state.disposed) return;
        await refreshDevices({ quiet: true });
        const snap = state.snapshot;
        const opt = snap ? snap.all.find((d) => d.id === "waydroid") : null;
        if (opt && opt.running && opt.serial) {
          found = opt;
          break;
        }
        if (opt && opt.sessionRunning && opt.ip && connectTried !== opt.ip) {
          connectTried = opt.ip;
          await tools.connectWaydroid(opt.ip);
          await sleep(0.8);
          await refreshDevices({ quiet: true });
          const again = state.snapshot ? state.snapshot.all.find((d) => d.id === "waydroid") : null;
          if (again && again.running && again.serial) {
            found = again;
            break;
          }
        }
      }
      if (found) {
        state.selectedId = "waydroid";
        writeSelection({ deviceId: "waydroid" });
        Toast.Success(t("toast.waydroidStarted.title"), found.serial || "Waydroid");
      } else {
        Toast.Error(t("toast.waydroidFailed.title"), t("toast.waydroidFailed.timeout"));
      }
    } catch (err) {
      Toast.Error(t("toast.waydroidFailed.title"), String(err && err.message ? err.message : err));
    } finally {
      state.startingWaydroid = false;
      redraw();
    }
  }

  /** Connects ADB to a running Waydroid session. */
  async function connectWaydroid() {
    const snap = state.snapshot;
    const opt = snap ? snap.all.find((d) => d.id === "waydroid") : null;
    if (!opt || !opt.ip) {
      Toast.Error(t("toast.waydroidFailed.title"), t("toast.waydroidFailed.noIp"));
      return;
    }
    try {
      const res = await tools.connectWaydroid(opt.ip);
      if (!res.ok) {
        Toast.Error(t("toast.waydroidFailed.title"), resultError(res));
      } else {
        Toast.Success(t("toast.waydroidConnected.title"), opt.ip + ":5555");
      }
      await sleep(0.6);
      await refreshDevices({ quiet: true });
    } catch (err) {
      Toast.Error(t("toast.waydroidFailed.title"), String(err && err.message ? err.message : err));
    }
  }

  // --- Wireless ADB pairing and connect ----------------------------------------------------

  /** @param {"panel" | "pill" | string} surface */
  function toggleWireless(surface) {
    const key = surface === "pill" ? "pillOpen" : "panelOpen";
    state.wifi[key] = !state.wifi[key];
    redraw();
  }

  /**
   * @param {string} guid
   * @returns {Promise<string>}
   */
  async function discoverWirelessConnect(guid) {
    if (!guid || typeof tools.adbMdnsServices !== "function") return "";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (state.disposed) return "";
      try {
        const res = await tools.adbMdnsServices();
        if (state.disposed) return "";
        if (res && res.ok) {
          const text = [res.stdout || "", res.stderr || ""].filter(Boolean).join("\n");
          const found = parseAdbMdnsConnect(text, guid);
          if (found) return found;
        }
      } catch {
        // discovery is best-effort; manual connect still works
      }
      if (attempt < 4) await sleep(0.7);
    }
    return "";
  }

  /** Pairs a phone with Android's wireless debugging pairing code. */
  async function pairWireless() {
    if (state.wifi.pairing) return;
    const address = parseAdbHostPort(wirelessEditors.pairAddress.Text());
    const code = normalizePairingCode(wirelessEditors.pairCode.Text());
    state.wifi.pairMessage = "";
    state.wifi.pairError = "";
    if (!address) {
      state.wifi.pairError = t("panel.wifi.invalidAddress");
      Toast.Error(t("toast.adbPairFailed.title"), state.wifi.pairError);
      redraw();
      return;
    }
    if (!code) {
      state.wifi.pairError = t("panel.wifi.invalidCode");
      Toast.Error(t("toast.adbPairFailed.title"), state.wifi.pairError);
      redraw();
      return;
    }
    state.wifi.pairing = true;
    redraw();
    try {
      const res = await tools.adbPair(address, code);
      if (state.disposed) return;
      if (!res || !res.ok) {
        const detail = resultError(res || { ok: false, error: t("panel.wifi.pairFailed") });
        state.wifi.pairError = detail;
        Toast.Error(t("toast.adbPairFailed.title"), detail);
        return;
      }
      wirelessEditors.pairCode.SetText("");
      const discovered = await discoverWirelessConnect(res.guid || "");
      if (state.disposed) return;
      if (discovered) {
        wirelessEditors.connectAddress.SetText(discovered);
        state.wifi.connectError = "";
        state.wifi.pairMessage = t("panel.wifi.pairSuccess", { hint: t("panel.wifi.pairSuccessAuto") });
      } else {
        state.wifi.pairMessage = t("panel.wifi.pairSuccess", { hint: t("panel.wifi.pairSuccessManual") });
      }
      state.wifi.pairError = "";
      Toast.Success(t("toast.adbPaired.title"), address);
      void refreshDevices({ quiet: true });
    } catch (err) {
      if (state.disposed) return;
      const detail = String(err && err.message ? err.message : err);
      state.wifi.pairError = detail;
      Toast.Error(t("toast.adbPairFailed.title"), detail);
    } finally {
      state.wifi.pairing = false;
      redraw();
    }
  }

  /** @returns {any[]} */
  function rememberedList() {
    if (!Array.isArray(state.wifi.remembered)) state.wifi.remembered = [];
    return state.wifi.remembered;
  }

  /**
   * @param {unknown} value
   * @returns {string}
   */
  function endpointHost(value) {
    const endpoint = parseAdbHostPort(value);
    if (!endpoint) return "";
    const colon = endpoint.lastIndexOf(":");
    return colon > 0 ? endpoint.slice(0, colon) : "";
  }

  /** @param {(entry: any) => boolean} predicate */
  function forgetRemembered(predicate) {
    const list = rememberedList();
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (predicate(list[i])) list.splice(i, 1);
    }
  }

  /**
   * Keeps disconnected wireless phones visible for this plugin session and
   * drops them again as soon as ADB reports the phone back.
   * @param {any} snapshot
   * @returns {any}
   */
  function mergeRememberedDevices(snapshot) {
    if (!snapshot) return snapshot;
    const remembered = rememberedList();
    if (remembered.length === 0) return snapshot;
    const actual = Array.isArray(snapshot.all) ? snapshot.all : [];
    const actualIds = new Set(actual.map((d) => d && d.id).filter(Boolean));
    const actualSerials = new Set(actual.map((d) => d && d.serial).filter(Boolean));
    const actualHosts = new Set(actual.map((d) => d && endpointHost(d.serial)).filter(Boolean));
    for (let i = remembered.length - 1; i >= 0; i -= 1) {
      const entry = remembered[i];
      if (
        !entry ||
        !entry.id ||
        !entry.serial ||
        actualIds.has(entry.id) ||
        actualSerials.has(entry.serial) ||
        (entry.endpoint && actualHosts.has(endpointHost(entry.endpoint)))
      ) {
        remembered.splice(i, 1);
      }
    }
    if (remembered.length === 0) return snapshot;
    if (!snapshot.groups) snapshot.groups = { phones: [], emulators: [], waydroid: [] };
    if (!Array.isArray(snapshot.groups.phones)) snapshot.groups.phones = [];
    if (!Array.isArray(snapshot.all)) snapshot.all = [];
    for (const entry of remembered) {
      const dev = {
        ...entry,
        kind: "phone",
        state: "disconnected",
        running: false,
        transport: "wifi",
        remembered: true,
        avd: "",
        ip: "",
      };
      snapshot.groups.phones.push(dev);
      snapshot.all.push(dev);
    }
    if (!snapshot.defaultId) snapshot.defaultId = remembered[0].id;
    return snapshot;
  }

  /**
   * @param {any} dev
   * @param {string} endpoint
   */
  function rememberWirelessDevice(dev, endpoint) {
    const list = rememberedList();
    const entry = {
      id: dev.id,
      kind: "phone",
      name: dev.name || dev.serial,
      serial: dev.serial,
      avd: "",
      state: "disconnected",
      running: false,
      model: dev.model || "",
      product: dev.product || "",
      transport: "wifi",
      ip: "",
      endpoint: endpoint || dev.endpoint || "",
      remembered: true,
    };
    const index = list.findIndex((item) => item.id === entry.id || item.serial === entry.serial);
    if (index >= 0) list[index] = entry;
    else list.push(entry);
  }

  /**
   * Connects to a phone's wireless debugging endpoint and selects it when ready.
   * @param {string} [addressOverride]
   * @param {string} [deviceId]
   */
  async function connectWireless(addressOverride, deviceId) {
    if (state.wifi.connecting || state.wifi.disconnecting) return;
    const raw =
      addressOverride !== undefined && addressOverride !== null
        ? addressOverride
        : wirelessEditors.connectAddress.Text();
    const address = parseAdbHostPort(raw);
    state.wifi.connectMessage = "";
    state.wifi.connectError = "";
    if (!address) {
      state.wifi.connectError = t("panel.wifi.invalidAddress");
      Toast.Error(t("toast.adbConnectFailed.title"), state.wifi.connectError);
      redraw();
      return;
    }
    state.wifi.connecting = true;
    state.wifi.connectId = typeof deviceId === "string" ? deviceId : "";
    redraw();
    try {
      const res = await tools.adbConnect(address);
      if (state.disposed) return;
      if (!res || !res.ok) {
        const detail = resultError(res || { ok: false, error: t("panel.wifi.connectFailed") });
        state.wifi.connectError = detail;
        Toast.Error(t("toast.adbConnectFailed.title"), detail);
        return;
      }
      wirelessEditors.connectAddress.SetText(address);
      const host = endpointHost(address);
      forgetRemembered(
        (entry) =>
          entry.serial === address ||
          parseAdbHostPort(entry.serial) === address ||
          entry.endpoint === address ||
          (host && endpointHost(entry.endpoint) === host) ||
          (host && endpointHost(entry.serial) === host)
      );
      state.wifi.connectMessage = t("panel.wifi.connectSuccess", { address });
      state.wifi.connectError = "";
      Toast.Success(t("toast.adbConnected.title"), address);
      await sleep(0.6);
      if (state.disposed) return;
      await refreshDevices({ quiet: true });
      if (state.disposed) return;
      let match = state.snapshot ? state.snapshot.all.find((d) => d.serial === address && d.running) : null;
      if (!match) {
        await refreshDevices({ quiet: true });
        if (state.disposed) return;
        match = state.snapshot ? state.snapshot.all.find((d) => d.serial === address && d.running) : null;
      }
      if (match) {
        state.selectedId = match.id;
        writeSelection({ deviceId: match.id });
      }
    } catch (err) {
      if (state.disposed) return;
      const detail = String(err && err.message ? err.message : err);
      state.wifi.connectError = detail;
      Toast.Error(t("toast.adbConnectFailed.title"), detail);
    } finally {
      state.wifi.connecting = false;
      state.wifi.connectId = "";
      redraw();
    }
  }

  /**
   * Reconnects a remembered wireless phone, falling back to the Connect field
   * when the entry has no saved endpoint (for example an mDNS serial).
   * @param {string} id
   */
  async function connectDevice(id) {
    const snap = state.snapshot;
    const all = snap && Array.isArray(snap.all) ? snap.all : [];
    const dev = all.find((d) => d && d.id === id);
    if (!dev || dev.kind !== "phone" || dev.transport !== "wifi") return;
    const endpoint = dev.endpoint || parseAdbHostPort(dev.serial) || "";
    return connectWireless(endpoint || undefined, id);
  }

  /**
   * Disconnects a wireless phone row. Host:port serials use a targeted
   * `adb disconnect`; mDNS serials fall back to `adb disconnect` (all).
   * The phone stays visible as Disconnected for this plugin session.
   * @param {string} id
   */
  async function disconnectDevice(id) {
    if (state.wifi.disconnecting || state.wifi.connecting) return;
    const snap = state.snapshot;
    const all = snap && Array.isArray(snap.all) ? snap.all : [];
    const dev = all.find((d) => d && d.id === id);
    if (!dev || dev.remembered || dev.kind !== "phone" || dev.transport !== "wifi" || !isValidSerial(dev.serial)) {
      Toast.Error(t("toast.adbDisconnectFailed.title"), t("panel.device.disconnectUnavailable"));
      return;
    }
    const endpoint = parseAdbHostPort(dev.serial) || dev.endpoint || "";
    state.wifi.connectMessage = "";
    state.wifi.connectError = "";
    state.wifi.disconnecting = true;
    state.wifi.disconnectId = dev.id;
    redraw();
    try {
      const res = await tools.adbDisconnect(endpoint || "");
      if (state.disposed) return;
      if (!res || !res.ok) {
        const detail = resultError(res || { ok: false, error: t("toast.adbDisconnectFailed.title") });
        Toast.Error(t("toast.adbDisconnectFailed.title"), detail);
        return;
      }
      rememberWirelessDevice(dev, endpoint);
      Toast.Success(
        t("toast.adbDisconnected.title"),
        endpoint ? dev.serial : t("toast.adbDisconnectedAll.desc")
      );
      await sleep(0.5);
      if (state.disposed) return;
      await refreshDevices({ quiet: true });
    } catch (err) {
      if (state.disposed) return;
      Toast.Error(t("toast.adbDisconnectFailed.title"), String(err && err.message ? err.message : err));
    } finally {
      state.wifi.disconnecting = false;
      state.wifi.disconnectId = "";
      redraw();
    }
  }

  // --- Screen control ---------------------------------------------------------------------

  /**
   * @param {any} res
   * @param {boolean} waydroid
   * @returns {string}
   */
  function inputErrorDetail(res, waydroid) {
    if (res && res.code === 75 && waydroid) return t("panel.waydroid.lockBusy");
    return resultError(res || { ok: false, error: "Input failed" });
  }

  /**
   * @param {(serial: string, waydroid: boolean) => Promise<any>} work
   * @returns {Promise<any>}
   */
  async function dispatchScreenInput(work) {
    const dev = currentScreenDevice();
    if (!dev) {
      state.screen.inputError = t("panel.screen.noDevice");
      redraw();
      return { ok: false, error: state.screen.inputError };
    }
    const waydroid = dev.kind === "waydroid";
    let res;
    try {
      res = await work(dev.serial, waydroid);
    } catch (err) {
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (state.disposed) return res;
    if (!res || !res.ok) {
      state.screen.inputError = inputErrorDetail(res, waydroid).slice(0, 220);
      redraw();
      return res || { ok: false };
    }
    const hadError = !!state.screen.inputError;
    state.screen.inputError = "";
    if (capture) capture.refresh();
    if (hadError) redraw();
    return res;
  }

  /** @param {any} ev */
  function screenPointerDown(ev) {
    if (!currentScreenDevice()) return;
    if (!state.screen.width || !state.screen.height) return;
    if (ev && typeof ev.button === "string" && ev.button !== "left" && ev.button !== "none") return;
    const pt = surfacePointToDevice(ev, state.screen.width, state.screen.height);
    if (!pt) return;
    screenPointer = {
      x: pt.x,
      y: pt.y,
      nx: pt.nx,
      ny: pt.ny,
      x2: pt.x,
      y2: pt.y,
      nx2: pt.nx,
      ny2: pt.ny,
      downAt: Date.now(),
      moved: false,
    };
  }

  /** @param {any} ev */
  function screenPointerMove(ev) {
    if (!screenPointer) return;
    const width = state.screen.width;
    const height = state.screen.height;
    if (!width || !height) return;
    const source =
      ev && typeof ev === "object" && typeof ev.nx === "number" && typeof ev.ny === "number"
        ? { nx: ev.nx, ny: ev.ny }
        : ev;
    const pt = surfacePointToDevice(source, width, height);
    if (!pt) return;
    screenPointer.x2 = pt.x;
    screenPointer.y2 = pt.y;
    screenPointer.nx2 = pt.nx;
    screenPointer.ny2 = pt.ny;
    if (!screenPointer.moved && isSwipeDistance(screenPointer.nx, screenPointer.ny, pt.nx, pt.ny)) {
      screenPointer.moved = true;
    }
  }

  /** @param {any} ev */
  function screenPointerUp(ev) {
    const st = screenPointer;
    screenPointer = null;
    if (!st) return;
    if (!currentScreenDevice()) return;
    const width = state.screen.width;
    const height = state.screen.height;
    let end = { x: st.x2, y: st.y2, nx: st.nx2, ny: st.ny2 };
    if (ev && typeof ev === "object" && width > 0 && height > 0) {
      const up = surfacePointToDevice({ nx: ev.nx, ny: ev.ny }, width, height);
      if (up) end = up;
    }
    const moved = st.moved || isSwipeDistance(st.nx, st.ny, end.nx, end.ny);
    const elapsed = Math.max(0, Date.now() - st.downAt);
    if (moved && (end.x !== st.x || end.y !== st.y)) {
      const duration = Math.max(120, Math.min(1500, elapsed));
      void dispatchScreenInput((serial, waydroid) =>
        tools.inputSwipe(serial, waydroid, st.x, st.y, end.x, end.y, duration)
      );
      return;
    }
    void dispatchScreenInput((serial, waydroid) => tools.inputTap(serial, waydroid, end.x, end.y));
  }

  /** @param {any} ev */
  function screenScroll(ev) {
    if (screenPointer) return;
    if (!currentScreenDevice()) return;
    const now = Date.now();
    if (now - lastScrollAt < SCROLL_THROTTLE_MS) return;
    const swipe = scrollEventToSwipe(ev, state.screen.width, state.screen.height);
    if (!swipe) return;
    lastScrollAt = now;
    void dispatchScreenInput((serial, waydroid) =>
      tools.inputSwipe(serial, waydroid, swipe.x1, swipe.y1, swipe.x2, swipe.y2, swipe.durationMs)
    );
  }

  /** @param {"back"|"home"|"recents"|"enter"|string} key */
  function screenKey(key) {
    return dispatchScreenInput((serial, waydroid) => tools.inputKey(serial, waydroid, key));
  }

  /** @param {string} text */
  async function screenTypeText(text) {
    if (state.screen.inputBusy) return;
    const value = typeof text === "string" ? text : "";
    if (!value) return;
    const dev = currentScreenDevice();
    if (!dev) {
      state.screen.inputError = t("panel.screen.noDevice");
      redraw();
      return;
    }
    const waydroid = dev.kind === "waydroid";
    state.screen.inputBusy = true;
    state.screen.inputError = "";
    redraw();
    let res;
    try {
      res = await tools.inputText(dev.serial, waydroid, value);
    } catch (err) {
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (state.disposed) return;
    state.screen.inputBusy = false;
    if (res && res.ok) {
      if (env.screenTextEditor && typeof env.screenTextEditor.SetText === "function") {
        env.screenTextEditor.SetText("");
      }
      state.screen.inputError = "";
      if (capture) capture.refresh();
    } else {
      state.screen.inputError = inputErrorDetail(res, waydroid).slice(0, 220);
    }
    redraw();
  }

  function promptLanguage() {
    let id = "";
    try {
      id = String((I18n.Locale && I18n.Locale().id) || (App && App.Locale && App.Locale()) || "en");
    } catch {
      id = "en";
    }
    return id.toLowerCase().startsWith("id") ? "id" : "en";
  }

  /**
   * @param {{device?: any, apk?: any, closePopover?: boolean}} [options]
   */
  async function installApk(options) {
    const opts = options || {};
    if (state.action.busy) return;
    const dev = opts.device || selectedDevice();
    const apk = opts.apk || selectedApk();
    if (!dev) {
      Toast.Info(t("toast.noDevice.title"), t("toast.noDevice.desc"));
      return;
    }
    if (!dev.running || !dev.serial) {
      Toast.Info(t("toast.deviceStopped.title"), t("toast.deviceStopped.desc", { name: dev.name }));
      return;
    }
    if (!apk) {
      Toast.Info(t("toast.noApk.title"), t("toast.noApk.desc"));
      return;
    }
    if (!isValidSerial(dev.serial)) {
      Toast.Error(t("toast.installFailed.title"), t("toast.invalidSerial"));
      return;
    }
    state.action.busy = true;
    state.action.error = "";
    state.action.message = "";
    redraw();
    try {
      const waydroid = dev.kind === "waydroid";
      let res = null;
      try {
        res = await tools.installApk(dev.serial, waydroid, apk.path);
      } catch (err) {
        res = { ok: false, error: String(err && err.message ? err.message : err) };
      }
      if (state.disposed) return;
      if (!res || !res.ok) {
        state.action.error = (res && res.timedOut
          ? t("toast.installFailed.timeout", { minutes: Math.round(INSTALL_TIMEOUT_SECONDS / 60) })
          : resultError(res)
        ).slice(0, 300);
        Toast.Error(t("toast.installFailed.title"), state.action.error);
        return;
      }
      const launchInfo = await tools.apkLaunchInfo(apk.path);
      const packageName = launchInfo && launchInfo.packageName ? launchInfo.packageName : "";
      if (state.disposed) return;
      let launchRes = null;
      if (packageName) {
        try {
          launchRes = await tools.launchApk(
            dev.serial,
            waydroid,
            packageName,
            (launchInfo && launchInfo.activityName) || ""
          );
        } catch (err) {
          launchRes = { ok: false, error: String(err && err.message ? err.message : err) };
        }
      }
      if (state.disposed) return;
      if (!packageName) {
        state.action.error = t("toast.launchFailed.noPackage");
        Toast.Error(t("toast.launchFailed.title"), state.action.error);
        return;
      }
      if (!launchRes || !launchRes.ok) {
        state.action.error = (launchRes && launchRes.timedOut
          ? t("toast.launchFailed.timeout")
          : resultError(launchRes)
        ).slice(0, 300);
        Toast.Error(t("toast.launchFailed.title"), state.action.error);
        return;
      }
      const message = t("toast.installed.desc", { apk: apk.name, device: dev.name });
      state.action.message = message;
      Toast.Success(t("toast.installed.title"), message);
      if (opts.closePopover && Popover && typeof Popover.Close === "function") {
        try {
          Popover.Close();
        } catch {
          // ignore
        }
      }
    } finally {
      state.action.busy = false;
      redraw();
    }
  }

  /** Builds and copies the prompt without sending it. */
  function copyPrompt() {
    const dev = selectedDevice();
    const apk = selectedApk();
    if (!dev || !dev.running || !dev.serial) {
      Toast.Info(t("toast.noDevice.title"), t("toast.noDevice.desc"));
      return;
    }
    if (!apk) {
      Toast.Info(t("toast.noApk.title"), t("toast.noApk.desc"));
      return;
    }
    const prompt = buildInstallPrompt({ apk, device: dev, language: promptLanguage() });
    if (System && typeof System.CopyText === "function") {
      System.CopyText(prompt);
      state.action.message = t("toast.copied.title");
      state.action.error = "";
      Toast.Info(t("toast.copied.title"), t("toast.copied.desc"));
      redraw();
    }
  }

  function dispose() {
    state.disposed = true;
    state.snapshot = null;
    screenPointer = null;
    for (const sub of wirelessEditorSubscriptions) {
      try {
        if (sub && typeof sub.Disconnect === "function") sub.Disconnect();
      } catch {
        // ignore
      }
    }
    wirelessEditorSubscriptions.length = 0;
    frameToken += 1;
    state.screen.targetSerial = "";
    state.screen.targetKind = "";
    state.screen.status = "stopped";
    releaseScreenImage();
    if (capture) {
      try {
        capture.stop();
      } catch {
        // ignore
      }
    }
  }

  startBackground();

  return {
    state,
    selectedDevice,
    selectedApk,
    projectIsMobile,
    refreshDevices,
    refreshApks,
    selectDevice,
    selectApk,
    notePanel,
    noteMenu,
    onPanelFocus,
    onPanelClose,
    startAvd,
    stopAvd,
    startWaydroid,
    connectWaydroid,
    wirelessEditors,
    wirelessVersion,
    titlebarItemVisible,
    composerPillVisible,
    setTitlebarItemVisible,
    setComposerPillVisible,
    preferencesVersion,
    toggleWireless,
    pairWireless,
    connectWireless,
    connectDevice,
    disconnectDevice,
    screenPointerDown,
    screenPointerMove,
    screenPointerUp,
    screenScroll,
    screenKey,
    screenTypeText,
    installApk,
    copyPrompt,
    dispose,
  };
}

module.exports = { createState };
