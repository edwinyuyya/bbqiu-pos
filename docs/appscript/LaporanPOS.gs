/**
 * LaporanPOS.gs — tambahan untuk project Apps Script "Checklist Pekerjaan BBQIU"
 *
 * Kenapa lewat Apps Script, bukan cron Vercel?
 * Telegram dari Apps Script sudah terbukti jalan (laporan checklist sampai
 * setiap hari). Laporan harian POS ikut jalur yang sama supaya tidak
 * bergantung pada cron Vercel maupun env Telegram di server POS.
 *
 * CARA PASANG (sekali saja):
 *  1. Buka Apps Script project checklist -> + (File) -> Script -> beri nama
 *     "LaporanPOS". Tempel seluruh isi file ini.
 *  2. Jalankan fungsi setelPOS() satu kali (tombol Run). Isi dulu dua
 *     konstanta di dalamnya.
 *  3. Jalankan diagnosaPOS() — hasilnya muncul di Execution log. Harus
 *     tertulis OK di semua baris.
 *  4. Jalankan kirimLaporanPOS() sekali untuk tes. Cek Telegram.
 *  5. Pasang trigger: ikon jam (Triggers) -> Add Trigger ->
 *     function kirimLaporanPOS, Time-driven, Day timer, 2am to 3am.
 *
 * Trigger memakai kode yang SUDAH DISIMPAN, jadi simpan dulu sebelum tes.
 */

// ---------------------------------------------------------------------------
// 1. SETEL SEKALI
// ---------------------------------------------------------------------------

/**
 * Isi dua nilai di bawah, lalu klik Run. Tombol Run tidak bisa mengirim
 * argumen, jadi nilainya ditulis langsung di sini. Setelah berhasil,
 * KOSONGKAN KEMBALI kedua nilai itu dan simpan, supaya secret-nya tidak
 * tertinggal di dalam kode.
 */
function setelPOS() {
  var POS_URL = '';          // contoh: https://bbqiu-pos.vercel.app
  var POS_CRON_SECRET = '';  // nilai CRON_SECRET dari Vercel (Settings -> Environment Variables)

  if (!POS_URL || !POS_CRON_SECRET) {
    throw new Error('Isi dulu POS_URL dan POS_CRON_SECRET di dalam fungsi setelPOS().');
  }
  PropertiesService.getScriptProperties().setProperties({
    POS_URL: POS_URL.replace(/\/+$/, ''),
    POS_CRON_SECRET: POS_CRON_SECRET,
  }, false);
  Logger.log('Tersimpan. Sekarang jalankan diagnosaPOS().');
}

// ---------------------------------------------------------------------------
// 2. AMBIL + KIRIM
// ---------------------------------------------------------------------------

/**
 * Nama property token/chat id bisa berbeda tergantung kapan project ini
 * disetel, jadi dicari di beberapa kemungkinan daripada menebak satu nama
 * lalu gagal dalam diam.
 */
var KANDIDAT_TOKEN = ['TELEGRAM_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TG_TOKEN', 'BOT_TOKEN'];
var KANDIDAT_CHAT = ['TELEGRAM_CHAT_ID', 'TG_CHAT_ID', 'CHAT_ID'];

function propPertama_(kandidat) {
  var p = PropertiesService.getScriptProperties();
  for (var i = 0; i < kandidat.length; i++) {
    var v = p.getProperty(kandidat[i]);
    if (v) return { nama: kandidat[i], nilai: v };
  }
  return null;
}

/**
 * Ambil laporan harian dari POS. tanggal opsional (YYYY-MM-DD) untuk
 * mengulang laporan hari tertentu; kosong = malam yang baru selesai.
 */
function ambilLaporanPOS_(tanggal) {
  var p = PropertiesService.getScriptProperties();
  var base = p.getProperty('POS_URL');
  var secret = p.getProperty('POS_CRON_SECRET');
  if (!base || !secret) {
    throw new Error('POS_URL / POS_CRON_SECRET belum diset. Jalankan setelPOS() dulu.');
  }

  // kirim=0 -> server tidak ikut mengirim, supaya pesannya tidak dobel.
  var url = base + '/api/cron/daily-report?kirim=0&key=' + encodeURIComponent(secret);
  if (tanggal) url += '&hari=' + encodeURIComponent(tanggal);

  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  var kode = res.getResponseCode();
  var teks = res.getContentText();

  if (kode === 401) {
    throw new Error('POS menolak (401). CRON_SECRET di Apps Script beda dengan yang di Vercel.');
  }
  if (kode !== 200) {
    throw new Error('POS balas HTTP ' + kode + ': ' + teks.slice(0, 300));
  }

  var data;
  try {
    data = JSON.parse(teks);
  } catch (e) {
    throw new Error('Balasan POS bukan JSON: ' + teks.slice(0, 300));
  }
  if (!data.message) {
    throw new Error('Balasan POS tidak berisi laporan: ' + teks.slice(0, 300));
  }
  return data;
}

/**
 * Telegram menolak seluruh pesan kalau tanda Markdown-nya tidak berpasangan,
 * dan nama menu bisa berisi tanda apa saja. Jadi pesan dikirim sebagai teks
 * biasa dan tanda bintangnya dibuang.
 */
function tanpaMarkdown_(s) {
  return String(s).replace(/\*/g, '');
}

function kirimTelegramPOS_(pesan) {
  var tok = propPertama_(KANDIDAT_TOKEN);
  var chat = propPertama_(KANDIDAT_CHAT);
  if (!tok || !chat) {
    throw new Error('Token/chat id Telegram tidak ditemukan di Script Properties.');
  }

  var tujuan = chat.nilai.split(',');
  var berhasil = 0;
  for (var i = 0; i < tujuan.length; i++) {
    var id = tujuan[i].trim();
    if (!id) continue;
    var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok.nilai + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      payload: JSON.stringify({ chat_id: id, text: pesan, disable_web_page_preview: true }),
    });
    if (res.getResponseCode() === 200) {
      berhasil++;
    } else {
      // Jangan diam. Inilah sebabnya dulu pesan hilang tanpa jejak.
      console.error('Telegram gagal untuk ' + id + ': ' + res.getContentText());
    }
  }
  if (!berhasil) throw new Error('Tidak ada pesan yang berhasil terkirim. Lihat Execution log.');
  return berhasil;
}

/** Fungsi yang dipasang di trigger harian (jam 2 pagi). */
function kirimLaporanPOS() {
  var data = ambilLaporanPOS_(null);

  // Hari tutup (Senin) atau benar-benar tidak ada transaksi: tidak perlu
  // mengirim apa-apa. Pesan "omzet Rp 0" setiap Senin cuma bikin laporan
  // lain jadi gampang dilewatkan.
  if (!data.bill) {
    Logger.log('Tidak ada bill pada ' + data.hari + ', laporan tidak dikirim.');
    return 'kosong';
  }

  var n = kirimTelegramPOS_(tanpaMarkdown_(data.message));
  Logger.log('Laporan ' + data.hari + ' terkirim ke ' + n + ' chat.');
  return 'ok';
}

/** Kirim ulang laporan hari tertentu. Ubah tanggalnya lalu Run. */
function kirimLaporanPOSManual() {
  var TANGGAL = '2026-12-06'; // YYYY-MM-DD, hari operasional
  var data = ambilLaporanPOS_(TANGGAL);
  kirimTelegramPOS_(tanpaMarkdown_(data.message));
  Logger.log('Laporan ' + data.hari + ' dikirim ulang.');
}

// ---------------------------------------------------------------------------
// 3. DIAGNOSA
// ---------------------------------------------------------------------------

/** Jalankan ini kalau laporan tidak muncul. Hasilnya di Execution log. */
function diagnosaPOS() {
  var p = PropertiesService.getScriptProperties();
  var baris = [];

  baris.push('POS_URL          : ' + (p.getProperty('POS_URL') || 'KOSONG <- jalankan setelPOS()'));
  baris.push('POS_CRON_SECRET  : ' + (p.getProperty('POS_CRON_SECRET') ? 'terisi (OK)' : 'KOSONG <- jalankan setelPOS()'));

  var tok = propPertama_(KANDIDAT_TOKEN);
  var chat = propPertama_(KANDIDAT_CHAT);
  baris.push('Token Telegram   : ' + (tok ? 'terisi di property "' + tok.nama + '" (OK)' : 'TIDAK DITEMUKAN'));
  baris.push('Chat id Telegram : ' + (chat ? chat.nilai + ' (property "' + chat.nama + '")' : 'TIDAK DITEMUKAN'));

  try {
    var data = ambilLaporanPOS_(null);
    baris.push('Panggil POS      : OK');
    baris.push('Hari operasional : ' + data.hari);
    baris.push('Bill / omzet     : ' + data.bill + ' bill, Rp ' + Number(data.omzet || 0).toLocaleString('id-ID'));
    baris.push('Channel di POS   : ' + data.channel
      + (data.channel === 'none' ? ' <- env Telegram di Vercel memang kosong; relay ini yang mengirim' : ''));
  } catch (e) {
    baris.push('Panggil POS      : GAGAL -> ' + e.message);
  }

  var trigger = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'kirimLaporanPOS';
  });
  baris.push('Trigger harian   : ' + (trigger.length ? trigger.length + ' terpasang (OK)' : 'BELUM ADA <- pasang lewat ikon jam'));

  var hasil = baris.join('\n');
  Logger.log(hasil);
  return hasil;
}
