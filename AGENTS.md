# AGENTS.md — opencode-device-installer

## Aturan instalasi ke OpenCode Desktop

Setiap kali ada perubahan pada plugin ini, terapkan perubahan ke OpenCode Desktop tanpa menunggu diminta ulang:

1. Edit sumber di `src/` (jangan pernah edit `init.js` langsung; file itu hasil build).
2. Samakan `version` di `package.json` dan `plugin.toml` bila perlu memicu dialog trust.
3. Build bundle: `node scripts/build.mjs` (atau `npm run bundle`), lalu verifikasi `node scripts/build.mjs --check` dan `npm run check`.
4. Pastikan OpenCode memakai checkout lokal ini: `node scripts/dev-local.mjs status` harus menampilkan `LOCAL /home/sayuti/Documents/projects/opencode-device-installer`. Jika masih `REMOTE`, jalankan `node scripts/dev-local.mjs local` (script membuat backup `opencode.json`).
5. Terapkan ke OpenCode Desktop: jalankan `opencode reload`. Bila digest/versi berubah, dialog **Enable plugin "Device Installer"?** muncul; minta user menyetujuinya atau buka **Settings › Extensions › Plugins → Device Installer → Reload**. Jangan restart OpenCode Desktop tanpa izin user.
6. Verifikasi lewat log `/home/sayuti/.local/share/opencode/log/opencode.log` bahwa baris `loading plugin` untuk `device-installer` memakai path lokal, atau lewat `opencode plugin list`.

Jangan membuat symlink di `~/.config/opencode/plugins/device-installer` saat path lokal sudah ada di array `plugins` `opencode.json`: symlink membuat plugin dimuat sebagai tier `User` yang menutupi update tier `Package` dari sidecar sampai Desktop restart.

Jangan mengembalikan sumber plugin ke remote (`node scripts/dev-local.mjs remote`) kecuali user meminta rilis atau update dari GitHub.

Status saat ini (2026-12-26): `~/.config/opencode/opencode.json` sudah menunjuk ke checkout lokal `/home/sayuti/Documents/projects/opencode-device-installer`; perubahan cukup di-build lalu `opencode reload`.
