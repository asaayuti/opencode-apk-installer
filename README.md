# Device Installer — plugin OpenCode Desktop

Plugin GUI (contract 1.21) untuk OpenCode Desktop yang membantu memasang APK langsung ke HP, Waydroid, atau Android Emulator lewat `adb install -r -t` lalu membuka aplikasinya:

- **Pill di composer** (`Instal → <nama device>`): hanya muncul di folder project aplikasi mobile yang bisa build Android (project Android Gradle dengan plugin `com.android.application`/`AndroidManifest.xml`, Flutter, React Native, Expo, atau Capacitor); klik, pilih target, klik **Instal APK**.
- **Panel Perangkat** (`/devices`, `mod+alt+d`, ikon di titlebar, atau menu `+` tab sesi):
  - daftar **HP** dari ADB (USB / ADB nirkabel / mDNS), dengan tombol **Disconnect** di tiap baris HP ADB nirkabel (panel maupun popover pill),
  - **ADB nirkabel** — form **Pair** (IP:port pairing + kode 6 digit) dan **Connect** (IP:port dari layar Wireless debugging); juga tersedia lewat tombol **Pair / Connect** di popover pill,
  - daftar **Android Emulator (AVD)** — yang sedang jalan maupun yang masih mati (bisa dinyalakan dari panel, dengan jendela emulator terlihat, tanpa `-no-window`),
  - **Waydroid** — status sesi/container via `wd`, tombol nyalakan/hubungkan ADB,
  - **daftar APK di workspace** (terbaru otomatis terpilih, bisa diganti),
  - tombol **Instal APK** (pasang lalu buka) + **Salin prompt**.
- Panel tidak menampilkan preview layar perangkat; panel hanya berisi pemilih target, status perangkat, aksi lifecycle, daftar APK, dan aksi instal APK.
- **Halaman Settings › APK Installer**: dua switch untuk menyalakan/mematikan **Titlebar item** (pill plugin di ujung titlebar OpenCode/Rune) dan **Composer pill** (pill `Instal` di atas composer) secara terpisah. Pilihan disimpan global di store `preferences`; menyembunyikan pill tidak menghapus akses ke panel (`/devices`, command palette, menu panel sesi).

Instalasi dijalankan langsung oleh plugin dengan `adb install -r -t`, lalu aplikasi dibuka lewat package dan launcher activity dari APK (`aapt dump badging` + `am start -n`, fallback `monkey`); untuk Waydroid semua perintah ADB lewat `~/.local/bin/wd` (lock global) dan tidak boleh menghentikan sesi; untuk emulator tidak boleh headless.

## Instal

Ada dua cara memasang plugin ini di OpenCode Desktop.

### 1. Dari GitHub (pemakaian normal)

```sh
opencode plugin add github:asaayuti/opencode-apk-installer
```

Atau ikuti branch `master` supaya bisa update:

```sh
opencode plugin add github:asaayuti/opencode-apk-installer#master
```

Lalu reload OpenCode Desktop (`/reload` atau `opencode reload`). Saat pertama dimuat, klik **Enable** pada dialog izin plugin (`process` dan `server-write`).

Cek terpasang:

```sh
opencode plugin list | grep device-installer
```

Update / hapus:

```sh
opencode plugin update github:asaayuti/opencode-apk-installer
opencode plugin remove github:asaayuti/opencode-apk-installer
```

Catatan: cara 1 memakai repo publik `asaayuti/opencode-apk-installer` di branch `master`.

### 2. Dari checkout lokal (khusus development)

```sh
cd /home/sayuti/Documents/projects/opencode-apk-installer
node scripts/dev-local.mjs status
node scripts/dev-local.mjs local
opencode reload
opencode plugin list | grep device-installer
```

Script `dev-local.mjs` mengganti entri plugin di `~/.config/opencode/opencode.json` menjadi path lokal checkout dan membuat backup config (bisa dioverride lewat `OPENCODE_CONFIG`). Jangan sekaligus membuat symlink `~/.config/opencode/plugins/device-installer` saat path sudah ada di `plugins` config karena plugin akan terdaftar dua kali.

Setelah `opencode reload`, buka OpenCode Desktop dan setujui dialog **Enable plugin "Device Installer"?** (atau **Settings › Extensions › Plugins → Device Installer → Reload/toggle**). Tidak perlu restart.

Untuk kembali memakai sumber GitHub:

```sh
node scripts/dev-local.mjs remote
opencode reload
```

Setiap habis edit kode plugin:

1. Edit sumber di `src/` (jangan pernah edit `init.js` langsung; file itu hasil build).
2. Samakan versi di `package.json` dan `plugin.toml`.
3. Build bundle: `node scripts/build.mjs` (atau `npm run bundle`) — versi ditanam ke `init.js` sebagai `__OPENCODE_PLUGIN_VERSION__`.
4. `npm run check` (syntax check + `scripts/build.mjs --check` + 36 test).
5. `opencode reload`
6. Klik **Enable** bila dialog trust muncul; header panel menampilkan versi plugin (`v0.1.1`).

## Pemakaian

1. Buka sesi di folder proyek aplikasi mobile Android (atau folder yang berisi file `.apk` bila mau memakai panel).
2. Di project mobile, klik pill **Instal → ...** di atas composer, pilih perangkat/emulator di popover, lalu **Instal APK**.
   Panel **Perangkat** (`/devices`, `mod+alt+d`, atau ikon titlebar) tetap bisa dibuka di folder mana pun untuk memilih target, menyalakan/menghentikan emulator, mengganti APK, lalu klik tombol yang sama.
3. Plugin langsung menjalankan `adb install -r -t` lalu membuka aplikasinya di target terpilih; hasil sukses atau gagal ditampilkan di panel dan toast.

Target terpilih disimpan di store `selection` (global) dan dicoba dipertahankan setelah plugin reload.

## Perilaku & batasan

- **Waydroid**: semua perintah ke serial Waydroid lewat `~/.local/bin/wd` (`wd waydroid status`, `wd adb connect`, dll). Menyalakan sesi memakai `wd --timeout 5 sh -c 'nohup waydroid session start … 9>&- &'` agar lock dilepas saat `wd` selesai. Tidak ada tombol stop sesi Waydroid.
- **Waydroid FROZEN**: bila `waydroid status` menunjukkan `Container: FROZEN`, semua perintah ADB akan menggantung. Plugin menandai perangkat sebagai `Frozen` dan menampilkan petunjuk untuk menjalankan `sudo waydroid container unfreeze` atau membuka jendela Waydroid lalu refresh.
- **Android Emulator**: daftar AVD dari `emulator -list-avds`; menyalakan AVD menjalankan `emulator -avd <nama> -gpu auto` (detached, jendela terlihat). Menghentikan AVD memakai `adb -s <serial> emu kill` setelah dialog konfirmasi.
- **HP fisik**: terdeteksi dari `adb devices -l`; plugin hanya mengirim `adb install -r -t` ke HP saat kamu menekan **Instal APK**.
- **ADB nirkabel (Pair / Connect / Disconnect)**: aktifkan **Wireless debugging** di HP (Developer options), lalu isi alamat pairing (`IP:port` dari dialog *Pair device with pairing code*) dan kode 6 digit; plugin menjalankan `adb pair <alamat> <kode>`. Setelah pairing berhasil, plugin mencari endpoint connect yang cocok lewat `adb mdns services` dan mengisi alamat connect otomatis (bisa juga diisi manual dari layar Wireless debugging), lalu **Connect** menjalankan `adb connect <alamat>` dan memilih HP yang baru terhubung. Tombol **Disconnect** ada di baris tiap HP ADB nirkabel dan menjalankan `adb disconnect <serial>` untuk serial `host:port` atau `adb disconnect` tanpa argumen untuk serial mDNS. Setelah disconnect, baris HP tetap tampil sebagai **Disconnected** dengan tombol **Connect** selama sesi plugin; baris hilang setelah Connect berhasil atau plugin di-reload. Input divalidasi sebelum menyentuh `adb`; output `Failed`/`failed to connect`/`error: no such device` tetap dianggap gagal walau exit code 0.
- **Visibilitas pill**: pill composer hanya tampil bila saklar **Composer pill** di halaman Settings plugin aktif dan folder workspace terdeteksi sebagai project aplikasi mobile Android — via plugin Gradle `com.android.application` (atau `android.application`/`applicationId`), `AndroidManifest.xml` dengan `<application>`, Flutter (`pubspec.yaml` + `android/`), React Native/Expo/Capacitor dengan `android/`, atau config Expo managed (`package.json` + `app.json`/`app.config.*`). Deteksi berjalan async dan di-cache per folder (15 detik, dicek ulang saat pill dirender lagi); folder non-mobile menyembunyikan pill tanpa mengganggu panel/command. Titlebar item punya saklar sendiri di halaman yang sama.
- **Batas waktu**: `adb install` diberi waktu 5 menit (termasuk lewat ADB nirkabel) dan pembukaan aplikasi 30 detik; bila habis, panel menampilkan petunjuk pengecekan koneksi/layar/izin USB.
- Daftar perangkat di-poll selama panel/popover terlihat (heartbeat 1 detik selama panel di-render; berhenti saat panel tidak terlihat).
- `capabilities`: `process`, `server-write`.

## Pengembangan

```sh
cd /home/sayuti/Documents/projects/opencode-apk-installer
npm run bundle  # bangun init.js dari src/ + tanam versi
npm run check   # syntax check + bundle --check + 42 unit/smoke test (node:test)
```

Struktur:

```
plugin.toml            manifest GUI (id device-installer, contract 1.21)
init.js                bundle hasil scripts/build.mjs (jangan edit langsung)
src/main.js            defineWindow: panel, pill composer, titlebar, command, menu
src/devices.js         parser adb/waydroid/AVD + buildSnapshot (pure)
src/prompt.js          penyusun teks untuk fitur Salin prompt (id/en, quoting path)
src/input.js           helper mapping pointer/scroll + plan perintah input (pure)
src/capture.js         helper capture screenshot PNG + parser PNG
src/version.js         versi plugin dari __OPENCODE_PLUGIN_VERSION__ (ditampilkan di header panel)
src/tools.js           resolve tool (adb/emulator/wd/waydroid), perintah aman, deteksi project mobile
src/state.js           state, polling perangkat, aksi nyalakan/instal, helper capture/input
src/render.js          UI panel + popover pill + halaman Settings
scripts/build.mjs      bundler CommonJS -> init.js + validasi versi + --check
scripts/dev-local.mjs  pengatur sumber plugin local/remote di config OpenCode
icons/                 ikon SVG kustom (device, emulator, waydroid, apk, send, ...)
locales/en.json, id.json
tests/                 node:test
```

Catatan pengembangan: `init.js` di-commit dalam keadaan terbangun; `node scripts/build.mjs --check` gagal bila `init.js` tidak sinkron dengan `src/` atau versi `package.json`/`plugin.toml` berbeda. Build Desktop tidak otomatis hot-reload file plugin. Setelah edit, jalankan `npm run bundle`, `npm run check`, lalu `opencode reload`; bila versi/digest berubah, setujui dialog **Enable plugin** atau buka **Settings › Extensions › Plugins → Device Installer → Reload** (tidak perlu restart).

## Lisensi

MIT — lihat `LICENSE`.
