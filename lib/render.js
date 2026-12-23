// Panel and composer-pill popover renderers for Device Installer.

"use strict";

const ui = require("@opencode/ui");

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
    if (dev.serial) parts.push(dev.serial);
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
  const current = env.state.selectedDevice();
  const selected = !!(current && current.id === dev.id);
  const stateLabel = deviceStateLabel(env, dev);
  return ui.row(
    {
      key: "device-" + (compact ? "c-" : "") + dev.id,
      w: "full",
      align: "center",
      gap: 8,
      pad: compact ? 6 : 8,
      radius: 7,
      fill: selected ? "surface-selected" : "surface-1",
      border: selected ? "border-base" : "border-weak",
      borderWidth: 1,
      hover: "surface-hover",
      press: "surface-press",
      selected,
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
  );
}

/**
 * @param {any} env
 * @param {any} dev
 * @returns {{text: string, color: string}}
 */
function previewStatusText(env, dev) {
  const t = translator(env);
  const s = env.state.state;
  if (!dev) return { text: t("panel.preview.idle"), color: "text-weak" };
  if (!dev.running || !dev.serial) {
    if (dev.kind === "emulator") {
      if (s.startingAvd === dev.avd) {
        return { text: t("panel.preview.starting", { name: dev.name }), color: "status-warning" };
      }
      return { text: t("panel.preview.emulatorHint"), color: "text-weak" };
    }
    if (dev.kind === "waydroid") {
      if (s.startingWaydroid) {
        return { text: t("panel.preview.starting", { name: "Waydroid" }), color: "status-warning" };
      }
      if (dev.state === "no-adb") return { text: t("panel.preview.noAdb"), color: "status-warning" };
      return { text: t("panel.preview.waydroidHint"), color: "text-weak" };
    }
    if (dev.state === "unauthorized") {
      return { text: t("panel.preview.unauthorized"), color: "status-warning" };
    }
    return { text: t("panel.preview.offline", { state: dev.state || "offline" }), color: "status-warning" };
  }
  const sameTarget = s.screen.targetSerial === dev.serial && s.screen.targetKind === dev.kind;
  if (!sameTarget) return { text: t("panel.preview.connecting", { name: dev.name }), color: "text-weak" };
  if (s.screen.status === "live") {
    const fps = s.screen.fps > 0 ? Math.round(s.screen.fps) : 0;
    const text =
      s.screen.mode === "poll"
        ? t("panel.preview.screenshot", { fps })
        : t("panel.preview.live", { fps });
    return { text, color: "status-success" };
  }
  if (s.screen.status === "busy") return { text: t("panel.preview.busy"), color: "status-warning" };
  if (s.screen.status === "error") {
    return {
      text: s.screen.detail
        ? t("panel.preview.errorDetail", { detail: s.screen.detail })
        : t("panel.preview.error"),
      color: "status-danger",
    };
  }
  return { text: t("panel.preview.connecting", { name: dev.name }), color: "text-weak" };
}

/**
 * @param {any} env
 * @param {any} view
 * @param {any} dev
 * @param {number} previewHeight
 * @returns {any}
 */
function previewBox(env, view, dev, previewHeight) {
  const t = translator(env);
  const s = env.state.state;
  const children = [];
  const boxProps = {
    key: "preview-box",
    w: "full",
    h: previewHeight,
    center: true,
    gap: 8,
    radius: 8,
    fill: "bg-base",
    border: "border-weak",
    borderWidth: 1,
    clip: 8,
    pad: 10,
  };

  if (!dev) {
    children.push(ui.icon("device", { size: 28, color: "icon-weaker" }));
    children.push(ui.text(t("panel.preview.idle"), { size: 12, color: "text-weak", textAlign: "center", wrap: true }));
    return ui.col(boxProps, children);
  }

  if (dev.running && dev.serial) {
    const sameTarget = s.screen.targetSerial === dev.serial && s.screen.targetKind === dev.kind;
    const image = sameTarget ? s.screen.image : null;
    let imageUsable = false;
    if (image && env.Images && typeof env.Images.State === "function") {
      try {
        imageUsable = env.Images.State(image).status !== "failed";
      } catch {
        imageUsable = false;
      }
    }
    if (imageUsable) {
      return ui.box(
        {
          key: "preview-box",
          w: "full",
          h: previewHeight,
          radius: 8,
          fill: "bg-base",
          border: "border-weak",
          borderWidth: 1,
          clip: 8,
        },
        [
          ui.image({
            key: "preview-image",
            image,
            w: "full",
            h: previewHeight,
            fit: "contain",
            placeholder: "bg-base",
            radius: 8,
            label: t("panel.preview.label", { name: dev.name }),
            preview: true,
          }),
        ]
      );
    }
    children.push(ui.loader({ size: 20 }));
    const status = previewStatusText(env, dev);
    children.push(
      ui.text(status.text, {
        size: 12,
        color: status.color,
        textAlign: "center",
        wrap: true,
      })
    );
    return ui.col(boxProps, children);
  }

  if (dev.kind === "emulator") {
    const starting = s.startingAvd === dev.avd;
    children.push(ui.icon("emulator", { size: 26, color: "icon-weaker" }));
    children.push(
      ui.text(t("panel.preview.emulatorStopped"), {
        size: 12,
        color: "text-weak",
        textAlign: "center",
        wrap: true,
      })
    );
    children.push(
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
    return ui.col(boxProps, children);
  }

  if (dev.kind === "waydroid") {
    const busy = s.startingWaydroid;
    children.push(ui.icon("waydroid", { size: 26, color: "icon-weaker" }));
    if (dev.sessionRunning && !dev.running) {
      children.push(
        ui.text(t("panel.preview.waydroidNoAdb"), {
          size: 12,
          color: "text-weak",
          textAlign: "center",
          wrap: true,
        })
      );
      children.push(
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
    } else {
      children.push(
        ui.text(t("panel.preview.waydroidStopped"), {
          size: 12,
          color: "text-weak",
          textAlign: "center",
          wrap: true,
        })
      );
      children.push(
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
      if (dev.containerRunning === false) {
        children.push(
          ui.text(t("panel.preview.waydroidContainerHint"), {
            size: 10.5,
            color: "text-weaker",
            textAlign: "center",
            wrap: true,
          })
        );
      }
    }
    return ui.col(boxProps, children);
  }

  // Phone not in a usable state (offline, unauthorized, ...).
  children.push(ui.icon("device", { size: 26, color: "icon-weaker" }));
  children.push(
    ui.text(dev.state === "unauthorized" ? t("panel.preview.unauthorized") : t("panel.preview.phoneOffline"), {
      size: 12,
      color: "text-weak",
      textAlign: "center",
      wrap: true,
    })
  );
  return ui.col(boxProps, children);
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
  const height = Number(props && props.height) || 700;
  const compact = width < 380;
  const previewHeight = Math.max(200, Math.min(compact ? 280 : 360, Math.round(height * (compact ? 0.32 : 0.38))));
  const snapshot = s.snapshot;
  const groups = snapshot ? snapshot.groups : { phones: [], emulators: [], waydroid: [] };
  const errors = snapshot ? snapshot.errors : { adb: "", emulator: "", waydroid: "" };
  const dev = api.selectedDevice();
  const apk = api.selectedApk();
  const previewStatus = previewStatusText(env, dev);

  // --- Header ---------------------------------------------------------------------------
  const children = [];
  const headerChildren = [
    ui.icon("device", { size: 18, color: "icon-base" }),
    ui.text(t("panel.title"), { size: 15, weight: "semibold", color: "text-strong", grow: 1 }),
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

  // --- Preview card ---------------------------------------------------------------------
  const previewHeader = [
    ui.icon(dev ? iconForKind(dev.kind) : "device", { size: 15, color: dev ? "icon-base" : "icon-weak" }),
    ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
      ui.text(dev ? dev.name : t("panel.preview.title"), {
        size: 13,
        weight: "semibold",
        color: "text-strong",
        truncate: true,
        noWrap: true,
      }),
      dev
        ? ui.text(t("panel.kind." + dev.kind), { size: 10.5, color: "text-weak", noWrap: true, truncate: true })
        : null,
    ].filter(Boolean)),
  ];
  if (dev && dev.kind === "emulator" && dev.running && dev.avd) {
    previewHeader.push(
      ui.button({
        key: "stop-avd",
        text: t("panel.avd.stop"),
        icon: "stop",
        variant: "ghost-muted",
        size: "small",
        onPress: view.Handler(() => {
          void api.stopAvd(dev);
        }),
      })
    );
  }
  const previewFooter = [
    ui.text(previewStatus.text, {
      size: 11,
      color: previewStatus.color,
      grow: 1,
      wrap: true,
      selectable: true,
    }),
  ];
  if (dev && dev.running && dev.serial) {
    previewFooter.push(
      ui.text(s.screen.mode === "poll" ? t("panel.preview.badgeScreenshot") : t("panel.preview.badgeLive"), {
        size: 10,
        color: "text-weaker",
        noWrap: true,
      })
    );
  }
  children.push(
    ui.frame(
      {
        key: "preview-card",
        w: "full",
        gap: 8,
        pad: 10,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ w: "full", align: "center", gap: 8 }, previewHeader),
        previewBox(env, view, dev, previewHeight),
        ui.row({ w: "full", align: "center", gap: 6 }, previewFooter),
      ]
    )
  );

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
      key: "send-install-prompt",
      w: "full",
      text: s.action.busy ? t("panel.action.installing") : t("panel.action.install"),
      icon: "send",
      variant: "primary",
      size: "normal",
      disabled: !canSend,
      loading: s.action.busy,
      onPress: view.Handler(() => {
        return env.state.installViaPrompt();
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
      icon: "send",
      variant: "primary",
      size: "normal",
      disabled: !canSend,
      loading: s.action.busy,
      onPress: view.Handler(() => {
        return env.state.installViaPrompt({ closePopover: true });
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

module.exports = {
  renderPanel,
  renderPillMenu,
  localeVersion,
  iconForKind,
  formatBytes,
};
