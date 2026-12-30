"use strict";

// Smoke test: loads init.js with mocked host services/@opencode modules, renders
// the panel and pill popover, and checks direct APK installation.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "locales", "en.json"), "utf8"));

function translate(key, vars) {
  let value = typeof EN[key] === "string" ? EN[key] : key;
  if (vars && typeof vars === "object") {
    value = value.replace(/\{\{(\w+)\}\}/g, (_, name) => (vars[name] === undefined ? "" : String(vars[name])));
  }
  return value;
}

function createSignal() {
  let version = 0;
  const callbacks = new Set();
  return {
    Fire(...args) {
      version += 1;
      for (const cb of Array.from(callbacks)) cb(...args);
    },
    Version() {
      return version;
    },
    Connect(cb) {
      callbacks.add(cb);
      return {
        Disconnect() {
          callbacks.delete(cb);
        },
      };
    },
  };
}

function createStore(initial) {
  const state = { value: initial, version: 0 };
  const changed = createSignal();
  return {
    Get() {
      return state.value;
    },
    Set(value) {
      state.value = value;
      state.version += 1;
      changed.Fire(value);
    },
    Version() {
      return state.version;
    },
    Changed: changed,
  };
}

function collectTexts(node, out) {
  if (Array.isArray(node)) {
    for (const item of node) collectTexts(item, out);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  if (node.kind === "text" && node.args && typeof node.args[0] === "string") out.push(node.args[0]);
  if (node.args) {
    for (const arg of node.args) collectTexts(arg, out);
  }
  return out;
}

function findNodes(node, predicate, out) {
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, predicate, out);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  if (node.kind && node.args) {
    if (predicate(node)) out.push(node);
    for (const arg of node.args) findNodes(arg, predicate, out);
  }
  return out;
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makePng(width, height) {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.set([0, 0, 0, 13], 8);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  out[16] = (width >>> 24) & 255;
  out[17] = (width >>> 16) & 255;
  out[18] = (width >>> 8) & 255;
  out[19] = width & 255;
  out[20] = (height >>> 24) & 255;
  out[21] = (height >>> 16) & 255;
  out[22] = (height >>> 8) & 255;
  out[23] = height & 255;
  return out;
}

function createEditorMock(initial) {
  let text = String(initial || "");
  let version = 0;
  return {
    Text: () => text,
    SetText(value) {
      text = String(value);
      version += 1;
    },
    Version: () => version,
    Focus() {},
    Blur() {},
    SelectAll() {},
    Focused: () => false,
    Insert(value) {
      text += String(value);
      version += 1;
    },
    Undo() {},
    Redo() {},
    Changed: createSignal(),
    Submitted: createSignal(),
    FocusChanged: createSignal(),
    KeyPressed: createSignal(),
  };
}

test("plugin registers panel, composer pill, titlebar, commands and installs the APK directly", async (t) => {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
  const tomlText = fs.readFileSync(path.join(__dirname, "..", "plugin.toml"), "utf8");
  const tomlVersion = /^version\s*=\s*"([^"]+)"/m.exec(tomlText);
  assert.equal(pkgVersion, tomlVersion && tomlVersion[1]);
  const bundle = fs.readFileSync(path.join(__dirname, "..", "init.js"), "utf8");
  assert.ok(bundle.includes("const __OPENCODE_PLUGIN_VERSION__ = " + JSON.stringify(pkgVersion)));

  const registered = { panels: [], pills: [], commands: [], titlebar: [], menu: [], settings: [] };
  const toasts = [];
  const requestAsyncCalls = [];
  const composer = { setText: null, focused: 0 };
  const disposing = createSignal();

  // Simulated 15 ms host frame wait, regardless of requested seconds, so tests run fast.
  globalThis.task = {
    spawn(fn) {
      Promise.resolve()
        .then(fn)
        .catch(() => {});
      return {};
    },
    wait() {
      return new Promise((resolve) => setTimeout(resolve, 15));
    },
    delay(_seconds, fn) {
      return setTimeout(fn, 10);
    },
    cancel(handle) {
      clearTimeout(handle);
    },
  };

  const ui = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "hex") return (value) => value;
        if (typeof prop !== "string") return undefined;
        return (...args) => ({ kind: prop, args });
      },
    }
  );

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "@opencode/plugin") {
      return {
        defineWindow(setup) {
          return { setup };
        },
      };
    }
    if (request === "@opencode/ui") return ui;
    return originalLoad.apply(this, arguments);
  };

  const ADB_TEXT = [
    "List of devices attached",
    "192.168.240.112:5555   device product:lineage_waydroid_x86_64 model:WayDroid_x86_64_Device device:waydroid_x86_64 transport_id:4",
    "adb-ABC123-XYZ._adb-tls-connect._tcp device product:serenity_p_id model:25028PC03G device:serenity transport_id:1",
    "192.168.1.8:40001    device product:shiba model:Pixel_8 device:shiba transport_id:5",
    "emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:2",
  ].join("\n");

  const PROBE_STDOUT = [
    "HOME\t/home/tester",
    "TOOL_adb\t/usr/bin/adb",
    "TOOL_emulator\t/home/tester/Android/Sdk/emulator/emulator",
    "TOOL_wd\t/home/tester/.local/bin/wd",
    "TOOL_waydroid\t/usr/bin/waydroid",
    "TOOL_find\t/usr/bin/find",
    "TOOL_sh\t/bin/sh",
    "TOOL_aapt\t/usr/bin/aapt",
  ].join("\n");

  const PNG_BYTES = makePng(1080, 2400);
  const disconnectedSerials = new Set();
  const wirelessSerials = ["adb-ABC123-XYZ._adb-tls-connect._tcp", "192.168.1.8:40001"];
  const fakeProcess = {
    calls: [],
    async RunAsync(spec) {
      fakeProcess.calls.push(spec);
      if (spec.program === "/bin/sh") {
        if (spec.args[0] === "-c" && spec.args[2] === "sh" && typeof spec.args[3] === "string") {
          return {
            ok: true,
            code: 0,
            stdout: spec.args[3] === "/tmp/plain" ? "OTHER\n" : "MOBILE\tandroid-gradle\n",
            stderr: "",
            timedOut: false,
          };
        }
        return { ok: true, code: 0, stdout: PROBE_STDOUT, stderr: "", timedOut: false };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "devices") {
        const stdout = ADB_TEXT.split("\n")
          .filter((line) => !disconnectedSerials.has(line.trim().split(/\s+/)[0]))
          .join("\n");
        return { ok: true, code: 0, stdout, stderr: "", timedOut: false };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "pair") {
        return {
          ok: true,
          code: 0,
          stdout: "Successfully paired to " + spec.args[1] + " [guid=adb-ABC-123]",
          stderr: "",
          timedOut: false,
        };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "mdns") {
        return {
          ok: true,
          code: 0,
          stdout:
            "List of discovered mdns services\n" +
            "adb-ABC-123._adb-tls-connect._tcp.\tadb-ABC-123._adb-tls-connect._tcp.\t192.168.1.8:40001",
          stderr: "",
          timedOut: false,
        };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "disconnect") {
        if (spec.args[1]) disconnectedSerials.add(spec.args[1]);
        else for (const serial of wirelessSerials) disconnectedSerials.add(serial);
        return {
          ok: true,
          code: 0,
          stdout: spec.args[1] ? "disconnected " + spec.args[1] : "disconnected everything",
          stderr: "",
          timedOut: false,
        };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "connect") {
        disconnectedSerials.delete(spec.args[1]);
        return { ok: true, code: 0, stdout: "connected to " + spec.args[1], stderr: "", timedOut: false };
      }
      if (spec.program.endsWith("/emulator/emulator") && spec.args[0] === "-list-avds") {
        return { ok: true, code: 0, stdout: "Medium_Phone\nPixel_6_API36\n", stderr: "", timedOut: false };
      }
      if (spec.program === "/usr/bin/adb" && spec.args[0] === "-s" && spec.args[2] === "emu") {
        return { ok: true, code: 0, stdout: spec.args[3] === "avd" && spec.args[4] === "name" ? "Pixel_6_API36\n" : "", stderr: "" };
      }
      if (spec.program === "/home/tester/.local/bin/wd" && spec.args.includes("waydroid") && spec.args.includes("status")) {
        return {
          ok: true,
          code: 0,
          stdout: "Session:\tRUNNING\nContainer:\tRUNNING\nVendor type:\tMAINLINE\nIP address:\t192.168.240.112",
          stderr: "",
        };
      }
      const joinedArgs = spec.args.join(" ");
      if (joinedArgs.includes("screencap")) {
        return { ok: true, code: 0, stdout: "", stderr: "", stdoutBytes: PNG_BYTES, timedOut: false };
      }
      if (/\binput\b/.test(joinedArgs)) {
        return { ok: true, code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (joinedArgs.includes(" install -r -t ")) {
        return { ok: true, code: 0, stdout: "Success\n", stderr: "", timedOut: false };
      }
      if (spec.program === "/usr/bin/aapt" && spec.args[0] === "dump") {
        return {
          ok: true,
          code: 0,
          stdout:
            "package: name='com.example.demo' versionCode='1' versionName='1.0'\n" +
            "launchable-activity: name='com.example.demo.MainActivity'  label='' icon=''\n",
          stderr: "",
          timedOut: false,
        };
      }
      if (joinedArgs.includes("am start -n")) {
        return { ok: true, code: 0, stdout: "Starting: Intent { }\n", stderr: "", timedOut: false };
      }
      if (joinedArgs.includes("monkey -p")) {
        return { ok: true, code: 0, stdout: "Events injected: 1\n", stderr: "", timedOut: false };
      }
      if (spec.program === "/usr/bin/find") {
        return {
          ok: true,
          code: 0,
          stdout: [
            "1700000500\t2400\t/tmp/work/app/build/outputs/apk/debug/app-debug.apk",
            "1700000000\t1200\t/tmp/work/app/build/outputs/apk/release/app-release.apk",
          ].join("\n"),
          stderr: "",
        };
      }
      // Anything else: fail quickly so the poll loop backs off.
      return { ok: false, code: 1, stdout: "", stderr: "fake failure", stdoutBytes: new Uint8Array(0), timedOut: false };
    },
    Spawn() {
      return {
        Kill() {},
        Running() {
          return true;
        },
        WaitAsync() {
          return new Promise(() => {});
        },
        Exited: createSignal(),
        OutputBytes: createSignal(),
      };
    },
  };

  const imageCalls = { created: [], updated: [], released: [], fromEncoded: 0 };
  let nextImageId = 1;
  const images = {
    CreateSurface(width, height) {
      const id = "img-" + nextImageId;
      nextImageId += 1;
      imageCalls.created.push({ id, width, height });
      return id;
    },
    async UpdateEncodedAsync(id, bytes) {
      imageCalls.updated.push({ id, length: bytes.length });
      return true;
    },
    FromEncoded() {
      imageCalls.fromEncoded += 1;
      const id = "fallback-" + nextImageId;
      nextImageId += 1;
      return id;
    },
    Release(id) {
      imageCalls.released.push(id);
    },
    State() {
      return { state: "ready" };
    },
  };

  const editors = [];

  const services = {
    I18n: { T: translate, Locale: () => ({ id: "en" }) },
    Server: {
      async RequestAsync(method, url, body) {
        requestAsyncCalls.push({ method, url, body });
        return { ok: true, status: 200, json: {}, text: "" };
      },
      EncodeUri(value) {
        return encodeURIComponent(value);
      },
    },
    Sessions: {
      Routed: () => ({ id: "ses_test", directory: "/tmp/work" }),
    },
    Store: {
      Value(name, initial) {
        return createStore(initial);
      },
      SessionValue(name, initial) {
        return createStore(initial);
      },
    },
    Toast: {
      Info(title, description) {
        toasts.push({ kind: "info", title, description });
      },
      Success(title, description) {
        toasts.push({ kind: "success", title, description });
      },
      Error(title, description) {
        toasts.push({ kind: "error", title, description });
      },
      Show(spec) {
        toasts.push({ kind: "show", spec });
      },
    },
    Dialog: {
      async ConfirmAsync() {
        return true;
      },
      Open() {},
      Close() {},
    },
    Layout: {
      PanelState() {
        return "visible";
      },
      TogglePanel() {},
      OpenPanel() {},
      ClosePanel() {},
      OpenSettings() {},
      OpenDraft() {},
    },
    App: { Locale: () => "en" },
    System: { CopyText() {} },
    Composer: {
      Active: () => true,
      SetText(value) {
        composer.setText = value;
      },
      Focus() {
        composer.focused += 1;
      },
    },
    Popover: {
      Close() {},
    },
    Images: images,
    Process: fakeProcess,
  };

  const ctx = {
    id: "device-installer",
    options: {},
    Disposing: disposing,
    GetService(name) {
      if (name in services) return services[name];
      throw new Error("Unknown service " + name);
    },
    CreateSignal: createSignal,
    CreateEditor(initial) {
      const editor = createEditorMock(initial);
      editors.push(editor);
      return editor;
    },
    AddPanel(spec) {
      registered.panels.push(spec);
      return { Withdraw() {} };
    },
    AddComposerPill(spec) {
      registered.pills.push(spec);
      return { Withdraw() {} };
    },
    AddCommand(spec) {
      registered.commands.push(spec);
      return { Withdraw() {} };
    },
    AddTitlebarItem(spec) {
      registered.titlebar.push(spec);
      return { Withdraw() {} };
    },
    AddMenuItem(spec) {
      registered.menu.push(spec);
      return { Withdraw() {} };
    },
    AddSettingsPage(spec) {
      registered.settings.push(spec);
      return { Withdraw() {} };
    },
  };

  const plugin = require("../init.js");
  Module._load = originalLoad;
  t.after(() => {
    disposing.Fire();
    delete globalThis.task;
  });

  assert.equal(typeof plugin.setup, "function");
  plugin.setup(ctx);

  assert.equal(registered.panels.length, 1);
  assert.equal(registered.panels[0].id, "main");
  assert.equal(registered.panels[0].icon, "device");
  assert.equal(registered.pills.length, 1);
  assert.equal(registered.pills[0].id, "install");
  assert.equal(registered.titlebar.length, 1);
  assert.deepEqual(registered.commands.map((c) => c.id).sort(), ["install", "open"]);
  assert.equal(registered.menu.length, 1);
  assert.equal(registered.menu[0].menu, "session.panel");
  assert.equal(registered.settings.length, 1);
  assert.equal(registered.settings[0].id, "settings");
  assert.deepEqual(registered.settings[0].entries.map((entry) => entry.id), ["titlebar-item", "composer-pill"]);

  const view = {
    Memo(_key, _version, build) {
      return build();
    },
    Handler(fn) {
      return fn;
    },
  };
  const props = { sessionId: "ses_test", directory: "/tmp/work", width: 440, height: 760, active: true };

  // First render starts discovery; wait for the background refresh and first capture frame to land.
  registered.panels[0].render(view, props);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const panelTree = registered.panels[0].render(view, props);
  const panelTexts = collectTexts(panelTree, []);
  assert.ok(panelTexts.includes("Phones"), "phone group missing: " + JSON.stringify(panelTexts.slice(0, 20)));
  assert.ok(panelTexts.includes("Android Emulator (AVD)"));
  assert.ok(panelTexts.includes("Waydroid"));
  assert.ok(panelTexts.includes("25028PC03G"), "wireless phone missing");
  assert.ok(panelTexts.includes("Pixel_6_API36"), "running AVD missing");
  assert.ok(panelTexts.includes("Medium_Phone"), "stopped AVD missing");
  assert.ok(panelTexts.includes("APK in workspace"));
  assert.ok(panelTexts.includes("app-debug.apk"));
  assert.ok(panelTexts.includes("v" + pkgVersion), "plugin version missing from panel");

  // Pill is hidden until workspace detection proves the folder is a mobile app project.
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" }), null);
  await new Promise((resolve) => setTimeout(resolve, 30));

  // Pill label uses the selected default target (running Waydroid).
  const pillView = registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" });
  assert.equal(pillView.label, "Install → Waydroid");
  assert.equal(pillView.icon, "waydroid");

  // Settings page toggles the titlebar item and the composer pill independently.
  let settingsTree = registered.settings[0].render(view, {});
  const settingsRows = findNodes(settingsTree, (n) => n.kind === "settingsRow", []);
  assert.deepEqual(settingsRows.map((row) => row.args[0].id), ["titlebar-item", "composer-pill"]);
  let titlebarSwitch = findNodes(settingsTree, (n) => n.kind === "switch" && n.args[0] && n.args[0].key === "titlebar-item-toggle", [])[0];
  let composerSwitch = findNodes(settingsTree, (n) => n.kind === "switch" && n.args[0] && n.args[0].key === "composer-pill-toggle", [])[0];
  assert.equal(titlebarSwitch.args[0].checked, true);
  assert.equal(composerSwitch.args[0].checked, true);
  assert.ok(registered.titlebar[0].show());

  titlebarSwitch.args[0].onChange({ checked: false });
  assert.equal(registered.titlebar[0].show(), null);
  assert.ok(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" }));
  settingsTree = registered.settings[0].render(view, {});
  titlebarSwitch = findNodes(settingsTree, (n) => n.kind === "switch" && n.args[0] && n.args[0].key === "titlebar-item-toggle", [])[0];
  composerSwitch = findNodes(settingsTree, (n) => n.kind === "switch" && n.args[0] && n.args[0].key === "composer-pill-toggle", [])[0];
  assert.equal(titlebarSwitch.args[0].checked, false);
  titlebarSwitch.args[0].onChange({ checked: true });
  assert.ok(registered.titlebar[0].show());

  composerSwitch.args[0].onChange({ checked: false });
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" }), null);
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/plain" }), null);
  composerSwitch = findNodes(registered.settings[0].render(view, {}), (n) => n.kind === "switch" && n.args[0] && n.args[0].key === "composer-pill-toggle", [])[0];
  assert.equal(composerSwitch.args[0].checked, false);
  composerSwitch.args[0].onChange({ checked: true });
  assert.ok(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" }));

  // Non-mobile workspaces keep the pill hidden, including a missing directory prop.
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/plain" }), null);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/plain" }), null);
  assert.equal(registered.pills[0].show({ sessionId: "ses_test", directory: "" }), null);

  // Pill popover renders targets, APK and an enabled send button.
  const menuTree = registered.pills[0].renderMenu(view, props);
  const menuTexts = collectTexts(menuTree, []);
  assert.ok(menuTexts.includes("Install APK"));
  assert.ok(menuTexts.includes("Waydroid"));
  assert.ok(menuTexts.includes("APK: app-debug.apk"));
  const menuSend = findNodes(menuTree, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "pill-send", []);
  assert.equal(menuSend.length, 1);
  assert.equal(menuSend[0].args[0].disabled, false);

  // Click panel primary button -> install the APK directly through wd (no session prompt).
  const installButtons = findNodes(panelTree, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "install-apk", []);
  assert.equal(installButtons.length, 1);
  assert.equal(installButtons[0].args[0].disabled, false);
  assert.equal(installButtons[0].args[0].text, "Install APK");
  await installButtons[0].args[0].onPress({});
  assert.equal(requestAsyncCalls.length, 0);
  const installCall = fakeProcess.calls.find((c) => c.args.join(" ").includes(" install -r -t "));
  assert.ok(installCall, "adb install was not invoked");
  assert.ok(installCall.program.endsWith("/wd"));
  assert.equal(installCall.args[0], "--timeout");
  assert.equal(installCall.args[1], "60");
  assert.match(
    installCall.args.join(" "),
    /exec 9>&-; exec \/usr\/bin\/timeout -k 1 300 \/usr\/bin\/adb -s 192\.168\.240\.112:5555 install -r -t \/tmp\/work\/app\/build\/outputs\/apk\/debug\/app-debug\.apk/
  );
  const badgingCall = fakeProcess.calls.find((c) => c.program === "/usr/bin/aapt" && c.args[0] === "dump");
  assert.ok(badgingCall, "aapt badging was not invoked");
  const launchCall = fakeProcess.calls.find((c) => c.args.join(" ").includes("am start -n"));
  assert.ok(launchCall, "app launch was not invoked");
  assert.ok(launchCall.program.endsWith("/wd"));
  assert.match(
    launchCall.args.join(" "),
    /shell am start -n com\.example\.demo\/com\.example\.demo\.MainActivity/
  );
  assert.ok(toasts.some((item) => item.kind === "success"));
  assert.equal(composer.setText, null);

  // Selecting a phone row updates the selection in the store (not persisted in this mock view yet).
  const phoneRow = findNodes(panelTree, (n) => n.kind === "row" && n.args[0] && n.args[0].key === "device-serial:adb-ABC123-XYZ._adb-tls-connect._tcp", []);
  assert.equal(phoneRow.length, 1);
  phoneRow[0].args[0].onPress({});
  const pillAfter = registered.pills[0].show({ sessionId: "ses_test", directory: "/tmp/work" });
  assert.equal(pillAfter.label, "Install → 25028PC03G");
  assert.equal(pillAfter.icon, "device");

  // Copy prompt action uses System.CopyText (smoke: no throw).
  const copyButtons = findNodes(panelTree, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "copy-prompt", []);
  assert.equal(copyButtons.length, 1);

  // Wireless ADB: invalid input stays local, valid pair discovers connect address, connect fills status.
  assert.ok(panelTexts.includes("Wireless ADB"));
  assert.ok(editors.length >= 4, "expected screen + wireless editors");
  const pairAddressField = findNodes(
    panelTree,
    (n) => n.kind === "field" && n.args[0] && n.args[0].key === "wifi-pair-address-panel",
    []
  );
  assert.equal(pairAddressField.length, 1);
  const pairButtons = findNodes(
    panelTree,
    (n) => n.kind === "button" && n.args[0] && n.args[0].key === "wifi-pair-panel",
    []
  );
  assert.equal(pairButtons.length, 1);
  editors[1].SetText("not-an-address");
  editors[2].SetText("123456");
  await pairButtons[0].args[0].onPress({});
  assert.equal(fakeProcess.calls.some((c) => c.args[0] === "pair"), false);
  let afterPair = registered.panels[0].render(view, props);
  assert.ok(collectTexts(afterPair, []).some((text) => text.includes("valid IP:port")));

  editors[1].SetText("192.168.1.8:37123");
  editors[2].SetText("123 456");
  await pairButtons[0].args[0].onPress({});
  const pairCall = fakeProcess.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "pair");
  assert.ok(pairCall, "adb pair was not invoked");
  assert.deepEqual(pairCall.args, ["pair", "192.168.1.8:37123", "123456"]);
  assert.equal(editors[2].Text(), "");
  assert.equal(editors[3].Text(), "192.168.1.8:40001");
  const mdnsCall = fakeProcess.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "mdns");
  assert.deepEqual(mdnsCall.args, ["mdns", "services"]);
  afterPair = registered.panels[0].render(view, props);
  assert.ok(collectTexts(afterPair, []).some((text) => text.includes("Paired successfully")));

  const connectButtons = findNodes(
    afterPair,
    (n) => n.kind === "button" && n.args[0] && n.args[0].key === "wifi-connect-panel",
    []
  );
  assert.equal(connectButtons.length, 1);
  await connectButtons[0].args[0].onPress({});
  const connectCall = fakeProcess.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "connect");
  assert.ok(connectCall, "adb connect was not invoked");
  assert.deepEqual(connectCall.args, ["connect", "192.168.1.8:40001"]);
  const afterConnect = registered.panels[0].render(view, props);
  assert.ok(collectTexts(afterConnect, []).some((text) => text.includes("Connected to 192.168.1.8:40001")));

  // Disconnect lives on each wireless phone row, not in the Wireless ADB form.
  assert.equal(
    findNodes(afterConnect, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "wifi-disconnect-panel", []).length,
    0
  );
  const disconnectIp = findNodes(
    afterConnect,
    (n) => n.kind === "button" && n.args[0] && n.args[0].key === "disconnect-serial:192.168.1.8:40001",
    []
  );
  assert.equal(disconnectIp.length, 1);
  await disconnectIp[0].args[0].onPress({});
  const disconnectCall = fakeProcess.calls.find((c) => c.program === "/usr/bin/adb" && c.args[0] === "disconnect");
  assert.ok(disconnectCall, "adb disconnect was not invoked");
  assert.deepEqual(disconnectCall.args, ["disconnect", "192.168.1.8:40001"]);
  assert.ok(toasts.some((item) => item.kind === "success" && item.title === "ADB disconnected"));

  // The disconnected phone stays visible as Disconnected with a Connect button.
  let afterDisconnect = registered.panels[0].render(view, props);
  let afterDisconnectTexts = collectTexts(afterDisconnect, []);
  assert.ok(afterDisconnectTexts.includes("Disconnected"));
  assert.ok(collectTexts(afterConnect, []).includes("Ready"));
  const reconnectButtons = findNodes(
    afterDisconnect,
    (n) => n.kind === "button" && n.args[0] && n.args[0].key === "connect-serial:192.168.1.8:40001",
    []
  );
  assert.equal(reconnectButtons.length, 1);
  assert.equal(
    findNodes(afterDisconnect, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "disconnect-serial:192.168.1.8:40001", []).length,
    0
  );
  await reconnectButtons[0].args[0].onPress({});
  const reconnectCall = fakeProcess.calls.filter((c) => c.program === "/usr/bin/adb" && c.args[0] === "connect").at(-1);
  assert.deepEqual(reconnectCall.args, ["connect", "192.168.1.8:40001"]);
  const afterReconnect = registered.panels[0].render(view, props);
  assert.equal(
    findNodes(afterReconnect, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "connect-serial:192.168.1.8:40001", []).length,
    0
  );
  assert.ok(collectTexts(afterReconnect, []).includes("Ready"));

  const disconnectMdns = findNodes(
    afterReconnect,
    (n) => n.kind === "button" && n.args[0] && n.args[0].key === "disconnect-serial:adb-ABC123-XYZ._adb-tls-connect._tcp",
    []
  );
  assert.equal(disconnectMdns.length, 1);
  await disconnectMdns[0].args[0].onPress({});
  const disconnectAll = fakeProcess.calls.filter((c) => c.program === "/usr/bin/adb" && c.args[0] === "disconnect").at(-1);
  assert.deepEqual(disconnectAll.args, ["disconnect"]);
  afterDisconnect = registered.panels[0].render(view, props);
  afterDisconnectTexts = collectTexts(afterDisconnect, []);
  assert.ok(afterDisconnectTexts.includes("Disconnected"));
  assert.equal(
    findNodes(afterDisconnect, (n) => n.kind === "button" && n.args[0] && n.args[0].key === "connect-serial:adb-ABC123-XYZ._adb-tls-connect._tcp", []).length,
    1
  );

  // Dispose cleanly so the background polling loop stops.
  disposing.Fire();
  await new Promise((resolve) => setTimeout(resolve, 40));
});
