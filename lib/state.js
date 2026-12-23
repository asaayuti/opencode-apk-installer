// Window state and actions for Device Installer: device refresh, selection,
// APK discovery, live preview capture, emulator/Waydroid start, prompt sending.

"use strict";

const {
  parseAdbDevices,
  parseWaydroidStatus,
  parseEmulatorAvds,
  buildSnapshot,
  resolveSelection,
  isValidSerial,
  isValidAvdName,
} = require("./devices");
const { buildInstallPrompt } = require("./prompt");
const { createCapture } = require("./capture");
const { resultError } = require("./tools");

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
  const { I18n, Store, Toast, Sessions, Server, Composer, Images, App, System, Dialog, Popover, changed, tools } = env;
  const t = (key, vars) => I18n.T(key, vars);
  const selectionStore = Store.Value("selection", { deviceId: "", apkPath: "" });
  const initialSelection = selectionStore.Get() || {};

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
      mode: "",
      image: null,
      targetSerial: "",
      targetKind: "",
      frameTimes: [],
      fps: 0,
    },
    capture: null,
    action: { busy: false, message: "", error: "" },
    startingAvd: "",
    startingWaydroid: false,
    lastPanelAt: 0,
    lastMenuAt: 0,
    backgroundStarted: false,
  };

  function redraw() {
    if (!state.disposed) changed.Fire();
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

  // --- Preview image management -----------------------------------------------------------

  function releaseScreenImage() {
    const current = state.screen.image;
    state.screen.image = null;
    if (current && Images && typeof Images.Release === "function") {
      try {
        Images.Release(current);
      } catch {
        // ignore
      }
    }
  }

  /**
   * @param {{bytes: Uint8Array, mime?: string, mode?: string}} frame
   */
  function handleFrame(frame) {
    if (state.disposed || !frame || !frame.bytes || !Images || typeof Images.FromEncoded !== "function") return;
    let image = null;
    try {
      image = Images.FromEncoded(frame.bytes);
    } catch {
      image = null;
    }
    if (!image) {
      if (state.screen.status !== "error") {
        state.screen.status = "error";
        state.screen.detail = t("panel.preview.decodeFailed");
        redraw();
      }
      return;
    }
    const previous = state.screen.image;
    state.screen.image = image;
    state.screen.status = "live";
    state.screen.detail = "";
    if (frame.mode) state.screen.mode = frame.mode;
    const now = Date.now();
    const times = state.screen.frameTimes;
    times.push(now);
    while (times.length > 0 && now - times[0] > 2000) times.shift();
    if (times.length > 1) {
      const span = (times[times.length - 1] - times[0]) / 1000;
      state.screen.fps = span > 0 ? Math.max(1, Math.round(((times.length - 1) / span) * 10) / 10) : 1;
    } else {
      state.screen.fps = 1;
    }
    if (previous && previous !== image && typeof Images.Release === "function") {
      try {
        Images.Release(previous);
      } catch {
        // ignore
      }
    }
    redraw();
  }

  /** @param {any} status */
  function handleCaptureStatus(status) {
    if (state.disposed || !status) return;
    if (status.state === "stopped") {
      if (!state.screen.targetSerial) return;
      state.screen.status = "stopped";
      state.screen.detail = "";
      redraw();
      return;
    }
    state.screen.status = status.state || "connecting";
    if (status.mode) state.screen.mode = status.mode;
    if (status.state === "live") state.screen.detail = "";
    else if (status.detail) state.screen.detail = status.detail;
    redraw();
  }

  function ensureCapture() {
    if (state.capture) return state.capture;
    state.capture = createCapture({
      Process: env.Process,
      tools,
      onFrame: handleFrame,
      onStatus: handleCaptureStatus,
    });
    return state.capture;
  }

  /**
   * @param {any} dev
   */
  function startCaptureFor(dev) {
    if (!dev || !dev.running || !dev.serial) return;
    const capture = ensureCapture();
    if (state.screen.targetSerial === dev.serial && state.screen.targetKind === dev.kind) return;
    const previousTarget = state.screen.targetSerial;
    // Clear the target first so the capture's "stopped" event is ignored.
    state.screen.targetSerial = "";
    state.screen.targetKind = "";
    if (previousTarget) capture.stop();
    releaseScreenImage();
    state.screen.targetSerial = dev.serial;
    state.screen.targetKind = dev.kind;
    state.screen.status = "connecting";
    state.screen.mode = dev.kind === "waydroid" ? "poll" : "stream";
    state.screen.detail = "";
    state.screen.fps = 0;
    state.screen.frameTimes = [];
    capture.start({ serial: dev.serial, kind: dev.kind, name: dev.name });
    redraw();
  }

  function stopCapture() {
    const had = !!(state.screen.targetSerial || state.screen.targetKind);
    state.screen.targetSerial = "";
    state.screen.targetKind = "";
    state.screen.mode = "";
    state.screen.status = "stopped";
    state.screen.detail = "";
    state.screen.fps = 0;
    state.screen.frameTimes = [];
    if (state.capture) {
      try {
        state.capture.stop();
      } catch {
        // ignore
      }
    }
    releaseScreenImage();
    if (had) redraw();
  }

  function previewVisible() {
    return state.lastPanelAt > 0 && Date.now() - state.lastPanelAt <= 8000;
  }

  function syncCapture() {
    const visible = previewVisible();
    const dev = selectedDevice();
    if (!visible || !dev || !dev.running || !dev.serial) {
      if (state.screen.targetSerial) stopCapture();
      return;
    }
    if (state.screen.targetSerial === dev.serial && state.screen.targetKind === dev.kind) return;
    startCaptureFor(dev);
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

        const snapshot = buildSnapshot({
          now: Date.now(),
          adbDevices: adbDevs,
          adbError,
          avdNames,
          avdError,
          avdBySerial,
          waydroid: waydroidInfo,
          waydroidError,
        });
        const signature = signatureOf(snapshot);
        const changedSnapshot = signature !== state.snapshotSig;
        state.snapshot = snapshot;
        state.snapshotSig = signature;
        state.devicesStatus = "ready";
        state.devicesError = adbError;
        state.lastRefreshAt = Date.now();
        if (!quiet || changedSnapshot) {
          redraw();
        }
        syncCapture();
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

  // --- Background visibility, polling and preview sync ------------------------------------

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
          // Heartbeat keeps the panel render (and its lastPanelAt) fresh while visible.
          redraw();
        }
        if (panelActive || menuActive) {
          if (!state.refreshing && now - state.lastRefreshAt > 3500) {
            void refreshDevices({ quiet: !!state.snapshot });
          }
        }
        syncCapture();
      }
    };
    if (typeof task !== "undefined" && task && typeof task.spawn === "function") task.spawn(loop);
    else void loop();
  }

  // --- User actions ------------------------------------------------------------------------

  /** @param {string} id */
  function selectDevice(id) {
    if (typeof id !== "string" || !id) return;
    state.selectedId = id;
    writeSelection({ deviceId: id });
    state.action.error = "";
    state.action.message = "";
    syncCapture();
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
    if (!state.refreshing) void refreshDevices({ quiet: !!state.snapshot });
    void loadApks(state.directory, true);
  }

  function onPanelClose() {
    state.lastPanelAt = 0;
    stopCapture();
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
        syncCapture();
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
        syncCapture();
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
  async function installViaPrompt(options) {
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
      Toast.Error(t("toast.error.title"), t("toast.invalidSerial"));
      return;
    }
    const prompt = buildInstallPrompt({ apk, device: dev, language: promptLanguage() });
    state.action.busy = true;
    state.action.error = "";
    state.action.message = "";
    redraw();
    try {
      let session = null;
      try {
        session = Sessions && typeof Sessions.Routed === "function" ? Sessions.Routed() : null;
      } catch {
        session = null;
      }
      let failureDetail = "";
      if (session && session.id && Server && typeof Server.RequestAsync === "function") {
        const sessionId =
          typeof Server.EncodeUri === "function" ? Server.EncodeUri(session.id) : encodeURIComponent(session.id);
        try {
          const res = await Server.RequestAsync("POST", "/api/session/" + sessionId + "/prompt", { text: prompt });
          if (res && res.ok) {
            const message = t("toast.sent.desc", { apk: apk.name, device: dev.name });
            state.action.message = message;
            Toast.Success(t("toast.sent.title"), message);
            if (opts.closePopover && Popover && typeof Popover.Close === "function") {
              try {
                Popover.Close();
              } catch {
                // ignore
              }
            }
            return;
          }
          failureDetail = "";
          if (res) {
            if (typeof res.error === "string" && res.error) failureDetail = res.error;
            else if (res.json && typeof res.json === "object") {
              failureDetail = String(res.json.message || res.json.error || "");
            } else if (typeof res.text === "string") failureDetail = res.text;
            if (!failureDetail) failureDetail = t("toast.httpError", { status: res.status || 0 });
          } else {
            failureDetail = t("toast.httpError", { status: 0 });
          }
        } catch (err) {
          failureDetail = String(err && err.message ? err.message : err);
        }
      }
      const hasComposer = !!(Composer && typeof Composer.Active === "function" && Composer.Active() && Composer.SetText);
      if (hasComposer) {
        Composer.SetText(prompt);
        if (typeof Composer.Focus === "function") Composer.Focus();
        const message = failureDetail
          ? t("toast.fallbackComposerDetail", { detail: failureDetail.slice(0, 160) })
          : t("toast.composer.desc");
        state.action.message = message;
        if (failureDetail) Toast.Error(t("toast.error.title"), message);
        else Toast.Info(t("toast.composer.title"), message);
        if (opts.closePopover && Popover && typeof Popover.Close === "function") {
          try {
            Popover.Close();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (failureDetail) {
        state.action.error = failureDetail.slice(0, 300);
        Toast.Error(t("toast.error.title"), state.action.error);
      } else {
        Toast.Error(t("toast.noSession.title"), t("toast.noSession.desc"));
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
    stopCapture();
    releaseScreenImage();
    state.snapshot = null;
  }

  startBackground();

  return {
    state,
    selectedDevice,
    selectedApk,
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
    installViaPrompt,
    copyPrompt,
    dispose,
  };
}

module.exports = { createState };
