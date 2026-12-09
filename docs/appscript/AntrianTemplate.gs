/**
 * AntrianTemplate.gs — tambahan untuk project Apps Script sistem agent RU
 * (project yang berisi core_tanganiPesan_ dan menulis tab Antrian di
 * spreadsheet "RU Agent Data", id 1Oa9zeWFTmvVJiF1_n_Y1dXlkWSdW2Mcj_tvECokmtGg)
 *
 * MASALAH YANG DIPERBAIKI
 * Tab Antrian menumpuk pesan berstatus "menunggu" dan tidak pernah terkirim.
 * Per 9 Des 2026: 71 pesan (owner 22, aron 31, jari 14, makruf 3, septian 1),
 * yang tertua sejak 4 Nov 2026.
 *
 * PENYEBABNYA — dua bukti yang saling menguatkan:
 *
 * 1) Dari data pengiriman: dari 153 pesan yang pernah terkirim, hanya 1 yang
 *    terkirim di bawah 1 jam; 108 terkirim setelah LEBIH dari 24 jam, dan
 *    selalu meledak serentak (semua pesan owner tanggal 5 Des terkirim
 *    bersamaan jam 6 Des 03:34:05-29).
 *
 * 2) Dari kode: pengirim WhatsApp satu-satunya, sendWhatsAppText_(), selalu
 *    mengirim payload type:"text". Tidak ada jalur type:"template".
 *
 * WhatsApp Cloud API hanya mengizinkan pesan teks bebas dalam 24 jam setelah
 * penerima mengirim pesan. Di luar itu wajib template yang sudah disetujui
 * Meta. Jadi antrian ini hanya bisa jalan kalau penerima kebetulan menyapa
 * bot lebih dulu. aron dan makruf TIDAK PERNAH sekali pun menyapa bot, jadi
 * antrian mereka tumbuh tiap hari tanpa pernah terkirim.
 *
 * Template-nya sendiri sudah siap: tab Pengaturan punya
 * AGENT_ANTRIAN_TEMPLATE = pemberitahuan_ru dan
 * AGENT_ANTRIAN_TEMPLATE_UTIL = pesan_tertunda_ru, dan tes sistem 7 Des sudah
 * menulis "Template WhatsApp: semua disetujui".
 *
 * YANG DILAKUKAN FILE INI
 * Mengirim template pembuka ke setiap orang yang punya pesan menunggu,
 * maksimal sekali sehari per orang. Template itu membuka jendela 24 jam;
 * begitu penerima membalas, pengirim antrian yang sudah ada akan menguras
 * pesannya seperti biasa. File ini TIDAK mengirim isi pesannya sendiri, jadi
 * tidak ada risiko pesan dobel.
 *
 * Semua nama fungsi diawali ant_ supaya tidak bentrok dengan fungsi yang
 * sudah ada di project (Apps Script memakai satu namespace global untuk
 * semua file; fungsi dengan nama sama akan saling menimpa tanpa peringatan).
 *
 * CARA PASANG
 *  1. Buka project agent -> + (File) -> Script -> nama "AntrianTemplate".
 *     Tempel seluruh isi file ini, lalu Simpan.
 *  2. Jalankan ant_diagnosa(). Lihat Execution log — semua baris harus OK.
 *  3. Jalankan ant_kirimNudge() sekali. Cek WhatsApp penerima.
 *  4. Pasang trigger: ikon jam -> Add Trigger -> ant_kirimNudge,
 *     Time-driven, Day timer, 7am to 8am.
 *
 * Trigger memakai kode yang SUDAH DISIMPAN, jadi simpan dulu sebelum tes.
 */

var ANT_BUKU_ID = '1Oa9zeWFTmvVJiF1_n_Y1dXlkWSdW2Mcj_tvECokmtGg'; // RU Agent Data
var ANT_SHEET = 'Antrian';
var ANT_KOL = { waktu: 1, hp: 2, isi: 3, status: 4, terkirim: 5 };
var ANT_JEDA_JAM = 20;          // jangan kirim template ke orang yang sama lebih cepat dari ini
var ANT_TEMPLATE_BAWAAN = 'pesan_tertunda_ru';
var ANT_BAHASA = 'id';          // ganti ke 'id_ID' kalau Meta menolak dengan galat bahasa

// Nama property ini dipastikan dari backend RU yang sudah jalan
// (getScriptSetting_/sendWhatsAppText_), bukan tebakan.
function ant_token_()  { return PropertiesService.getScriptProperties().getProperty('WA_ACCESS_TOKEN') || ''; }
function ant_phone_()  { return PropertiesService.getScriptProperties().getProperty('WA_PHONE_NUMBER_ID') || ''; }
function ant_versi_()  { return PropertiesService.getScriptProperties().getProperty('WA_GRAPH_VERSION') || 'v20.0'; }

/** Samakan format nomor dengan normalizeWaPhone_ di backend: 08xx -> 628xx. */
function ant_nomor_(hp) {
  var p = String(hp || '').replace(/[^\d]/g, '');
  if (p.indexOf('08') === 0) p = '62' + p.slice(1);
  return p;
}

function ant_buku_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || ANT_BUKU_ID;
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName(ANT_SHEET);
  if (!sh) {
    throw new Error('Tab "' + ANT_SHEET + '" tidak ada di ' + ss.getName()
      + '. File ini harus dipasang di project yang menulis tab Antrian, '
      + 'bukan di backend CRUD (RU AC DATABEST).');
  }
  return sh;
}

/** Nama template pembuka, dibaca dari tab Pengaturan kalau ada. */
function ant_namaTemplate_() {
  var p = PropertiesService.getScriptProperties();
  var dariProp = p.getProperty('AGENT_ANTRIAN_TEMPLATE_UTIL')
    || p.getProperty('AGENT_ANTRIAN_TEMPLATE');
  if (dariProp) return dariProp;
  try {
    var ss = ant_buku_().getParent();
    var sh = ss.getSheetByName('Pengaturan');
    if (sh) {
      var v = sh.getDataRange().getValues();
      for (var i = 0; i < v.length; i++) {
        var k = String(v[i][0] || '').trim();
        if (k === 'AGENT_ANTRIAN_TEMPLATE_UTIL' || k === 'AGENT_ANTRIAN_TEMPLATE') {
          var isi = String(v[i][1] || '').trim();
          if (isi) return isi;
        }
      }
    }
  } catch (e) { /* diabaikan, pakai bawaan */ }
  return ANT_TEMPLATE_BAWAAN;
}

/** Siapa saja yang punya pesan menunggu, dan berapa banyak. */
function ant_menunggu_() {
  var sh = ant_buku_();
  var akhir = sh.getLastRow();
  if (akhir < 2) return {};
  var v = sh.getRange(2, 1, akhir - 1, ANT_KOL.terkirim).getValues();
  var per = {};
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][ANT_KOL.status - 1] || '').trim().toLowerCase() !== 'menunggu') continue;
    var hp = ant_nomor_(v[i][ANT_KOL.hp - 1]);
    if (!hp) continue;
    if (!per[hp]) per[hp] = { jumlah: 0, tertua: null };
    per[hp].jumlah += 1;
    var w = v[i][ANT_KOL.waktu - 1];
    if (w instanceof Date && (!per[hp].tertua || w < per[hp].tertua)) per[hp].tertua = w;
  }
  return per;
}

/**
 * Kuota bulanan. Dibaca dan ditambah dengan kunci yang SAMA seperti
 * sendWhatsAppText_ di backend (WA_USAGE_yyyy_MM), supaya hitungannya tidak
 * bercabang dan kuota tidak terlampaui tanpa terlihat.
 */
function ant_kuota_() {
  var props = PropertiesService.getScriptProperties();
  var tz = 'Asia/Jakarta';
  try { tz = Session.getScriptTimeZone() || tz; } catch (e) {}
  var kunci = 'WA_USAGE_' + Utilities.formatDate(new Date(), tz, 'yyyy_MM');
  var batas = Number(props.getProperty('WA_BATAS_POS')
    || props.getProperty('WA_MONTHLY_FREE_LIMIT') || 1000);
  if (!batas || batas < 1) batas = 1000;
  return { kunci: kunci, pakai: Number(props.getProperty(kunci) || 0), batas: batas };
}

function ant_tambahKuota_() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) {}
  try {
    var k = ant_kuota_();
    PropertiesService.getScriptProperties().setProperty(k.kunci, String(k.pakai + 1));
    return k.pakai + 1;
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function ant_kirimTemplate_(hp, template) {
  var token = ant_token_(), phone = ant_phone_();
  if (!token) return { ok: false, pesan: 'WA_ACCESS_TOKEN belum diisi.' };
  if (!phone) return { ok: false, pesan: 'WA_PHONE_NUMBER_ID belum diisi.' };

  var k = ant_kuota_();
  if (k.pakai >= k.batas) {
    return { ok: false, pesan: 'Kuota WhatsApp bulan ini habis (' + k.pakai + '/' + k.batas + ').' };
  }

  var url = 'https://graph.facebook.com/' + ant_versi_() + '/' + phone + '/messages';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: ant_nomor_(hp),
      type: 'template',
      template: { name: template, language: { code: ANT_BAHASA } },
    }),
  });
  var kode = res.getResponseCode();
  var body = res.getContentText();
  if (kode < 200 || kode >= 300) {
    // Jangan diam. Justru karena kegagalan kirim tidak pernah dicatat,
    // antrian ini bisa menumpuk 5 minggu tanpa ada yang tahu.
    // Kalau galatnya menyebut jumlah parameter, berarti template
    // "pesan_tertunda_ru" punya variabel di body-nya dan perlu components.
    console.error('Template ke ' + hp + ' gagal (HTTP ' + kode + '): ' + body);
    return { ok: false, pesan: 'HTTP ' + kode + ' ' + body.slice(0, 300) };
  }
  ant_tambahKuota_();
  return { ok: true, pesan: body.slice(0, 200) };
}

/** Fungsi yang dipasang di trigger harian. */
function ant_kirimNudge() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) { Logger.log('Sedang jalan di proses lain, dilewati.'); return; }
  try {
    var per = ant_menunggu_();
    var daftar = Object.keys(per);
    if (!daftar.length) { Logger.log('Tidak ada pesan menunggu. Tidak ada yang dikirim.'); return 'kosong'; }

    var template = ant_namaTemplate_();
    var props = PropertiesService.getScriptProperties();
    var sekarang = Date.now();
    var hasil = [];

    for (var i = 0; i < daftar.length; i++) {
      var hp = daftar[i];
      var kunci = 'ANT_NUDGE_' + hp;
      var lalu = Number(props.getProperty(kunci) || 0);
      if (lalu && (sekarang - lalu) < ANT_JEDA_JAM * 3600 * 1000) {
        hasil.push(hp + ': dilewati, template sudah dikirim '
          + Math.round((sekarang - lalu) / 3600000) + ' jam lalu');
        continue;
      }
      var r = ant_kirimTemplate_(hp, template);
      if (r.ok) {
        props.setProperty(kunci, String(sekarang));
        hasil.push(hp + ': template terkirim (' + per[hp].jumlah + ' pesan menunggu)');
      } else {
        hasil.push(hp + ': GAGAL -> ' + r.pesan);
      }
      Utilities.sleep(800); // jangan membanjiri Graph API
    }

    var ringkas = hasil.join('\n');
    Logger.log(ringkas);
    return ringkas;
  } finally {
    lock.releaseLock();
  }
}

/** Jalankan ini kalau antrian masih tidak jalan. Tidak mengirim apa pun. */
function ant_diagnosa() {
  var baris = [];
  baris.push('WA_ACCESS_TOKEN    : ' + (ant_token_() ? 'terisi (OK)' : 'KOSONG'));
  baris.push('WA_PHONE_NUMBER_ID : ' + (ant_phone_() || 'KOSONG'));
  baris.push('WA_GRAPH_VERSION   : ' + ant_versi_());

  var k = ant_kuota_();
  baris.push('Kuota bulan ini    : ' + k.pakai + '/' + k.batas
    + (k.pakai >= k.batas ? '  <- HABIS, tidak akan mengirim' : '  (OK)'));

  try {
    baris.push('Template dipakai   : ' + ant_namaTemplate_());
    baris.push('Bahasa template    : ' + ANT_BAHASA + ' (ganti ke id_ID kalau Meta menolak)');
    var per = ant_menunggu_();
    var total = 0, rincian = [];
    Object.keys(per).forEach(function (hp) {
      total += per[hp].jumlah;
      var t = per[hp].tertua ? Utilities.formatDate(per[hp].tertua, 'Asia/Jakarta', 'd MMM yyyy') : '-';
      rincian.push(hp + ' ' + per[hp].jumlah + 'x (tertua ' + t + ')');
    });
    baris.push('Pesan menunggu     : ' + total + (total ? '\n                     ' + rincian.join('\n                     ') : ''));
  } catch (e) {
    baris.push('Tab Antrian        : GAGAL -> ' + e.message);
  }

  var trig = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'ant_kirimNudge';
  });
  baris.push('Trigger harian     : ' + (trig.length ? trig.length + ' terpasang (OK)'
    : 'BELUM ADA <- pasang lewat ikon jam'));

  var hasil = baris.join('\n');
  Logger.log(hasil);
  return hasil;
}

/**
 * Buang pesan antrian yang sudah basi supaya tidak membanjiri penerima
 * begitu jendela 24 jamnya terbuka.
 *
 * Contohnya antrian aron: 31 pesan "Absen masuk belum tercatat" dari 4 Nov
 * sampai sekarang. Mengirim semuanya hari ini tidak ada gunanya dan cuma
 * bikin dia mematikan notifikasi. Statusnya diubah jadi "batal", bukan
 * dihapus, supaya jejaknya tetap ada.
 *
 * Jalan tanpa mengubah apa pun selama PRAKTIK_SAJA = true (bawaan).
 * Baca dulu lognya, baru matikan.
 */
function ant_bersihkanBasi() {
  var LEBIH_TUA_DARI_HARI = 2;
  var PRAKTIK_SAJA = true;

  var sh = ant_buku_();
  var akhir = sh.getLastRow();
  if (akhir < 2) { Logger.log('Antrian kosong.'); return; }

  var batas = new Date(Date.now() - LEBIH_TUA_DARI_HARI * 24 * 3600 * 1000);
  var v = sh.getRange(2, 1, akhir - 1, ANT_KOL.terkirim).getValues();
  var kena = [];
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][ANT_KOL.status - 1] || '').trim().toLowerCase() !== 'menunggu') continue;
    var w = v[i][ANT_KOL.waktu - 1];
    if (!(w instanceof Date) || w >= batas) continue;
    kena.push({ baris: i + 2, hp: v[i][ANT_KOL.hp - 1], waktu: w });
  }

  Logger.log((PRAKTIK_SAJA ? '[PRAKTIK SAJA] ' : '') + kena.length
    + ' pesan lebih tua dari ' + LEBIH_TUA_DARI_HARI + ' hari.');
  kena.slice(0, 20).forEach(function (x) {
    Logger.log('  baris ' + x.baris + '  ' + x.hp + '  '
      + Utilities.formatDate(x.waktu, 'Asia/Jakarta', 'd MMM yyyy HH:mm'));
  });
  if (kena.length > 20) Logger.log('  ... dan ' + (kena.length - 20) + ' lagi');

  if (PRAKTIK_SAJA) {
    Logger.log('Tidak ada yang diubah. Set PRAKTIK_SAJA = false kalau daftar di atas sudah benar.');
    return;
  }
  kena.forEach(function (x) { sh.getRange(x.baris, ANT_KOL.status).setValue('batal'); });
  Logger.log(kena.length + ' pesan ditandai "batal".');
}
