/**
 * AntrianTemplate.gs — tambahan untuk project Apps Script "programru"
 * (sistem agent Rejeki Utama / Nexora)
 *
 * MASALAH YANG DIPERBAIKI
 * Tab Antrian menumpuk pesan berstatus "menunggu" dan tidak pernah terkirim.
 * Per 9 Des 2026: 71 pesan (owner 22, aron 31, jari 14, makruf 3, septian 1),
 * yang tertua sejak 4 Nov 2026.
 *
 * PENYEBABNYA, dari pola data pengiriman:
 * dari 153 pesan yang pernah terkirim, hanya 1 yang terkirim di bawah 1 jam;
 * 108 terkirim setelah LEBIH dari 24 jam, dan selalu meledak serentak
 * (semua pesan owner tanggal 5 Des terkirim bersamaan jam 6 Des 03:34:05-29).
 * Itu ciri khas jendela 24 jam WhatsApp Cloud API: pesan teks bebas hanya
 * boleh dikirim dalam 24 jam setelah penerima mengirim pesan. Di luar itu
 * wajib pakai template yang sudah disetujui Meta.
 *
 * Jadi antrian ini sebenarnya hanya bisa jalan kalau penerima kebetulan
 * menyapa bot lebih dulu. aron dan makruf TIDAK PERNAH sekali pun menyapa
 * bot, jadi antrian mereka tumbuh tiap hari tanpa pernah terkirim.
 *
 * Template-nya sendiri sudah siap: tab Pengaturan punya
 * AGENT_ANTRIAN_TEMPLATE = pemberitahuan_ru dan
 * AGENT_ANTRIAN_TEMPLATE_UTIL = pesan_tertunda_ru, dan tes sistem 7 Des
 * sudah menulis "Template WhatsApp: semua disetujui". Template itu yang
 * belum dipakai oleh pengirim antrian.
 *
 * YANG DILAKUKAN FILE INI
 * Mengirim template pembuka ke setiap orang yang punya pesan menunggu,
 * maksimal sekali sehari per orang. Template itu membuka jendela 24 jam;
 * begitu penerima membalas, pengirim antrian yang sudah ada akan
 * menguras pesannya seperti biasa. File ini TIDAK mengirim isi pesannya
 * sendiri, jadi tidak ada risiko pesan dobel.
 *
 * CARA PASANG
 *  1. Buka project programru -> + (File) -> Script -> nama "AntrianTemplate".
 *     Tempel seluruh isi file ini, lalu Simpan.
 *  2. Jalankan diagnosaAntrian(). Lihat Execution log: dia menyebut nama
 *     property mana yang ketemu dan mana yang kosong. JANGAN lanjut sebelum
 *     baris "Token WA" dan "Phone number id" terisi.
 *  3. Jalankan kirimNudgeAntrian() sekali. Cek WhatsApp penerima.
 *  4. Pasang trigger: ikon jam -> Add Trigger -> kirimNudgeAntrian,
 *     Time-driven, Day timer, 7am to 8am.
 *
 * Trigger memakai kode yang SUDAH DISIMPAN, jadi simpan dulu sebelum tes.
 */

var ANTRIAN_SHEET = 'Antrian';
var ANTRIAN_KOL = { waktu: 1, hp: 2, isi: 3, status: 4, terkirim: 5 };

// Nama property bisa beda-beda tergantung kapan sistem ini disetel, jadi
// dicari di beberapa kemungkinan daripada menebak satu nama lalu gagal
// dalam diam.
var KAND_TOKEN = ['WA_TOKEN', 'WA_ACCESS_TOKEN', 'WHATSAPP_TOKEN', 'META_TOKEN',
                  'FB_TOKEN', 'GRAPH_TOKEN', 'WA_PERMANENT_TOKEN'];
var KAND_PHONE = ['WA_PHONE_ID', 'WA_PHONE_NUMBER_ID', 'PHONE_NUMBER_ID',
                  'WA_NOMOR_ID', 'WA_FROM_ID', 'WABA_PHONE_ID'];
var KAND_SHEET = ['SPREADSHEET_ID', 'ID_SPREADSHEET', 'BUKU_ID', 'SHEET_ID'];

var GRAPH_VERSI = 'v21.0';
var BAHASA_TEMPLATE = 'id';       // ganti ke 'id_ID' kalau template disetel begitu
var JEDA_NUDGE_JAM = 20;          // jangan kirim template ke orang yang sama lebih cepat dari ini

function propPertama_(kandidat) {
  var p = PropertiesService.getScriptProperties();
  for (var i = 0; i < kandidat.length; i++) {
    var v = p.getProperty(kandidat[i]);
    if (v) return { nama: kandidat[i], nilai: v };
  }
  return null;
}

function bukuAntrian_() {
  var id = propPertama_(KAND_SHEET);
  var ss = id ? SpreadsheetApp.openById(id.nilai) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Spreadsheet tidak ketemu. Set property SPREADSHEET_ID.');
  var sh = ss.getSheetByName(ANTRIAN_SHEET);
  if (!sh) throw new Error('Tab "' + ANTRIAN_SHEET + '" tidak ada di ' + ss.getName());
  return sh;
}

/** Nama template pembuka, dibaca dari tab Pengaturan kalau ada. */
function namaTemplate_() {
  var p = PropertiesService.getScriptProperties();
  var dariProp = p.getProperty('AGENT_ANTRIAN_TEMPLATE_UTIL')
    || p.getProperty('AGENT_ANTRIAN_TEMPLATE');
  if (dariProp) return dariProp;
  try {
    var id = propPertama_(KAND_SHEET);
    var ss = id ? SpreadsheetApp.openById(id.nilai) : SpreadsheetApp.getActiveSpreadsheet();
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
  return 'pesan_tertunda_ru';
}

/** Siapa saja yang punya pesan menunggu, dan berapa banyak. */
function antrianMenunggu_() {
  var sh = bukuAntrian_();
  var akhir = sh.getLastRow();
  if (akhir < 2) return {};
  var v = sh.getRange(2, 1, akhir - 1, ANTRIAN_KOL.terkirim).getValues();
  var per = {};
  for (var i = 0; i < v.length; i++) {
    var status = String(v[i][ANTRIAN_KOL.status - 1] || '').trim().toLowerCase();
    if (status !== 'menunggu') continue;
    var hp = String(v[i][ANTRIAN_KOL.hp - 1] || '').replace(/\D/g, '');
    if (!hp) continue;
    if (!per[hp]) per[hp] = { jumlah: 0, tertua: null };
    per[hp].jumlah += 1;
    var w = v[i][ANTRIAN_KOL.waktu - 1];
    if (w instanceof Date && (!per[hp].tertua || w < per[hp].tertua)) per[hp].tertua = w;
  }
  return per;
}

function kirimTemplate_(hp, template) {
  var tok = propPertama_(KAND_TOKEN);
  var phone = propPertama_(KAND_PHONE);
  if (!tok || !phone) {
    throw new Error('Token atau phone number id WhatsApp tidak ketemu di Script Properties. '
      + 'Jalankan diagnosaAntrian() untuk melihat yang mana.');
  }
  var url = 'https://graph.facebook.com/' + GRAPH_VERSI + '/' + phone.nilai + '/messages';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + tok.nilai },
    payload: JSON.stringify({
      messaging_product: 'whatsapp',
      to: hp,
      type: 'template',
      template: { name: template, language: { code: BAHASA_TEMPLATE } },
    }),
  });
  var kode = res.getResponseCode();
  var body = res.getContentText();
  if (kode !== 200) {
    // Jangan diam. Justru karena kegagalan kirim tidak pernah dicatat,
    // antrian ini bisa menumpuk 5 minggu tanpa ada yang tahu.
    console.error('Template ke ' + hp + ' gagal (HTTP ' + kode + '): ' + body);
    return { ok: false, pesan: 'HTTP ' + kode + ' ' + body.slice(0, 300) };
  }
  return { ok: true, pesan: body.slice(0, 200) };
}

/** Fungsi yang dipasang di trigger harian. */
function kirimNudgeAntrian() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) { Logger.log('Sedang jalan di proses lain, dilewati.'); return; }
  try {
    var per = antrianMenunggu_();
    var hpList = Object.keys(per);
    if (!hpList.length) { Logger.log('Tidak ada pesan menunggu. Tidak ada yang dikirim.'); return; }

    var template = namaTemplate_();
    var p = PropertiesService.getScriptProperties();
    var sekarang = Date.now();
    var hasil = [];

    for (var i = 0; i < hpList.length; i++) {
      var hp = hpList[i];
      var kunci = 'NUDGE_TERAKHIR_' + hp;
      var lalu = Number(p.getProperty(kunci) || 0);
      if (lalu && (sekarang - lalu) < JEDA_NUDGE_JAM * 3600 * 1000) {
        hasil.push(hp + ': dilewati, sudah dikirim ' + Math.round((sekarang - lalu) / 3600000) + ' jam lalu');
        continue;
      }
      var r = kirimTemplate_(hp, template);
      if (r.ok) {
        p.setProperty(kunci, String(sekarang));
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
function diagnosaAntrian() {
  var baris = [];
  var tok = propPertama_(KAND_TOKEN);
  var phone = propPertama_(KAND_PHONE);
  var sheetId = propPertama_(KAND_SHEET);

  baris.push('Token WA         : ' + (tok ? 'ketemu di property "' + tok.nama + '" (OK)'
    : 'TIDAK KETEMU. Dicari: ' + KAND_TOKEN.join(', ')));
  baris.push('Phone number id  : ' + (phone ? phone.nilai + ' (property "' + phone.nama + '")'
    : 'TIDAK KETEMU. Dicari: ' + KAND_PHONE.join(', ')));
  baris.push('Spreadsheet id   : ' + (sheetId ? 'property "' + sheetId.nama + '" (OK)'
    : 'tidak ada, pakai spreadsheet aktif'));
  baris.push('Template dipakai : ' + namaTemplate_());
  baris.push('Bahasa template  : ' + BAHASA_TEMPLATE + ' (ganti ke id_ID kalau Meta menolak)');

  try {
    var per = antrianMenunggu_();
    var total = 0;
    var rincian = [];
    Object.keys(per).forEach(function (hp) {
      total += per[hp].jumlah;
      var t = per[hp].tertua ? Utilities.formatDate(per[hp].tertua, 'Asia/Jakarta', 'd MMM yyyy') : '-';
      rincian.push(hp + ' ' + per[hp].jumlah + 'x (tertua ' + t + ')');
    });
    baris.push('Pesan menunggu   : ' + total + (total ? ' -> ' + rincian.join(', ') : ''));
  } catch (e) {
    baris.push('Pesan menunggu   : GAGAL dibaca -> ' + e.message);
  }

  var trig = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'kirimNudgeAntrian';
  });
  baris.push('Trigger harian   : ' + (trig.length ? trig.length + ' terpasang (OK)'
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
 * bikin dia mematikan notifikasi. Yang statusnya diubah jadi "batal",
 * bukan dihapus, supaya jejaknya tetap ada.
 *
 * UBAH DULU dua konstanta di bawah, lalu Run. Jalan tanpa mengubah apa pun
 * kalau PRAKTIK_SAJA = true (bawaan) — baca dulu lognya sebelum dimatikan.
 */
function bersihkanAntrianBasi() {
  var LEBIH_TUA_DARI_HARI = 2;    // pesan lebih tua dari ini dianggap basi
  var PRAKTIK_SAJA = true;        // true = cuma melaporkan, tidak mengubah apa pun

  var sh = bukuAntrian_();
  var akhir = sh.getLastRow();
  if (akhir < 2) { Logger.log('Antrian kosong.'); return; }

  var batas = new Date(Date.now() - LEBIH_TUA_DARI_HARI * 24 * 3600 * 1000);
  var v = sh.getRange(2, 1, akhir - 1, ANTRIAN_KOL.terkirim).getValues();
  var kena = [];
  for (var i = 0; i < v.length; i++) {
    var status = String(v[i][ANTRIAN_KOL.status - 1] || '').trim().toLowerCase();
    if (status !== 'menunggu') continue;
    var w = v[i][ANTRIAN_KOL.waktu - 1];
    if (!(w instanceof Date) || w >= batas) continue;
    kena.push({ baris: i + 2, hp: v[i][ANTRIAN_KOL.hp - 1], waktu: w });
  }

  Logger.log((PRAKTIK_SAJA ? '[PRAKTIK SAJA] ' : '') + kena.length
    + ' pesan lebih tua dari ' + LEBIH_TUA_DARI_HARI + ' hari.');
  kena.slice(0, 20).forEach(function (k) {
    Logger.log('  baris ' + k.baris + '  ' + k.hp + '  '
      + Utilities.formatDate(k.waktu, 'Asia/Jakarta', 'd MMM yyyy HH:mm'));
  });
  if (kena.length > 20) Logger.log('  ... dan ' + (kena.length - 20) + ' lagi');

  if (PRAKTIK_SAJA) {
    Logger.log('Tidak ada yang diubah. Set PRAKTIK_SAJA = false kalau daftar di atas sudah benar.');
    return;
  }
  kena.forEach(function (k) {
    sh.getRange(k.baris, ANTRIAN_KOL.status).setValue('batal');
  });
  Logger.log(kena.length + ' pesan ditandai "batal".');
}
