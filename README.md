# Device Installer — plugin OpenCode Desktop

Plugin GUI (contract 1.21) untuk OpenCode Desktop yang membantu memasang APK ke HP, Waydroid, atau Android Emulator lewat **prompt ke sesi aktif**:

- **Pill di composer** (`Instal → <nama device>`): klik, pilih target, klik **Kirim prompt instal**.
- **Panel Perangkat** (`/devices`, `mod+alt+d`, ikon di titlebar, atau menu `+` tab sesi):
  - daftar **HP** dari ADB (USB / ADB nirkabel / mDNS),
  - daftar **Android Emulator (AVD)** — yang sedang jalan maupun yang masih mati (bisa dinyalakan dari panel, dengan jendela emulator terlihat, tanpa `-no-window`),
  - **Waydroid** — status sesi/container via `wd`, tombol nyalakan/hubungkan ADB,
  - **daftar APK di workspace** (terbaru otomatis terpilih, bisa diganti),
  - tombol **Kirim prompt instal** + **Salin prompt**.
- Panel tidak menampilkan preview layar perangkat; panel hanya berisi pemilih target, status perangkat, aksi lifecycle, daftar APK, dan aksi kirim prompt.

Prompt yang dikirim sudah menyebut APK, target, serial, dan aturan khusus: untuk Waydroid semua perintah ADB wajib lewat `~/.local/bin/wd` (lock global) dan tidak boleh menghentikan sesi; untuk emulator tidak boleh headless.

## Instal (lokal)

Plugin ini GUI-only: `plugin.toml` ada di root folder plugin (pola yang dipakai plugin lokal lain di mesin ini).

```sh
ln -s /home/sayuti/Documents/projects/opencode-device-installer /home/sayuti/.config/opencode/plugins/device-installer
opencode reload
```

Setelah itu buka OpenCode Desktop dan setujui/aktifkan **Device Installer** di **Settings › Extensions › Plugins** bila diminta. Tidak perlu restart bila config reload sudah mendeteksi plugin.

Alternatif lewat konfigurasi: tambahkan `"/home/sayuti/Documents/projects/opencode-device-installer"` ke `plugins` di `~/.config/opencode/opencode.json`.

## Pemakaian

1. Buka sesi di folder proyek Android (atau folder yang berisi file `.apk`).
2. Klik pill **Instal → ...** di atas composer, pilih perangkat/emulator di popover, lalu **Kirim prompt instal**.
   Atau buka panel **Perangkat** (`/devices`) untuk memilih target, menyalakan/menghentikan emulator, mengganti APK, lalu klik tombol yang sama.
3. Bila ada sesi aktif, plugin `POST /api/session/<id>/prompt` dengan teks prompt (agent langsung mulai). Bila masih di draft tanpa sesi, prompt ditaruh di composer dan fokus, siap dijalankan dengan Enter.

Target terpilih disimpan di store `selection` (global) dan dicoba dipertahankan setelah plugin reload.

## Perilaku & batasan

- **Waydroid**: semua perintah ke serial Waydroid lewat `~/.local/bin/wd` (`wd waydroid status`, `wd adb connect`, dll). Menyalakan sesi memakai `wd --timeout 5 sh -c 'nohup waydroid session start … 9>&- &'` agar lock dilepas saat `wd` selesai. Tidak ada tombol stop sesi Waydroid.
- **Waydroid FROZEN**: bila `waydroid status` menunjukkan `Container: FROZEN`, semua perintah ADB akan menggantung. Plugin menandai perangkat sebagai `Frozen` dan menampilkan petunjuk untuk menjalankan `sudo waydroid container unfreeze` atau membuka jendela Waydroid lalu refresh.
- **Android Emulator**: daftar AVD dari `emulator -list-avds`; menyalakan AVD menjalankan `emulator -avd <nama> -gpu auto` (detached, jendela terlihat). Menghentikan AVD memakai `adb -s <serial> emu kill` setelah dialog konfirmasi.
- **HP fisik**: hanya dibaca dari `adb devices -l`; plugin tidak pernah mengirim input ke HP. Pemasangan APK terjadi lewat prompt yang dikirim ke agent, mengikuti izin/permission session.
- Daftar perangkat di-poll selama panel/popover terlihat (heartbeat 1 detik selama panel di-render; berhenti saat panel tidak terlihat).
- `capabilities`: `process`, `server-write`.

## Pengembangan

```sh
cd /home/sayuti/Documents/projects/opencode-device-installer
npm run check   # syntax check + 31 unit/smoke test (node:test)
```

Struktur:

```
plugin.toml            manifest GUI (id device-installer, contract 1.21)
init.js                defineWindow: panel, pill composer, titlebar, command, menu
lib/devices.js         parser adb/waydroid/AVD + buildSnapshot (pure)
lib/prompt.js          penyusun prompt instal (id/en, quoting path)
lib/input.js           helper mapping pointer/scroll + plan perintah input (pure)
lib/capture.js         helper capture screenshot PNG + parser PNG
lib/tools.js           resolve tool (adb/emulator/wd/waydroid), perintah aman
lib/state.js           state, polling perangkat, aksi nyalakan/instal/kirim prompt, helper capture/input
lib/render.js          UI panel + popover pill
icons/                 ikon SVG kustom (device, emulator, waydroid, apk, send, ...)
locales/en.json, id.json
tests/                 node:test
```

Catatan pengembangan: folder plugin ini di-watch OpenCode Desktop (lewat symlink). Setiap kali file plugin disimpan, plugin auto-reload dan sidik jari trust berubah sehingga dialog enable/trust bisa muncul lagi; selesaikan edit lalu setujui sekali pada reload terakhir.

## Lisensi

MIT — lihat `LICENSE`.
