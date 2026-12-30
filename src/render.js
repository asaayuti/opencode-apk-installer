// Panel and composer-pill popover renderers for Device Installer.

"use strict";

const ui = require("@opencode/ui");
const { PLUGIN_VERSION } = require("./version");

// Bumped when the rendered layout changes so Desktop invalidates memoized panel trees.
const RENDER_REVISION = 14;

/**
 * @param {any} I18n
 * @returns {string}
 */
function localeVersion(I18n) {
  try {
    const info = I18n && typeof I18n.Locale === "function" ? I18n.Locale() : null;
    return info && info.id ? String(info.id) : "";
  } catch {
    return "";
  }
}

/** @param {string} kind @returns {string} */
function iconForKind(kind) {
  if (kind === "waydroid") return "waydroid";
  if (kind === "emulator") return "emulator";
  return "device";
}

/** @param {number} bytes @returns {string} */
function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1048576) return Math.round((value / 1048576) * 10) / 10 + " MB";
  if (value >= 1024) return Math.round(value / 1024) + " KB";
  return Math.round(value) + " B";
}

/** @param {string} variant @returns {string} */
function variantSuffix(variant) {
  return variant ? " · " + variant : "";
}

/**
 * @param {any} env
 * @returns {(key: string, vars?: Record<string, any>) => string}
 */
function translator(env) {
  const I18n = env.I18n;
  return (key, vars) => I18n.T(key, vars);
}

/**
 * @param {string} titleKey
 * @param {any[]} devices
 * @param {string} emptyKey
 * @param {string} errorText
 * @param {boolean} compact
 * @param {any} view
 * @param {any} env
 */
function deviceGroup(titleKey, devices, emptyKey, errorText, compact, view, env) {
  const t = translator(env);
  const children = [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.text(t(titleKey), { size: 11, weight: "semibold", color: "text-weak", grow: 1 }),
      ui.text(String(devices.length), { size: 10.5, color: "text-weaker" }),
    ]),
  ];
  if (devices.length === 0) {
    if (errorText) {
      children.push(
        ui.text(t("panel.error.prefix", { detail: errorText }), {
          size: 11,
          color: "status-danger",
          wrap: true,
          selectable: true,
        })
      );
    } else {
      children.push(ui.text(t(emptyKey), { size: 11, color: "text-weaker", wrap: true }));
    }
  } else {
    for (const dev of devices) {
      children.push(deviceRow(env, view, dev, compact));
    }
    if (errorText) {
      children.push(
        ui.text(t("panel.error.prefix", { detail: errorText }), {
          size: 10.5,
          color: "text-weaker",
          wrap: true,
          selectable: true,
        })
      );
    }
  }
  return ui.col({ w: "full", gap: compact ? 5 : 6 }, children);
}

// Wireless ADB pair/connect block shared by the side panel and pill popover.
/**
 * @param {any} env
 * @param {string} text
 * @param {boolean} isError
 * @returns {any}
 */
function wirelessStatus(env, text, isError) {
  if (!text) return null;
  const t = translator(env);
  return ui.text(isError ? t("panel.error.prefix", { detail: text }) : text, {
    size: 11,
    color: isError ? "status-danger" : "status-success",
    wrap: true,
    selectable: true,
  });
}

/**
 * Inline Wireless ADB pair/connect card used by the side panel and pill popover.
 * @param {any} env
 * @param {any} view
 * @param {"panel" | "pill"} surface
 * @returns {any}
 */
function wirelessCard(env, view, surface) {
  const t = translator(env);
  const api = env.state;
  const s = api.state;
  const w = s.wifi;
  const editors = api.wirelessEditors;
  const open = surface === "pill" ? !!w.pillOpen : !!w.panelOpen;
  const pairBusy = !!w.pairing;
  const connectBusy = !!w.connecting;

  const children = [
    ui.row({ w: "full", align: "center", gap: 7 }, [
      ui.icon("connect", { size: 15, color: "icon-base" }),
      ui.text(t("panel.wifi.title"), {
        size: 12,
        weight: "semibold",
        color: "text-strong",
        grow: 1,
        truncate: true,
        noWrap: true,
      }),
      ui.button({
        key: "wifi-toggle-" + surface,
        text: open ? t("panel.wifi.hide") : t("panel.wifi.show"),
        icon: "connect",
        variant: open ? "ghost" : "neutral",
        size: "small",
        pressed: open,
        onPress: view.Handler(() => {
          env.state.toggleWireless(surface);
        }),
      }),
    ]),
  ];

  if (open) {
    children.push(
      ui.text(t("panel.wifi.help"), { size: 10.5, color: "text-weak", wrap: true }),
      ui.text(t("panel.wifi.pairHeading"), { size: 11, weight: "semibold", color: "text-weak" }),
      ui.field({
        key: "wifi-pair-address-" + surface,
        editor: editors.pairAddress,
        w: "full",
        label: t("panel.wifi.pairAddressLabel"),
        placeholder: t("panel.wifi.pairAddressPlaceholder"),
        clearable: editors.pairAddress.Text() !== "",
        dir: "ltr",
        onSubmit: view.Handler(() => {
          try {
            editors.pairCode.Focus();
          } catch {
            // focus is best-effort
          }
        }),
      }),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.field({
          key: "wifi-pair-code-" + surface,
          editor: editors.pairCode,
          grow: 1,
          minW: 0,
          label: t("panel.wifi.codeLabel"),
          placeholder: t("panel.wifi.codePlaceholder"),
          clearable: editors.pairCode.Text() !== "",
          dir: "ltr",
          onSubmit: view.Handler(() => {
            return env.state.pairWireless();
          }),
        }),
        ui.button({
          key: "wifi-pair-" + surface,
          text: pairBusy ? t("panel.wifi.pairing") : t("panel.wifi.pair"),
          icon: "connect",
          variant: "primary",
          size: "normal",
          loading: pairBusy,
          disabled: pairBusy,
          onPress: view.Handler(() => {
            return env.state.pairWireless();
          }),
        }),
      ]),
      wirelessStatus(env, w.pairMessage, false),
      wirelessStatus(env, w.pairError, true),
      ui.text(t("panel.wifi.connectHeading"), { size: 11, weight: "semibold", color: "text-weak" }),
      ui.field({
        key: "wifi-connect-address-" + surface,
        editor: editors.connectAddress,
        w: "full",
        label: t("panel.wifi.connectLabel"),
        placeholder: t("panel.wifi.connectPlaceholder"),
        clearable: editors.connectAddress.Text() !== "",
        dir: "ltr",
        onSubmit: view.Handler(() => {
          return env.state.connectWireless();
        }),
      }),
      ui.button({
        key: "wifi-connect-" + surface,
        w: "full",
        text: connectBusy ? t("panel.wifi.connecting") : t("panel.wifi.connect"),
        icon: "connect",
        variant: "primary",
        size: "normal",
        loading: connectBusy,
        disabled: connectBusy || !!w.disconnecting,
        onPress: view.Handler(() => {
          return env.state.connectWireless();
        }),
      }),
      wirelessStatus(env, w.connectMessage, false),
      wirelessStatus(env, w.connectError, true)
    );
  }

  return ui.frame(
    {
      key: "wifi-card-" + surface,
      w: "full",
      gap: 8,
      pad: 10,
      radius: 10,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    children.filter(Boolean)
  );
}

/**
 * @param {any} env
 * @param {any} dev
 * @returns {{label: string, color: string}}
 */
function deviceStateLabel(env, dev) {
  const t = translator(env);
  const s = env.state.state;
  if (dev.kind === "emulator" && !dev.running && s.startingAvd === dev.avd) {
    return { label: t("panel.state.starting"), color: "status-warning" };
  }
  if (dev.kind === "waydroid" && !dev.running && s.startingWaydroid) {
    return { label: t("panel.state.starting"), color: "status-warning" };
  }
  if (dev.kind === "waydroid" && dev.containerFrozen) {
    return { label: t("panel.state.frozen"), color: "status-warning" };
  }
  if (dev.remembered || dev.state === "disconnected") {
    return { label: t("panel.state.disconnected"), color: "status-warning" };
  }
  if (dev.running) return { label: t("panel.state.ready"), color: "status-success" };
  if (dev.state === "no-adb") return { label: t("panel.state.noAdb"), color: "status-warning" };
  if (dev.state === "unauthorized") return { label: t("panel.state.unauthorized"), color: "status-warning" };
  if (dev.state === "offline") return { label: t("panel.state.offline"), color: "status-warning" };
  if (dev.state === "stopped") return { label: t("panel.state.stopped"), color: "text-weaker" };
  return { label: dev.state || t("panel.state.offline"), color: "text-weak" };
}

/**
 * @param {any} env
 * @param {any} dev
 * @returns {string}
 */
function deviceDetail(env, dev) {
  const t = translator(env);
  if (dev.kind === "phone") {
    const parts = [t("panel.kind.phone")];
    if (dev.transport) parts.push(t("panel.transport." + dev.transport));
    if (dev.remembered && dev.endpoint) parts.push(dev.endpoint);
    else if (dev.serial) parts.push(dev.serial);
    return parts.join(" · ");
  }
  if (dev.kind === "emulator") {
    const parts = [t("panel.kind.emulator")];
    if (dev.running) parts.push(dev.serial || t("panel.state.ready"));
    else parts.push(t("panel.state.stopped"));
    return parts.join(" · ");
  }
  const parts = [t("panel.kind.waydroid")];
  if (dev.serial) parts.push(dev.serial);
  else if (dev.ip) parts.push(dev.ip);
  return parts.join(" · ");
}

/**
 * @param {any} env
 * @param {any} view
 * @param {any} dev
 * @param {boolean} compact
 * @returns {any}
 */
function deviceRow(env, view, dev, compact) {
  const t = translator(env);
  const s = env.state.state;
  const current = env.state.selectedDevice();
  const selected = !!(current && current.id === dev.id);
  const stateLabel = deviceStateLabel(env, dev);
  const remembered = !!dev.remembered;
  const canDisconnect =
    !remembered &&
    dev.kind === "phone" &&
    dev.transport === "wifi" &&
    typeof dev.serial === "string" &&
    dev.serial.length > 0;
  const wifi = s.wifi || {};
  const disconnectBusy = !!(wifi.disconnecting && wifi.disconnectId === dev.id);
  const rowConnectBusy = !!(wifi.connecting && wifi.connectId === dev.id);
  const actionsBusy = !!(wifi.connecting || wifi.disconnecting);
  const rowChildren = [
    ui.row(
      {
        key: "device-" + (compact ? "c-" : "") + dev.id,
        grow: 1,
        minW: 0,
        align: "center",
        gap: 8,
        pad: 1,
        radius: 5,
        hover: "surface-hover",
        press: "surface-press",
        role: "button",
        label: dev.name + " — " + t("panel.kind." + dev.kind) + ", " + stateLabel.label,
        onPress: view.Handler(() => {
          env.state.selectDevice(dev.id);
        }),
      },
      [
        ui.icon(iconForKind(dev.kind), { size: 16, color: selected ? "icon-base" : "icon-weak" }),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
          ui.row({ w: "full", align: "center", gap: 6 }, [
            ui.text(dev.name, {
              size: compact ? 12 : 13,
              weight: "semibold",
              color: "text-strong",
              grow: 1,
              truncate: true,
              noWrap: true,
            }),
            ui.text(stateLabel.label, { size: 10.5, color: stateLabel.color, noWrap: true }),
          ]),
          ui.text(deviceDetail(env, dev), { size: 10.5, color: "text-weak", truncate: true, noWrap: true }),
        ]),
      ]
    ),
  ];
  if (remembered && dev.kind === "phone" && dev.transport === "wifi") {
    rowChildren.push(
      ui.button({
        key: "connect-" + dev.id,
        text: rowConnectBusy ? t("panel.wifi.connecting") : t("panel.device.connect"),
        icon: "connect",
        variant: "primary",
        size: "small",
        loading: rowConnectBusy,
        disabled: actionsBusy,
        help: t("panel.device.connectHelp", { name: dev.name }),
        onPress: view.Handler(() => {
          return env.state.connectDevice(dev.id);
        }),
      })
    );
  } else if (canDisconnect) {
    rowChildren.push(
      ui.button({
        key: "disconnect-" + dev.id,
        text: disconnectBusy ? t("panel.device.disconnecting") : t("panel.device.disconnect"),
        icon: "stop",
        variant: "ghost",
        size: "small",
        loading: disconnectBusy,
        disabled: actionsBusy,
        help: t("panel.device.disconnectHelp", { name: dev.name }),
        onPress: view.Handler(() => {
          return env.state.disconnectDevice(dev.id);
        }),
      })
    );
  }
  return ui.row(
    {
      key: "device-row-" + (compact ? "c-" : "") + dev.id,
      w: "full",
      align: "center",
      gap: 4,
      pad: compact ? 5 : 6,
      radius: 7,
      fill: selected ? "surface-selected" : "surface-1",
      border: selected ? "border-base" : "border-weak",
      borderWidth: 1,
      hover: "surface-hover",
      selected,
    },
    rowChildren
  );
}

/**
 * Compact card for the selected target with its lifecycle actions (no screen preview).
 * @param {any} env
 * @param {any} view
 * @param {any} dev
 * @returns {any}
 */
function selectedDeviceCard(env, view, dev) {
  const t = translator(env);
  const s = env.state.state;
  const cardProps = {
    key: "selected-card",
    w: "full",
    gap: 8,
    pad: 10,
    radius: 10,
    fill: "surface-1",
    border: "border-weak",
    borderWidth: 1,
  };
  const header = [
    ui.icon(dev ? iconForKind(dev.kind) : "device", { size: 17, color: dev ? "icon-base" : "icon-weak" }),
    ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
      ui.text(dev ? dev.name : t("panel.selected.emptyTitle"), {
        size: 13,
        weight: "semibold",
        color: "text-strong",
        truncate: true,
        noWrap: true,
      }),
      dev
        ? ui.text(deviceDetail(env, dev), { size: 10.5, color: "text-weak", truncate: true, noWrap: true })
        : ui.text(t("panel.selected.empty"), { size: 11.5, color: "text-weak", wrap: true }),
    ]),
  ];
  const children = [ui.row({ w: "full", align: "center", gap: 8 }, header)];
  if (!dev) return ui.frame(cardProps, children);

  const actions = [];
  const notes = [];
  if (dev.kind === "emulator" && !dev.running) {
    const starting = s.startingAvd === dev.avd;
    actions.push(
      ui.button({
        key: "start-avd",
        text: starting ? t("panel.avd.starting") : t("panel.avd.start"),
        icon: "play",
        variant: "primary",
        size: "small",
        loading: starting,
        disabled: !!s.startingAvd && !starting,
        onPress: view.Handler(() => {
          void env.state.startAvd(dev.avd);
        }),
      })
    );
    notes.push(t("panel.selected.emulatorHint"));
  } else if (dev.kind === "emulator" && dev.running && dev.avd) {
    actions.push(
      ui.button({
        key: "stop-avd",
        text: t("panel.avd.stop"),
        icon: "stop",
        variant: "ghost-muted",
        size: "small",
        onPress: view.Handler(() => {
          void env.state.stopAvd(dev);
        }),
      })
    );
  } else if (dev.kind === "waydroid") {
    if (dev.containerFrozen) {
      notes.push(t("panel.selected.waydroidFrozen"));
    } else if (dev.sessionRunning && !dev.running) {
      actions.push(
        ui.button({
          key: "connect-waydroid",
          text: t("panel.waydroid.connect"),
          icon: "connect",
          variant: "primary",
          size: "small",
          onPress: view.Handler(() => {
            void env.state.connectWaydroid();
          }),
        })
      );
      notes.push(t("panel.selected.waydroidNoAdb"));
    } else if (!dev.running) {
      const busy = s.startingWaydroid;
      actions.push(
        ui.button({
          key: "start-waydroid",
          text: busy ? t("panel.waydroid.starting") : t("panel.waydroid.start"),
          icon: "play",
          variant: "primary",
          size: "small",
          loading: busy,
          disabled: busy,
          onPress: view.Handler(() => {
            void env.state.startWaydroid();
          }),
        })
      );
      notes.push(t("panel.selected.waydroidHint"));
      if (dev.containerRunning === false) notes.push(t("panel.selected.waydroidContainerHint"));
    }
  } else if (dev.kind === "phone" && !dev.running) {
    notes.push(
      dev.state === "unauthorized"
        ? t("panel.selected.unauthorized")
        : dev.remembered || dev.state === "disconnected"
          ? t("panel.selected.phoneDisconnected")
          : t("panel.selected.phoneOffline")
    );
  }
  if (actions.length > 0) {
    children.push(ui.row({ w: "full", align: "center", gap: 8, wrap: true }, actions));
  }
  for (const note of notes) {
    children.push(ui.text(note, { size: 11, color: "text-weak", wrap: true }));
  }
  return ui.frame(cardProps, children);
}

/**
 * @param {any} env
 * @param {any} view
 * @param {any} props
 * @returns {any}
 */
function renderPanel(env, view, props) {
  const t = translator(env);
  const api = env.state;
  const s = api.state;
  const width = Number(props && props.width) || 420;
  const compact = width < 380;
  const snapshot = s.snapshot;
  const groups = snapshot ? snapshot.groups : { phones: [], emulators: [], waydroid: [] };
  const errors = snapshot ? snapshot.errors : { adb: "", emulator: "", waydroid: "" };
  const dev = api.selectedDevice();
  const apk = api.selectedApk();

  // --- Header ---------------------------------------------------------------------------
  const children = [];
  const headerChildren = [
    ui.icon("device", { size: 18, color: "icon-base" }),
    ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
      ui.text(t("panel.title"), {
        size: 15,
        weight: "semibold",
        color: "text-strong",
        truncate: true,
        noWrap: true,
      }),
      ui.text("v" + PLUGIN_VERSION, { size: 10.5, color: "text-weaker", noWrap: true }),
    ]),
    ui.button({
      key: "refresh-devices",
      text: t("panel.refresh"),
      icon: "refresh",
      variant: "ghost",
      size: "small",
      loading: s.devicesStatus === "loading" && !snapshot,
      onPress: view.Handler(() => {
        void api.refreshDevices({ force: true });
        void api.refreshApks();
      }),
    }),
  ];
  children.push(ui.row({ w: "full", align: "center", gap: 8 }, headerChildren));

  children.push(selectedDeviceCard(env, view, dev));
  children.push(wirelessCard(env, view, "panel"));

  // --- Device groups --------------------------------------------------------------------
  const devicesCardChildren = [];
  if (!snapshot && s.devicesStatus === "loading") {
    devicesCardChildren.push(
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.loader({ size: 16 }),
        ui.text(t("panel.devices.loading"), { size: 12, color: "text-weak" }),
      ])
    );
  } else {
    devicesCardChildren.push(
      deviceGroup("panel.groups.phones", groups.phones || [], "panel.groups.empty", errors.adb || "", compact, view, env)
    );
    devicesCardChildren.push(
      deviceGroup(
        "panel.groups.emulators",
        groups.emulators || [],
        "panel.groups.empty",
        (groups.emulators || []).length === 0 ? errors.emulator || "" : "",
        compact,
        view,
        env
      )
    );
    devicesCardChildren.push(
      deviceGroup(
        "panel.groups.waydroid",
        groups.waydroid || [],
        "panel.groups.empty",
        (groups.waydroid || []).length === 0 ? errors.waydroid || "" : "",
        compact,
        view,
        env
      )
    );
  }
  children.push(
    ui.frame(
      {
        key: "devices-card",
        w: "full",
        gap: 10,
        pad: 10,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      devicesCardChildren
    )
  );

  // --- APK card -------------------------------------------------------------------------
  const apkChildren = [];
  apkChildren.push(
    ui.row({ w: "full", align: "center", gap: 8 }, [
      ui.icon("apk", { size: 15, color: "icon-weak" }),
      ui.text(t("panel.apk.title"), { size: 12, weight: "semibold", color: "text-strong", grow: 1 }),
      s.apks.status === "ready"
        ? ui.text(String((s.apks.items || []).length), { size: 10.5, color: "text-weaker" })
        : null,
      ui.button({
        key: "refresh-apks",
        text: t("panel.apk.refresh"),
        icon: "refresh",
        variant: "ghost",
        size: "small",
        loading: s.apkBusy,
        onPress: view.Handler(() => {
          void api.refreshApks();
        }),
      }),
    ].filter(Boolean))
  );
  const apkItems = s.apks.items || [];
  if ((s.apks.status === "loading" || (s.apkBusy && apkItems.length === 0)) && apkItems.length === 0) {
    apkChildren.push(
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.loader({ size: 15 }),
        ui.text(t("panel.apk.loading"), { size: 12, color: "text-weak" }),
      ])
    );
  } else if (s.apks.status === "error") {
    apkChildren.push(
      ui.text(t("panel.error.prefix", { detail: s.apks.error || t("panel.apk.error") }), {
        size: 11,
        color: "status-danger",
        wrap: true,
        selectable: true,
      })
    );
  } else if (apkItems.length === 0) {
    apkChildren.push(ui.text(t("panel.apk.empty"), { size: 11.5, color: "text-weaker", wrap: true }));
  } else {
    const visible = compact ? 5 : 7;
    for (let i = 0; i < Math.min(apkItems.length, visible); i += 1) {
      const item = apkItems[i];
      const selected = !!(apk && apk.path === item.path);
      const meta = [variantSuffix(item.variant).replace(/^ · /, ""), formatBytes(item.sizeBytes)]
        .filter(Boolean)
        .join(" · ");
      apkChildren.push(
        ui.row(
          {
            key: "apk-" + item.path,
            w: "full",
            align: "center",
            gap: 8,
            pad: compact ? 5 : 6,
            radius: 6,
            fill: selected ? "surface-selected" : undefined,
            hover: "surface-hover",
            selected,
            role: "button",
            label: item.name + (meta ? " — " + meta : ""),
            onPress: view.Handler(() => {
              env.state.selectApk(item.path);
            }),
          },
          [
            ui.icon("apk", { size: 14, color: selected ? "icon-base" : "icon-weak" }),
            ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
              ui.row({ w: "full", align: "center", gap: 6 }, [
                ui.text(item.name, {
                  size: 12,
                  weight: selected ? "semibold" : "medium",
                  color: "text-strong",
                  grow: 1,
                  truncate: true,
                  noWrap: true,
                }),
                i === 0 ? ui.text(t("panel.apk.latest"), { size: 10, color: "status-success", noWrap: true }) : null,
              ].filter(Boolean)),
              ui.text(meta ? meta + " · " + item.relPath : item.relPath, {
                size: 10.5,
                color: "text-weak",
                truncate: true,
                noWrap: true,
              }),
            ]),
          ]
        )
      );
    }
    if (apkItems.length > visible) {
      apkChildren.push(
        ui.text(t("panel.apk.more", { count: apkItems.length - visible }), {
          size: 10.5,
          color: "text-weaker",
        })
      );
    }
  }
  children.push(
    ui.frame(
      {
        key: "apk-card",
        w: "full",
        gap: 8,
        pad: 10,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      apkChildren
    )
  );

  // --- Action card ----------------------------------------------------------------------
  const canSend = !!(dev && dev.running && dev.serial && apk && !s.action.busy);
  let hintKey = "panel.action.hint";
  let hintVars = {};
  if (!dev) {
    hintKey = "panel.action.hintDevice";
  } else if (!dev.running) {
    hintKey = "panel.action.hintStopped";
    hintVars = { name: dev.name };
  } else if (!apk) {
    hintKey = "panel.action.hintApk";
  }
  const summaryRows = [];
  if (dev) {
    summaryRows.push(
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.text(t("panel.action.target"), { size: 11, color: "text-weak", noWrap: true }),
        ui.icon(iconForKind(dev.kind), { size: 13, color: "icon-weak" }),
        ui.text(dev.name, {
          size: 11.5,
          color: "text-strong",
          weight: "medium",
          grow: 1,
          truncate: true,
          noWrap: true,
        }),
      ])
    );
  }
  if (apk) {
    summaryRows.push(
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.text(t("panel.action.apk"), { size: 11, color: "text-weak", noWrap: true }),
        ui.text(apk.name, {
          size: 11.5,
          color: "text-strong",
          weight: "medium",
          grow: 1,
          truncate: true,
          noWrap: true,
        }),
      ])
    );
  }
  const actionChildren = [];
  if (summaryRows.length > 0) {
    actionChildren.push(ui.col({ w: "full", gap: 4 }, summaryRows));
  }
  actionChildren.push(
    ui.button({
      key: "install-apk",
      w: "full",
      text: s.action.busy ? t("panel.action.installing") : t("panel.action.install"),
      icon: "apk",
      variant: "primary",
      size: "normal",
      disabled: !canSend,
      loading: s.action.busy,
      onPress: view.Handler(() => {
        return env.state.installApk();
      }),
    })
  );
  actionChildren.push(
    ui.row({ w: "full", align: "center", gap: 8 }, [
      ui.text(t(hintKey, hintVars), { size: 11, color: "text-weak", grow: 1, wrap: true }),
      ui.button({
        key: "copy-prompt",
        text: t("panel.action.copy"),
        icon: "copy",
        variant: "ghost",
        size: "small",
        disabled: !(dev && dev.running && apk),
        onPress: view.Handler(() => {
          env.state.copyPrompt();
        }),
      }),
    ])
  );
  if (s.action.message) {
    actionChildren.push(
      ui.text(s.action.message, {
        size: 11,
        color: "status-success",
        wrap: true,
        selectable: true,
      })
    );
  }
  if (s.action.error) {
    actionChildren.push(
      ui.text(t("panel.error.prefix", { detail: s.action.error }), {
        size: 11,
        color: "status-danger",
        wrap: true,
        selectable: true,
      })
    );
  }
  children.push(
    ui.frame(
      {
        key: "action-card",
        w: "full",
        gap: 8,
        pad: 10,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      actionChildren
    )
  );

  return ui.col(
    {
      key: "device-installer-panel-root",
      w: "full",
      h: "full",
      scrollY: true,
      gap: 10,
      pad: 12,
      fill: "bg-base",
    },
    children
  );
}

/**
 * Content for the composer pill's popover.
 * @param {any} env
 * @param {any} view
 * @param {any} props
 * @returns {any}
 */
function renderPillMenu(env, view, props) {
  const t = translator(env);
  const api = env.state;
  const s = api.state;
  const snapshot = s.snapshot;
  const groups = snapshot ? snapshot.groups : { phones: [], emulators: [], waydroid: [] };
  const errors = snapshot ? snapshot.errors : { adb: "", emulator: "", waydroid: "" };
  const dev = api.selectedDevice();
  const apk = api.selectedApk();
  const children = [];

  children.push(
    ui.row({ w: "full", align: "center", gap: 8 }, [
      ui.icon("device", { size: 15, color: "icon-base" }),
      ui.text(t("pill.menuTitle"), { size: 13, weight: "semibold", color: "text-strong", grow: 1 }),
      ui.button({
        key: "pill-refresh",
        text: t("pill.refresh"),
        icon: "refresh",
        variant: "ghost",
        size: "small",
        loading: s.devicesStatus === "loading" && !snapshot,
        onPress: view.Handler(() => {
          void api.refreshDevices({ force: true });
          void api.refreshApks();
        }),
      }),
    ])
  );

  children.push(wirelessCard(env, view, "pill"));

  if (!snapshot && s.devicesStatus === "loading") {
    children.push(
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.loader({ size: 15 }),
        ui.text(t("panel.devices.loading"), { size: 12, color: "text-weak" }),
      ])
    );
  } else {
    children.push(
      deviceGroup("panel.groups.phones", groups.phones || [], "panel.groups.empty", errors.adb || "", true, view, env)
    );
    children.push(
      deviceGroup(
        "panel.groups.emulators",
        groups.emulators || [],
        "panel.groups.empty",
        (groups.emulators || []).length === 0 ? errors.emulator || "" : "",
        true,
        view,
        env
      )
    );
    children.push(
      deviceGroup(
        "panel.groups.waydroid",
        groups.waydroid || [],
        "panel.groups.empty",
        (groups.waydroid || []).length === 0 ? errors.waydroid || "" : "",
        true,
        view,
        env
      )
    );
  }

  children.push(ui.box({ key: "pill-divider", w: "full", h: 1, fill: "border-weak" }));

  const apkRow = [
    ui.icon("apk", { size: 14, color: apk ? "icon-weak" : "icon-weaker" }),
    ui.text(apk ? t("pill.apk", { name: apk.name }) : t("pill.noApk"), {
      size: 11.5,
      color: apk ? "text-strong" : "status-warning",
      grow: 1,
      truncate: true,
      noWrap: true,
    }),
  ];
  if (apk) {
    const meta = [apk.variant, formatBytes(apk.sizeBytes)].filter(Boolean).join(" · ");
    if (meta) {
      apkRow.push(ui.text(meta, { size: 10.5, color: "text-weak", noWrap: true }));
    }
  }
  children.push(ui.row({ w: "full", align: "center", gap: 6 }, apkRow));

  const canSend = !!(dev && dev.running && dev.serial && apk && !s.action.busy);
  children.push(
    ui.button({
      key: "pill-send",
      w: "full",
      text: s.action.busy ? t("pill.sending") : t("pill.send"),
      icon: "apk",
      variant: "primary",
      size: "normal",
      disabled: !canSend,
      loading: s.action.busy,
      onPress: view.Handler(() => {
        return env.state.installApk({ closePopover: true });
      }),
    })
  );

  let hint = t("pill.hintReady", { device: dev ? dev.name : "" });
  if (!dev) hint = t("pill.hintNoDevice");
  else if (!dev.running) {
    hint =
      dev.kind === "waydroid"
        ? t("pill.hintWaydroidStopped")
        : t("pill.hintStopped", { name: dev.name });
  } else if (!apk) hint = t("pill.hintNoApk");
  children.push(ui.text(hint, { size: 11, color: "text-weak", wrap: true }));

  if (s.action.message) {
    children.push(
      ui.text(s.action.message, { size: 11, color: "status-success", wrap: true, selectable: true })
    );
  }
  if (s.action.error) {
    children.push(
      ui.text(t("panel.error.prefix", { detail: s.action.error }), {
        size: 11,
        color: "status-danger",
        wrap: true,
        selectable: true,
      })
    );
  }
  children.push(ui.text(t("pill.panelHint"), { size: 10.5, color: "text-weaker", wrap: true }));

  return ui.col(
    {
      key: "device-installer-pill-menu",
      w: "full",
      minW: 270,
      maxH: 520,
      scrollY: true,
      gap: 8,
      pad: 6,
    },
    children
  );
}

/**
 * Settings page: show or hide the plugin's titlebar item and composer pill.
 * @param {any} env
 * @param {any} view
 */
function renderSettings(env, view) {
  const t = translator(env);
  const titlebarItem = env.state.titlebarItemVisible();
  const composerPill = env.state.composerPillVisible();
  return ui.col(
    {
      key: "device-installer-settings-page",
      w: "full",
      gap: 14,
      py: 4,
    },
    [
      ui.settingsList({ key: "device-installer-surface-settings", title: t("settings.section") }, [
        ui.settingsRow(
          {
            id: "titlebar-item",
            title: t("settings.titlebar.title"),
            description: t("settings.titlebar.description"),
          },
          ui.switch({
            key: "titlebar-item-toggle",
            label: t("settings.titlebar.title"),
            checked: titlebarItem,
            onChange: (event) => {
              env.state.setTitlebarItemVisible(!!(event && event.checked));
            },
          })
        ),
        ui.settingsRow(
          {
            id: "composer-pill",
            title: t("settings.composer.title"),
            description: t("settings.composer.description"),
          },
          ui.switch({
            key: "composer-pill-toggle",
            label: t("settings.composer.title"),
            checked: composerPill,
            onChange: (event) => {
              env.state.setComposerPillVisible(!!(event && event.checked));
            },
          })
        ),
      ]),
      ui.text(t("settings.hint"), { size: 12, color: "text-weak", wrap: true }),
    ]
  );
}

module.exports = {
  RENDER_REVISION,
  renderPanel,
  renderPillMenu,
  renderSettings,
  localeVersion,
  iconForKind,
  formatBytes,
};
