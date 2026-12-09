/**
 * AgentAntrian.gs — modul agent "ANTQ": penyapu tab Antrian
 *
 * Tambahkan sebagai file .gs baru di project backend POS yang sama dengan
 * AgentCore. core_modul_() menemukannya otomatis karena namanya berpola
 * agentModul_<KODE>, dan PENJADWAL_AGENT membaca core_semuaJadwal_() setiap
 * kali jalan, jadi jadwalnya langsung ikut tanpa perlu trigger baru.
 *
 * ── MASALAH ────────────────────────────────────────────────────────────────
 * Per 9 Des 2026 tab Antrian menahan 71 pesan berstatus "menunggu":
 * owner 22, aron 31, jari 14, makruf 3, septian 1. Yang tertua 4 Nov 2026.
 *
 * Pengaman ANTRIAN_MAKS_HARI sudah ada, tapi hanya dievaluasi di dalam
 * core_kirimAntrian_(), dan fungsi itu hanya dipanggil dari
 * core_tanganiPesan_() — yaitu HANYA saat penerima mengirim pesan. Jadi
 * pengaman itu menuntut balasan yang justru tidak pernah datang:
 *
 *   - aron & makruf tidak pernah sekali pun membalas bot, jadi tidak satu pun
 *     pesan mereka pernah kedaluwarsa sejak 4 November.
 *   - owner sudah menerima isinya lewat tg_cermin_ (Telegram), jadi tidak ada
 *     alasan membalas nudge WhatsApp. Salinan WA-nya menumpuk selamanya.
 *
 * Akibatnya tes sistem selalu merah di baris "Pesan tertahan (Antrian)", dan
 * karena selalu merah, masalah lain yang muncul di sana jadi tidak kelihatan.
 *
 * ── YANG DILAKUKAN MODUL INI ───────────────────────────────────────────────
 * 1. Menyapu tab Antrian tiap pagi: baris "menunggu" yang lebih tua dari
 *    ANTRIAN_MAKS_HARI ditandai "kedaluwarsa" — pengaman yang sudah ada,
 *    sekarang berjalan tanpa menunggu balasan siapa pun.
 * 2. Pesan yang sifatnya kedaluwarsa dalam sehari (pengingat absen, rekap
 *    harian, absensi pagi) disapu lebih cepat lewat ANTRIAN_MAKS_HARI_HARIAN.
 *    Pengingat "absen masuk belum tercatat" tidak ada gunanya dikirim besok.
 * 3. Perintah WhatsApp "ANTRIAN" untuk melihat isi antrian, dan
 *    "SAPU ANTRIAN" untuk menyapu manual saat itu juga.
 *
 * Modul ini TIDAK mengirim WhatsApp dan tidak mengubah baris berstatus
 * "terkirim". Hanya mengubah "menunggu" -> "kedaluwarsa".
 *
 * ── PASANG ─────────────────────────────────────────────────────────────────
 * 1. Project backend POS -> + (File) -> Script -> nama "AgentAntrian".
 *    Tempel file ini, Simpan.
 * 2. Jalankan ANTQ_CEK() — laporan saja, tidak mengubah apa pun. Baca lognya.
 * 3. Jalankan ANTQ_SAPU_ANTRIAN() sekali untuk membersihkan tumpukan lama.
 * 4. Jalankan PASANG_SEMUA_JADWAL() supaya penanda jadwalnya tertata.
 *
 * Kalau file AntrianTemplate.gs dari percakapan sebelumnya sudah ditempel,
 * HAPUS file itu: isinya menduplikasi core_kirimTeks_() yang sudah benar.
 */

// Berapa hari pesan antrian masih dianggap berlaku. Nilai bawaan mengikuti
// ANTRIAN_MAKS_HARI yang sudah dipakai core_kirimAntrian_, supaya tidak ada
// dua angka yang berbeda untuk hal yang sama.
function antq_maksHari_() { return Number(core_setting_("ANTRIAN_MAKS_HARI", "3")) || 3; }

// Pesan harian kedaluwarsa jauh lebih cepat: pengingat absen pagi ini tidak
// berguna dikirim besok, apalagi lima minggu kemudian.
function antq_maksHariHarian_() { return Number(core_setting_("ANTRIAN_MAKS_HARI_HARIAN", "1")) || 1; }

var ANTQ_POLA_HARIAN = /absen masuk hari ini belum tercatat|absensi pagi|laporan kerja|tagihan supplier jatuh tempo|saldo kas kecil tinggal|tes sistem/i;

/** Umur baris antrian dalam milidetik epoch, 0 kalau waktunya tak terbaca. */
function antq_waktu_(r) {
  if (r.waktu instanceof Date) return r.waktu.getTime();
  var t = Date.parse(String(r.waktu || "").replace(" ", "T") + "+07:00");
  return isNaN(t) ? 0 : t;
}

function antq_menunggu_() {
  return core_bacaTab_("Antrian").filter(function (r) {
    return core_teks_(r.status).toLowerCase() === "menunggu";
  });
}

/** Nama orang dari tab Kontak, supaya laporannya enak dibaca. */
function antq_nama_(hp) {
  var k = core_kontak_(hp);
  return k && k.nama ? k.nama : core_hp_(hp);
}

/**
 * Penyapu. Dipanggil jadwal harian, atau manual.
 * Mengembalikan ringkasan teks.
 */
function ANTQ_SAPU_ANTRIAN() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return "Sedang berjalan di proses lain.";
  try {
    var tunggu = antq_menunggu_();
    if (!tunggu.length) return "Antrian bersih, tidak ada pesan menunggu.";

    var skrg = Date.now();
    var batasUmum = skrg - antq_maksHari_() * 86400000;
    var batasHarian = skrg - antq_maksHariHarian_() * 86400000;
    var perOrang = {}, disapu = 0, sisa = 0;

    tunggu.forEach(function (r) {
      var t = antq_waktu_(r);
      if (!t) return;                                   // waktu tak terbaca: jangan disentuh
      var harian = ANTQ_POLA_HARIAN.test(core_teks_(r.isi));
      var batas = harian ? batasHarian : batasUmum;
      if (t >= batas) { sisa++; return; }
      core_ubahBaris_("Antrian", r._row, { status: "kedaluwarsa", terkirim: core_sekarang_() });
      var hp = core_hp_(r.hp);
      perOrang[hp] = (perOrang[hp] || 0) + 1;
      disapu++;
    });

    if (!disapu) return "Tidak ada pesan yang perlu disapu. " + sisa + " masih berlaku.";

    var rincian = Object.keys(perOrang).map(function (hp) {
      return antq_nama_(hp) + " " + perOrang[hp];
    }).join(", ");
    var ringkas = disapu + " pesan kedaluwarsa disapu (" + rincian + "). Sisa menunggu: " + sisa + ".";
    core_catat_("ANTQ", "selesai", ringkas);
    Logger.log(ringkas);
    return ringkas;
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** Laporan isi antrian. Tidak mengubah apa pun. */
function antq_laporan_() {
  var tunggu = antq_menunggu_();
  if (!tunggu.length) return "✅ Antrian bersih, tidak ada pesan tertahan.";

  var per = {};
  tunggu.forEach(function (r) {
    var hp = core_hp_(r.hp);
    if (!per[hp]) per[hp] = { n: 0, tertua: 0, harian: 0 };
    per[hp].n++;
    var t = antq_waktu_(r);
    if (t && (!per[hp].tertua || t < per[hp].tertua)) per[hp].tertua = t;
    if (ANTQ_POLA_HARIAN.test(core_teks_(r.isi))) per[hp].harian++;
  });

  var L = ["*Pesan tertahan di Antrian: " + tunggu.length + "*"];
  Object.keys(per).sort(function (a, b) { return per[b].n - per[a].n; }).forEach(function (hp) {
    var p = per[hp];
    var umur = p.tertua ? Math.floor((Date.now() - p.tertua) / 86400000) : 0;
    L.push("• " + antq_nama_(hp) + ": " + p.n + " pesan"
      + (p.tertua ? ", tertua " + umur + " hari" : "")
      + (p.harian ? " (" + p.harian + " pengingat harian)" : ""));
  });
  L.push("");
  L.push("Pesan di luar masa berlaku disapu otomatis tiap pagi. Balas *SAPU ANTRIAN* untuk menyapu sekarang.");
  return L.join("\n");
}

/** LAPORAN SAJA, dijalankan dari editor. Tidak mengubah apa pun. */
function ANTQ_CEK() {
  Logger.log("Masa berlaku umum   : " + antq_maksHari_() + " hari (ANTRIAN_MAKS_HARI)");
  Logger.log("Masa berlaku harian : " + antq_maksHariHarian_() + " hari (ANTRIAN_MAKS_HARI_HARIAN)");
  Logger.log(antq_laporan_().replace(/\*/g, ""));

  var tunggu = antq_menunggu_();
  var skrg = Date.now();
  var akanDisapu = tunggu.filter(function (r) {
    var t = antq_waktu_(r);
    if (!t) return false;
    var batas = skrg - (ANTQ_POLA_HARIAN.test(core_teks_(r.isi))
      ? antq_maksHariHarian_() : antq_maksHari_()) * 86400000;
    return t < batas;
  });
  Logger.log("");
  Logger.log("Kalau ANTQ_SAPU_ANTRIAN dijalankan sekarang: " + akanDisapu.length
    + " dari " + tunggu.length + " akan ditandai kedaluwarsa.");
  akanDisapu.slice(0, 15).forEach(function (r) {
    Logger.log("  baris " + r._row + "  " + antq_nama_(r.hp) + "  "
      + String(r.waktu).slice(0, 16) + "  " + core_teks_(r.isi).replace(/\s+/g, " ").slice(0, 60));
  });
  if (akanDisapu.length > 15) Logger.log("  ... dan " + (akanDisapu.length - 15) + " lagi");
}

function agentModul_ANTQ() {
  return {
    kode: "ANTQ",
    nama: "Antrian",
    perintah: [
      { pola: /^antrian$/i, contoh: "ANTRIAN", keterangan: "lihat pesan yang tertahan",
        peran: ["owner"], baca: true,
        jalankan: function () { return antq_laporan_(); } },
      { pola: /^sapu\s+antrian$/i, contoh: "SAPU ANTRIAN", keterangan: "sapu pesan antrian yang sudah kedaluwarsa",
        peran: ["owner"],
        jalankan: function () { return ANTQ_SAPU_ANTRIAN(); } },
    ],
    jadwal: [{ fungsi: "ANTQ_SAPU_ANTRIAN", jam: 5, menit: 40 }],
  };
}
