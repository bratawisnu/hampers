# Rencana produk dan implementasi Pesan Hampers

Pesan Hampers adalah aplikasi web untuk menjual paket hampers. Pembeli dapat memilih paket, mengetahui biaya sebelum checkout, dan memantau pesanan. Penjual dapat mengelola produk, merekap barang dan harga per item, serta memproses pesanan dengan data pelanggan yang diperlukan untuk pemenuhan.

## Ruang lingkup rilis awal

Asumsi kerja untuk rancangan awal adalah satu toko, satu lokasi stok, transaksi dalam rupiah, dan dua peran. Pembeli bisa melihat katalog tanpa akun dan masuk saat checkout. Penjual menggunakan akun internal. Pembayaran awal melalui transfer dengan verifikasi penjual. Pemenuhan mendukung pengambilan di toko dan pengiriman dengan tarif serta area layanan yang dikonfigurasi penjual.

| Area | Pembeli | Penjual |
| --- | --- | --- |
| Katalog | Cari dan filter paket, lihat foto, isi, harga, dan ketersediaan | Kelola kategori, SKU, paket, komponen, harga modal, harga jual, dan status tayang |
| Keranjang dan checkout | Ubah kuantitas, isi data pemesan dan penerima, pilih metode pemenuhan, lihat total, kirim pesanan | Buat pesanan manual untuk transaksi dari toko atau kanal lain melalui aturan harga dan stok yang sama |
| Pesanan | Lihat nomor, ringkasan, instruksi bayar, dan status pesanan sendiri | Lihat antrean, detail pelanggan, dan riwayat status. Proses pembayaran, persiapan, pengiriman, dan pembatalan |
| Pembayaran | Kirim bukti transfer dan lihat status verifikasi | Verifikasi nominal dan referensi, catat pembayaran transaksi manual, terbitkan struk dan rekap kas |
| Inventaris | Lihat ketersediaan paket | Catat stok masuk, penyesuaian dengan alasan, opname, dan mutasi stok |
| Pelaporan | Lihat riwayat belanja sendiri | Filter dan ekspor rekap barang, penjualan, pembayaran, dan pesanan ke CSV |

## Katalog, paket, dan stok

- Barang komponen memiliki SKU unik, nama, satuan dasar, harga modal per satuan, harga jual per satuan bila dijual lepas, dan saldo stok. Stok awal, barang masuk, serta selisih opname dicatat sebagai mutasi dengan waktu, petugas, dan alasan.
- Paket memiliki SKU, nama, foto, deskripsi, harga jual per paket, serta daftar komponen dan kuantitasnya. Penjual menetapkan harga jual paket. Estimasi modal paket berasal dari jumlah kuantitas komponen dikali harga modal per satuan. Simpan estimasi tersebut saat transaksi dicatat agar laporan historis konsisten.
- Rilis awal menggunakan paket yang dirakit dari stok komponen. Jumlah paket yang dapat dijual ditentukan oleh komponen dengan kapasitas terendah setelah dikurangi reservasi. Paket berbeda yang memakai komponen sama berbagi stok. Validasi checkout menjumlahkan kebutuhan komponen dari seluruh isi keranjang.
- Rekap barang menampilkan SKU, nama, satuan, stok fisik, stok dipesan, stok tersedia, harga modal per item, dan harga jual per item jika berlaku. Rekap paket menampilkan isi paket, harga jual, estimasi modal, dan jumlah terjual. Produk lama diarsipkan agar tetap dapat dirujuk oleh transaksi historis.

## Alur checkout dan operasional penjualan

1. Pembeli menambahkan paket ke keranjang dan mengisi nama serta kontak pemesan. Untuk pengiriman, pembeli memasukkan nama, kontak, dan alamat penerima. Pembeli dapat menambahkan ucapan dan catatan pemenuhan.
2. Server menghitung subtotal, diskon bila ada, dan ongkir dari aturan yang berlaku. Pembeli meninjau total sebelum mengirim pesanan. Jika harga atau ongkir berubah, pembeli meninjau ulang total terbaru sebelum konfirmasi.
3. Server membuat nomor pesanan unik, menyimpan rincian harga dan komponen, serta mereservasi stok dalam satu transaksi. Permintaan ulang dengan kunci yang sama mengembalikan pesanan yang sama. Setelah berhasil, pembeli melihat ringkasan, batas waktu, dan petunjuk pembayaran. Pesanan masuk ke antrean penjual.
4. Pembeli mengunggah bukti transfer. Penjual memeriksa pembayaran terhadap catatan penerimaan dana. Pengajuan yang diajukan sebelum batas bayar tetap mereservasi stok selama verifikasi hingga batas review yang ditentukan. Jika ditolak, pembeli dapat mengirim ulang selama pesanan masih aktif. Penjual melihat antrean verifikasi dan alasannya jika ditolak.
5. Penjual merakit paket setelah pembayaran terverifikasi. Saat barang diserahkan ke kurir atau diambil, sistem mengubah reservasi menjadi stok keluar. Penjual mencatat metode pemenuhan dan nomor resi bila tersedia. Pembeli melihat status terbaru di halaman pesanan.
6. Pesanan tanpa pembayaran yang sah kedaluwarsa sesuai tenggat dan melepas reservasi. Untuk pesanan yang sudah dibayar dan dibatalkan sebelum serah terima, penjual mencatat alasan, melepas reservasi, dan memproses pengembalian dana. Pengembalian barang setelah serah terima dicatat sebagai koreksi dengan pemeriksaan fisik sebelum stok ditambahkan kembali.

### Status dan aturan transaksi

| Objek | Status dan transisi |
| --- | --- |
| Pesanan | Menunggu pembayaran → Diproses → Siap dikirim atau Siap diambil → Dikirim atau Diambil → Selesai. Pesanan bisa kedaluwarsa atau dibatalkan sesuai kondisi pembayaran dan serah terima. |
| Pembayaran | Belum dibayar → Menunggu verifikasi → Lunas. Bukti dapat ditolak dengan alasan. Pembayaran lunas dapat masuk ke Refund diproses → Dikembalikan. |
| Stok | Tersedia → Direservasi → Keluar saat serah terima. Reservasi dilepas saat kedaluwarsa atau pembatalan sebelum serah terima. |

- Transaksi manual mencatat sumber penjualan, petugas, metode bayar, dan data pelanggan bila diperlukan. Penjualan tunai dengan barang langsung dibawa dapat mencatat pembayaran dan serah terima sekaligus. Transaksi manual mencegah stok negatif dan menghasilkan struk bernomor.
- Total pesanan dihitung dari jumlah kuantitas dikali harga satuan, dikurangi diskon, lalu ditambah ongkir. Simpan nilai uang dalam rupiah bulat dan hitung di server. Rilis awal mendukung diskon nominal yang dimasukkan penjual dengan alasan. Diskon dibatasi hingga subtotal.
- Perubahan katalog berlaku untuk transaksi berikutnya. Detail pesanan menyimpan snapshot nama produk, SKU, harga, isi paket, ongkir, dan diskon. Setelah transaksi tercatat, koreksi pembayaran atau stok dibuat sebagai catatan tambahan yang tertaut ke transaksi asal.
- Konfirmasi pembayaran, pelepasan reservasi, dan pengeluaran stok harus aman saat diproses ulang atau bersamaan. Sistem memeriksa status dan stok di basis data sebelum mengubahnya. Dana yang diterima setelah pesanan kedaluwarsa masuk ke antrean rekonsiliasi untuk diselesaikan penjual.
- Laporan membedakan nilai pesanan, dana terverifikasi, dan dana dikembalikan. Rekap kas mengelompokkan penerimaan dan pengembalian menurut tanggal transaksi dan metode bayar. Rekap penjualan dapat difilter berdasarkan tanggal, status, produk, serta kanal. Gunakan hari operasional Asia/Jakarta.

## Halaman dan data

| Area | Halaman utama |
| --- | --- |
| Pembeli | Katalog, detail paket, keranjang, checkout, pembayaran, dan riwayat pesanan |
| Penjual | Ringkasan operasional, pesanan dan detail pelanggan, kasir, barang dan paket, mutasi dan opname, pengaturan ongkir, serta laporan |

Data utama mencakup **Pengguna**, **Produk Komponen**, **Paket dan Komposisi**, **Saldo dan Mutasi Stok**, **Reservasi**, **Pesanan dan Baris Pesanan**, **Pembayaran dan Refund**, **Pemenuhan**, serta **Audit**. Data pemesan dan penerima disimpan pada pesanan agar penjual dapat menghubungi pembeli dan memenuhi pesanan meskipun data akun berubah. Ekspor operasional hanya menyertakan data pelanggan yang diperlukan.

Usulan teknis awal adalah satu aplikasi web responsif dengan basis data relasional seperti PostgreSQL untuk transaksi stok, pesanan, dan pembayaran. Gunakan penyimpanan privat untuk bukti bayar, serta pekerjaan terjadwal untuk kedaluwarsa reservasi. Pilihan framework dan hosting dapat ditetapkan saat memulai implementasi.

## Kebutuhan nonfungsional

- Periksa autentikasi, peran, dan kepemilikan pesanan di server. Penjual hanya dapat mengakses data operasional toko. Pembeli hanya dapat mengakses transaksi miliknya.
- Gunakan HTTPS, penyimpanan privat untuk bukti bayar, pembatasan ukuran dan tipe unggahan, serta pembatasan percobaan masuk. Hindari mencatat kontak, alamat, dan bukti pembayaran pada log aplikasi.
- Catat aktor, waktu, alasan, dan perubahan untuk harga, stok, pesanan, pembayaran, refund, dan ekspor data pelanggan. Tetapkan masa simpan data transaksi, data pelanggan, dan bukti pembayaran sebelum peluncuran.
- Rancang halaman untuk ponsel dan desktop dengan label formulir yang jelas, navigasi keyboard, serta pesan status yang dapat dipahami. Keranjang tetap tersedia setelah gagal checkout agar pembeli dapat memperbaiki input.
- Jadwalkan pencadangan basis data dan uji pemulihan. Pantau kegagalan pembuatan order, verifikasi pembayaran, kedaluwarsa reservasi, dan mutasi stok.

## Tahapan implementasi

| Tahap | Hasil yang ditargetkan |
| --- | --- |
| 1. Fondasi dan katalog | Autentikasi dua peran, skema data, katalog publik, dan pengelolaan SKU, komposisi, serta harga |
| 2. Inventaris dan checkout | Mutasi stok, ketersediaan paket, keranjang, tarif pengiriman, pembuatan pesanan, dan reservasi dengan kedaluwarsa |
| 3. Operasional penjual | Antrean pesanan, data pelanggan, verifikasi pembayaran, pelacakan pemenuhan, dan pembatalan serta refund |
| 4. Kasir dan laporan | Pesanan manual, metode bayar, struk, rekap barang dan harga, rekap penjualan dan kas, serta ekspor CSV |
| 5. Verifikasi dan peluncuran | Uji alur ujung ke ujung, akses antarperan, transaksi bersamaan, audit, dan pemulihan cadangan. Siapkan data awal dan lakukan uji penerimaan bersama penjual. |

Setelah rilis awal, cakupan dapat diperluas ke payment gateway, tarif kurir langsung, promo otomatis, pemindaian barcode, serta multi-outlet dan stok barang jadi.

## Kriteria penerimaan rilis awal

- Pembeli dapat memilih paket dan mengirim pesanan dengan total yang tepat. Penjual dapat melihat nomor pesanan, komposisi, data pemesan dan penerima, serta metode pemenuhan. Pembeli lain gagal mengakses pesanan itu.
- Dua checkout yang berebut komponen terakhir menghasilkan maksimal satu reservasi untuk stok tersebut. Pengiriman ulang checkout tidak menggandakan pesanan, dan reservasi yang kedaluwarsa kembali tersedia.
- Transfer berhasil dapat diverifikasi, paket dapat disiapkan dan diserahkan, serta mutasi stok keluar hanya tercatat sekali. Bukti transfer yang ditolak menampilkan alasan kepada pembeli. Pembatalan praserahterima melepaskan stok dan refund tercatat terpisah.
- Penjual dapat mencatat stok masuk dan selisih opname, menjual lewat kasir, mencetak struk, serta mengekspor rekap SKU dan harga per item. Stok dan laporan cocok dengan mutasi dan pembayaran pada data uji.
- Perubahan harga atau isi paket tidak mengubah struk maupun estimasi modal pesanan terdahulu. Rekap tanggal mengikuti waktu Asia/Jakarta.

## Keputusan yang perlu dikonfirmasi

- Model persediaan per komponen dan kebutuhan menyimpan paket yang sudah dirakit.
- Metode pembayaran saat peluncuran, tenggat transfer dan verifikasi, serta aturan pembatalan dan refund.
- Area pengiriman, tarif, jadwal pengambilan, dan waktu persiapan pesanan.
- Kebijakan diskon dan pajak yang berlaku untuk usaha, serta isi struk dan masa simpan data pelanggan.
