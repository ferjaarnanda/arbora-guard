# ARBORA-GUARD: Interactive 3D Showcase

Showcase 3D interaktif perangkat IoT **ARBORA-GUARD**: node sensor *all-in-one* tanpa kamera, bertenaga surya *off-grid*, dengan **Edge-AI ESP32-S3** dan komunikasi **LoRa 433 MHz** untuk deteksi dini pembalakan liar dan kebakaran hutan.

---

## Cara Menjalankan

Pastikan **Node.js >= 18** terpasang.

```bash
npm install
npm run dev
```

Buka URL lokal Vite (default `http://127.0.0.1:5173/`).

---

## Cara Build & Regenerasi Model 3D

- **Production build** (output di `dist/`):
  ```bash
  npm run build
  npm run preview
  ```
- **Regenerasi model 3D Draco GLB** (`public/models/arbora-guard.glb`, sekitar 3,93 MB):
  ```bash
  npm run build:model
  ```

---

## Catatan Deploy ke Vercel

Proyek ini siap di-deploy ke **Vercel** sebagai static Vite app (belum di-push atau di-deploy secara otomatis):

1. Hubungkan repositori ke Vercel atau jalankan `vercel` dari direktori proyek.
2. Pengaturan build Vercel (preset **Vite**):
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. **Konsistensi Path & Huruf Besar-Kecil (Linux/Vercel)**:
   Seluruh aset statis berada di `public/` dan dipanggil menggunakan path absolut huruf kecil yang identik di `dist/`:
   - `/models/arbora-guard.glb` -> `dist/models/arbora-guard.glb`
   - `/draco/draco_decoder.js`, `/draco/draco_decoder.wasm`, `/draco/draco_wasm_wrapper.js` -> `dist/draco/`
   - `/assets/arbora-guard-logo-transparent.png` -> `dist/assets/arbora-guard-logo-transparent.png`
   - `/favicon/favicon.ico`, `/favicon/icon-512.png` -> `dist/favicon/`

---

## Fitur Utama

- **Layout CSS Grid Tanpa Tumpang Tindih**: Area header, kolom teks kiri, panggung 3D aman (tepat di antara header dan toolbar), kolom panel kanan (detail atau tur), serta baris toolbar bawah terpisah secara struktural. Hanya satu panel besar tampil sekaligus.
- **Responsif Mobile (390x844 & 360x740)**: Navbar ringkas dengan tombol menu hamburger (berisi navigasi + filter subsistem + jeda putar), panel detail & kartu tur sebagai *bottom sheet* (maks. 45% tinggi layar) dengan handle geser dan tombol tutup X, serta toolbar 4 ikon (`>= 44px`).
- **21 Hotspot Objek Bernama**: *Hover* menampilkan *outline* tipis `#74B892` dan tooltip Level 1; klik menerbangkan kamera (*fly-to*) ke komponen dan membuka panel detail Level 2 (tutup lewat tombol X atau tombol `Esc`).
- **Exploded View Auto-Framing**: Jarak pisah komponen ringkas dengan penyesuaian jarak kamera otomatis (*bounding box*) agar tutup casing dan seluruh komponen tetap di dalam layar.
- **Mode Panorama Hutan (Toggle On/Off)**: Lantai hutan organik berakar banir, rumput *InstancedMesh* bergoyang halus (6000 desktop / 2000 mobile), batu, pakis, langit senja/subuh bergradasi, siluet pepohonan jauh, *light shafts* tipis, daun jatuh pelan, dan *establishing shot* dolly-in saat awal dibuka (dapat di-skip). Default ON di desktop, OFF di mobile, tersimpan aman di `localStorage`.
- **Rendering PBR Realistis**: Tone mapping **AgX**, `SRGBColorSpace`, **GTAO** (*ambient occlusion* / bayangan kontak), **OutlinePass** tipis tanpa *bloom* saat *hover*, *clearcoat* kaca panel surya, dan *anisotropy* 16x.

---

## Daftar 21 Objek GLB

`enclosure_body`, `enclosure_lid`, `solar_panel`, `antenna_lora`, `acoustic_membrane`, `ratchet_strap_top`, `ratchet_strap_bottom`, `louver_vent`, `pcb_esp32s3`, `mic_inmp441`, `imu_mpu6050`, `aluminum_plate`, `sensor_bme280`, `sensor_gas`, `mosfet_irlz44n`, `module_lora_sx1278`, `battery_18650_a`, `battery_18650_b`, `charger_cn3791`, `ldo_ht7333`, `tree_trunk`.
