# Pesan Hampers

Aplikasi web penjualan hampers dengan katalog, checkout, dan panel penjual terpisah. Data tersimpan di SQLite dan aplikasi berjalan dengan Node.js 24 LTS. Mode SQLite lokal menggunakan modul bawaan Node.js.

## Menjalankan aplikasi

Di zsh, jalankan perintah berikut dari direktori proyek. Saat diminta, ketik password penjual yang sudah ditentukan. Input password tidak ditampilkan.

```sh
read -rs 'OWNER_PASSWORD?Password penjual: '
echo
export OWNER_PASSWORD
npm start
```

- Toko pembeli tersedia di [localhost:3000](http://127.0.0.1:3000/).
- Panel penjual tersedia di [localhost:3000/owner](http://127.0.0.1:3000/owner). Username awal adalah `hampers`.
- `OWNER_USERNAME`, `PORT`, `HOST`, dan `DB_PATH` dapat diatur melalui environment. SQLite menggunakan `data/hampers.sqlite` secara default. Untuk hosting di balik HTTPS, set `COOKIE_SECURE=1`.

## Alur yang tersedia

Pembeli mengisi kuantitas paket, data pemesan, dan opsi pengiriman atau pengambilan. Ringkasan pesanan bisa dibuka kembali lewat URL unik. Halaman status pembeli hanya menampilkan paket, total, dan status.

Penjual dapat melihat pesanan dan kontak pelanggan, menandai pembayaran secara manual, memperbarui status, membatalkan pesanan yang belum dibayar, serta menambah, mengubah, mengarsipkan, dan mengaktifkan kembali barang dan paket. Komposisi paket menggunakan satu unit untuk setiap komponen yang dipilih. Barang yang masih dipakai paket aktif dapat diarsipkan setelah komposisi diubah atau paket diarsipkan. Kuantitas yang tersedia langsung dikurangi saat pesanan dibuat. Pembatalan mengembalikan stok komponen dalam transaksi yang sama.

Katalog dan resep awal menggunakan data contoh. Biaya contoh untuk pengiriman adalah Rp20.000. Rencana di [PLAN.md](PLAN.md) mencakup tahap lanjutan seperti kedaluwarsa reservasi, akun pembeli, unggah bukti transfer, refund, serta kasir dan laporan POS lengkap.

Untuk memasang foto katalog, buka **Paket hampers**, pilih **Edit**, unggah JPG, PNG, atau WebP maksimal 5 MB secara lokal atau 4 MB di Vercel, lalu simpan. Foto dapat diganti dengan unggahan baru atau dihapus dari formulir yang sama.

## Deploy ke Vercel

Aplikasi memakai satu Vercel Function Node.js dengan Turso untuk penyimpanan produksi. Database Turso menyimpan paket, stok, pesanan, sesi penjual, dan foto. Mode lokal tetap memakai SQLite. Database produksi baru diisi katalog contoh. Isi database lokal, termasuk foto dan pesanan, memerlukan migrasi terpisah.

1. Masuk ke [Vercel](https://vercel.com/login) dan pilih tim tujuan. Untuk toko komersial, Vercel mensyaratkan paket Pro atau Enterprise sesuai [Fair Use Guidelines](https://vercel.com/docs/limits/fair-use-guidelines).
2. Siapkan database di [Turso](https://app.turso.tech/) dan buat token dengan akses tulis untuk database tersebut.
3. Dari direktori proyek, jalankan `npx vercel link` untuk memilih atau membuat proyek.
4. Atur variabel berikut di **Project → Settings → Environment Variables**. Gunakan database terpisah bila mengaktifkan deployment Preview.
   - `TURSO_DATABASE_URL` dengan URL database Turso.
   - `TURSO_AUTH_TOKEN` dengan token akses tulis.
   - `OWNER_PASSWORD` dengan password produksi baru. `OWNER_USERNAME` opsional dan menggunakan `hampers` secara bawaan.
   - Untuk login reseller, isi `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, dan `FIREBASE_APP_ID` dari konfigurasi aplikasi web Firebase. Tambahkan hostname produksi Vercel ke **Authentication → Settings → Authorized domains** di Firebase.
5. Jalankan `npx vercel --prod`. Setelah URL muncul, buka katalog dan `/owner`. Uji foto, checkout, lalu cek bahwa pesanan masuk ke panel penjual.

Folder `data/` dan file `.env` dikecualikan dari unggahan. Jangan masukkan token atau password ke Git.

## Hosting gratis dengan Cloudflare Workers

Cloudflare Workers Free menjalankan aplikasi dan SQLite Durable Objects menyimpan katalog, stok, foto, sesi penjual, dan pesanan. Subdomain `workers.dev` tersedia tanpa membeli domain. Penggunaan mengikuti kuota paket gratis. [Kuota Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Kuota database](https://developers.cloudflare.com/durable-objects/platform/pricing/)

1. Masuk melalui `npx wrangler login` dengan akun Cloudflare tujuan.
2. Simpan password baru penjual di file privat `.env.cloudflare` sebagai `OWNER_PASSWORD`. `OWNER_USERNAME` opsional dan menggunakan `hampers` secara bawaan.
3. Instal dependensi dengan `npm ci`. Jalankan `npx wrangler deploy --secrets-file .env.cloudflare` dari folder proyek.
4. Buka URL yang ditampilkan Wrangler dan periksa katalog, login `/owner`, foto paket, serta checkout.

Database Cloudflare baru diisi katalog contoh. Data SQLite lokal memerlukan migrasi terpisah. File `.env.cloudflare` dikecualikan dari Git dan bukan bagian dari aset publik.

## Portal reseller di localhost

1. Buka [Firebase Console](https://console.firebase.google.com/), pilih proyek pengembangan, lalu daftarkan aplikasi web di **Project settings → General → Your apps**. Salin empat nilai dari objek `firebaseConfig`.
2. Di **Authentication → Sign-in method**, aktifkan **Google** dan pilih email dukungan proyek jika diminta. Di **Authentication → Settings → Authorized domains**, tambahkan `localhost` jika belum terdaftar.
3. Buat file privat `.env` dengan konfigurasi di bawah, jalankan `npm start`, lalu buka [localhost:3000/login](http://localhost:3000/login). Klik **Masuk dengan Google** dan pilih akun Google untuk pengajuan reseller. Isi username dan nomor WhatsApp. Server memverifikasi token Firebase dengan kunci publik Google.

   ```dotenv
   OWNER_PASSWORD=isi_password_penjual
   FIREBASE_API_KEY=nilai_apiKey
   FIREBASE_AUTH_DOMAIN=nilai_authDomain
   FIREBASE_PROJECT_ID=nilai_projectId
   FIREBASE_APP_ID=nilai_appId
   # Opsional. Instruksi ditampilkan untuk pesanan yang menunggu pembayaran.
   RESELLER_PAYMENT_INSTRUCTIONS="Hubungi kami untuk konfirmasi pembayaran dan ongkir."
   ```

4. Buka [localhost:3000/owner](http://localhost:3000/owner), lalu setujui akun di menu **Reseller**. Di **Catalog**, isi **Harga reseller** pada paket yang ingin ditawarkan.
5. Di [localhost:3000/reseller](http://localhost:3000/reseller), reseller dapat memesan untuk pengambilan atau pengiriman ke penerima, lalu melihat rincian dan status di **Riwayat pesanan**. Owner memprosesnya melalui menu **Order** dan bisa memfilter sumber **Reseller**.
