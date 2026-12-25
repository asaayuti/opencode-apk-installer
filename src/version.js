// Version is embedded into init.js by scripts/build.mjs as __OPENCODE_PLUGIN_VERSION__.

"use strict";

const PLUGIN_VERSION = typeof __OPENCODE_PLUGIN_VERSION__ === "string" ? __OPENCODE_PLUGIN_VERSION__ : "";

module.exports = { PLUGIN_VERSION };
