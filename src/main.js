// Device Installer: OpenCode Desktop GUI plugin (contract 1.21).
// Composer pill + side panel that picks a phone, Waydroid, or Android Emulator
// and installs an APK directly on the selected device.

"use strict";

const plugin = require("@opencode/plugin");
const render = require("./render");
const { createTools } = require("./tools");
const { createState } = require("./state");

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Store = ctx.GetService("Store");
  const Toast = ctx.GetService("Toast");
  const Dialog = ctx.GetService("Dialog");
  const Layout = ctx.GetService("Layout");
  const App = ctx.GetService("App");
  const System = ctx.GetService("System");
  const Composer = ctx.GetService("Composer");
  const Popover = ctx.GetService("Popover");
  let Process = null;
  try {
    Process = ctx.GetService("Process");
  } catch {
    Process = null;
  }
  let Images = null;
  try {
    Images = ctx.GetService("Images");
  } catch {
    Images = null;
  }
  let screenTextEditor = null;
  try {
    if (ctx && typeof ctx.CreateEditor === "function") screenTextEditor = ctx.CreateEditor("");
  } catch {
    screenTextEditor = null;
  }

  const changed = ctx.CreateSignal();
  const t = (key, vars) => I18n.T(key, vars);

  /** @type {any} */
  const env = {
    ctx,
    I18n,
    Server,
    Sessions,
    Process,
    Store,
    Toast,
    Dialog,
    Layout,
    App,
    System,
    Composer,
    Popover,
    Images,
    screenTextEditor,
    changed,
    tools: createTools(Process),
    state: null,
  };
  env.state = createState(env);

  if (ctx.Disposing && typeof ctx.Disposing.Connect === "function") {
    ctx.Disposing.Connect(() => {
      try {
        env.state.dispose();
      } catch {
        // ignore
      }
    });
  }

  function routedSessionId() {
    try {
      const session = Sessions.Routed();
      return session && typeof session.id === "string" ? session.id : "";
    } catch {
      return "";
    }
  }

  function togglePanel() {
    const sessionId = routedSessionId();
    try {
      if (sessionId) Layout.TogglePanel("main", { sessionId });
      else Layout.TogglePanel("main");
    } catch {
      try {
        if (sessionId) Layout.OpenPanel("main", { sessionId });
        else Layout.OpenPanel("main");
      } catch {
        // ignore
      }
    }
  }

  // --- Panel -----------------------------------------------------------------------------

  ctx.AddPanel({
    id: "main",
    title: t("panel.title"),
    description: t("panel.description"),
    icon: "device",
    launcher: false,
    order: 27,
    width: 440,
    mobile: {
      title: t("panel.title"),
      order: 27,
      kind: "menu",
      icon: "device",
      cached: true,
    },
    tabTitle(sessionId) {
      changed.Version();
      render.localeVersion(I18n);
      const dev = env.state.selectedDevice();
      return dev && dev.name ? dev.name : t("panel.title");
    },
    onFocus(props) {
      env.state.onPanelFocus(props && props.directory);
    },
    onClose() {
      env.state.onPanelClose();
    },
    render(view, props) {
      const directory = props && props.directory ? props.directory : "";
      env.state.notePanel(directory);
      const version = [
        render.RENDER_REVISION,
        changed.Version(),
        directory,
        props && props.width ? props.width : "",
        render.localeVersion(I18n),
        env.state.wirelessVersion(),
        screenTextEditor && typeof screenTextEditor.Version === "function" ? screenTextEditor.Version() : "",
      ].join("|");
      return view.Memo("device-installer-panel", version, () => render.renderPanel(env, view, props));
    },
  });

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "device-installer-panel",
    title: t("panel.title"),
    description: t("panel.description"),
    icon: "device",
    order: 27,
    keybind: "device-installer.open",
    opened: (sessionId) => {
      try {
        return Layout.PanelState("main", sessionId) !== "closed";
      } catch {
        return false;
      }
    },
    run(sessionId) {
      const id = typeof sessionId === "string" && sessionId ? sessionId : routedSessionId();
      try {
        if (id) Layout.OpenPanel("main", { sessionId: id });
        else Layout.OpenPanel("main");
      } catch {
        // ignore
      }
    },
  });

  // --- Settings page ---------------------------------------------------------------------

  if (typeof ctx.AddSettingsPage === "function") {
    ctx.AddSettingsPage({
      id: "settings",
      title: t("settings.title"),
      description: t("settings.description"),
      icon: "device",
      entries: [
        {
          id: "titlebar-item",
          title: t("settings.titlebar.title"),
          description: t("settings.titlebar.description"),
          keywords: "titlebar item pill show hide toggle rune",
        },
        {
          id: "composer-pill",
          title: t("settings.composer.title"),
          description: t("settings.composer.description"),
          keywords: "composer pill install apk show hide toggle",
        },
      ],
      render(view) {
        const version = [
          render.RENDER_REVISION,
          changed.Version(),
          env.state.preferencesVersion(),
          render.localeVersion(I18n),
        ].join("|");
        return view.Memo("device-installer-settings", version, () => render.renderSettings(env, view));
      },
    });
  }

  // --- Titlebar --------------------------------------------------------------------------

  ctx.AddTitlebarItem({
    id: "devices",
    show() {
      changed.Version();
      render.localeVersion(I18n);
      if (!env.state.titlebarItemVisible()) return null;
      let visible = false;
      try {
        const id = routedSessionId();
        visible = !!id && Layout.PanelState("main", id) !== "closed";
      } catch {
        visible = false;
      }
      return {
        label: t("titlebar.label"),
        title: t("titlebar.title"),
        icon: "device",
        pressed: visible,
      };
    },
    run() {
      togglePanel();
    },
  });

  // --- Composer pill ---------------------------------------------------------------------

  ctx.AddComposerPill({
    id: "install",
    order: 40,
    show(props) {
      changed.Version();
      render.localeVersion(I18n);
      if (!env.state.composerPillVisible()) return null;
      const directory = props && typeof props.directory === "string" ? props.directory : "";
      if (!env.state.projectIsMobile(directory)) return null;
      const dev = env.state.selectedDevice();
      if (!dev) {
        return {
          label: t("pill.label"),
          icon: "device",
          title: t("pill.title"),
        };
      }
      return {
        label: t("pill.labelWith", { name: dev.name }),
        icon: render.iconForKind(dev.kind),
        tone: dev.running ? "success" : "warning",
        title: t("pill.title") + " — " + dev.name,
      };
    },
    renderMenu(view, props) {
      const directory = props && props.directory ? props.directory : "";
      env.state.noteMenu(directory);
      const version = [
        render.RENDER_REVISION,
        changed.Version(),
        directory,
        render.localeVersion(I18n),
        env.state.wirelessVersion(),
      ].join("|");
      return view.Memo("device-installer-pill-menu", version, () =>
        render.renderPillMenu(env, view, props)
      );
    },
  });

  // --- Commands --------------------------------------------------------------------------

  ctx.AddCommand({
    id: "open",
    title: t("command.open"),
    description: t("command.open.description"),
    group: t("command.group"),
    keywords: "android device devices emulator waydroid adb apk",
    order: 30,
    bind: "mod+alt+d",
    slash: { name: "devices" },
    run() {
      togglePanel();
    },
  });

  ctx.AddCommand({
    id: "install",
    title: t("command.install"),
    description: t("command.install.description"),
    group: t("command.group"),
    keywords: "android apk install adb waydroid emulator",
    order: 31,
    slash: { name: "install-apk" },
    run() {
      return env.state.installApk();
    },
  });
});
