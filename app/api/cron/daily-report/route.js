import { NextResponse } from 'next/server';
import { supabaseServer } from '../../../../lib/supabaseServer';
import { sendNotif, rupiahWA, channelNotif } from '../../../../lib/notify';

export const dynamic = 'force-dynamic';

const JAM_GANTI_HARI = 5; // bill sebelum jam 05.00 masih milik malam sebelumnya

// Hari operasional yang sedang/baru saja berjalan, dalam format YYYY-MM-DD WIB.
// Resto tutup jam 24.00 dan bill terakhir sering diselesaikan lewat tengah
// malam, jadi "hari" di laporan ini bukan hari kalender: batasnya jam 05.00.
function hariOperasionalSekarang() {
  const wib = new Date(Date.now() + 7 * 3600 * 1000 - JAM_GANTI_HARI * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

// Jendela waktu satu hari operasional: tanggal itu jam 05.00 WIB sampai
// tanggal berikutnya jam 05.00 WIB, dikembalikan sebagai ISO (UTC).
function jendela(tanggal) {
  const mulai = new Date(`${tanggal}T${String(JAM_GANTI_HARI).padStart(2, '0')}:00:00+07:00`);
  const selesai = new Date(mulai.getTime() + 24 * 3600 * 1000);
  return { mulaiISO: mulai.toISOString(), selesaiISO: selesai.toISOString() };
}

function geserHari(tanggal, hari) {
  const d = new Date(`${tanggal}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + hari);
  return d.toISOString().slice(0, 10);
}

// Omzet lunas satu hari operasional. Dipakai untuk hari ini dan untuk
// pembanding (hari yang sama minggu lalu), supaya angkanya tidak berdiri
// sendiri tanpa konteks.
async function omzetHari(db, tanggal) {
  const { mulaiISO, selesaiISO } = jendela(tanggal);
  const { data } = await db
    .from('orders')
    .select('status, payment_status, total')
    .gte('created_at', mulaiISO)
    .lt('created_at', selesaiISO);
  const paid = (data || []).filter((o) => o.status !== 'cancelled' && o.payment_status === 'paid');
  return {
    omzet: paid.reduce((s, o) => s + Number(o.total || 0), 0),
    bill: paid.length,
  };
}

function persen(sekarang, dulu) {
  if (!dulu) return null;
  return Math.round(((sekarang - dulu) / dulu) * 100);
}

// Laporan harian -> Telegram/WA. Dipanggil Vercel Cron (vercel.json), oleh
// Apps Script checklist, atau manual.
//   ?key=CRON_SECRET   wajib kalau CRON_SECRET diset
//   ?hari=YYYY-MM-DD   ulangi laporan hari operasional tertentu
//   ?kirim=0           jangan kirim, hanya kembalikan teksnya (untuk relay)
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  const url = new URL(req.url);
  if (secret) {
    const auth = req.headers.get('authorization') || '';
    if (auth !== `Bearer ${secret}` && url.searchParams.get('key') !== secret) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
  }

  const db = supabaseServer();
  const merchant = process.env.NEXT_PUBLIC_MERCHANT_NAME || 'Restoran';
  const mintaHari = url.searchParams.get('hari');
  const hari = /^\d{4}-\d{2}-\d{2}$/.test(mintaHari || '') ? mintaHari : hariOperasionalSekarang();
  const { mulaiISO, selesaiISO } = jendela(hari);
  const bolehKirim = url.searchParams.get('kirim') !== '0';

  const { data: orders } = await db
    .from('orders')
    .select('id, status, payment_method, payment_status, subtotal, discount, promo_code, total, void_reason, voided_by, order_no, table_number')
    .gte('created_at', mulaiISO)
    .lt('created_at', selesaiISO);

  const all = orders || [];
  const live = all.filter((o) => o.status !== 'cancelled');
  const paid = live.filter((o) => o.payment_status === 'paid');
  const cancelled = all.filter((o) => o.status === 'cancelled');
  const revenue = paid.reduce((s, o) => s + Number(o.total || 0), 0);
  const qris = paid.filter((o) => o.payment_method === 'qris').reduce((s, o) => s + Number(o.total || 0), 0);
  const cash = paid.filter((o) => o.payment_method !== 'qris').reduce((s, o) => s + Number(o.total || 0), 0);
  const voidValue = cancelled.reduce((s, o) => s + Number(o.total || 0), 0);
  const diskon = paid.reduce((s, o) => s + Number(o.discount || 0), 0);
  const rata = paid.length ? Math.round(revenue / paid.length) : 0;

  // Kode promo apa saja yang dipakai hari ini, supaya pemilik tahu sendiri
  // kalau ada kode yang bocor atau dipakai jauh lebih sering dari dugaan.
  const pakaiPromo = {};
  paid.forEach((o) => {
    if (!o.promo_code) return;
    const k = String(o.promo_code).toUpperCase();
    pakaiPromo[k] = pakaiPromo[k] || { n: 0, nilai: 0 };
    pakaiPromo[k].n += 1;
    pakaiPromo[k].nilai += Number(o.discount || 0);
  });

  // Menu terlaris hari ini (dari bill yang tidak dibatalkan).
  const idHidup = live.map((o) => o.id);
  let terlaris = [];
  if (idHidup.length) {
    const { data: itemsHidup } = await db
      .from('order_items')
      .select('name, qty, order_id')
      .in('order_id', idHidup)
      .is('cancelled_at', null);
    const tally = {};
    (itemsHidup || []).forEach((it) => {
      tally[it.name] = (tally[it.name] || 0) + Number(it.qty || 0);
    });
    terlaris = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 5);
  }

  // belanja (stok masuk) pada jendela yang sama
  const { data: moves } = await db
    .from('stock_movements')
    .select('cost, type, created_at')
    .gte('created_at', mulaiISO)
    .lt('created_at', selesaiISO)
    .eq('type', 'in');
  const purchase = (moves || []).reduce((s, m) => s + Number(m.cost || 0), 0);

  // Kompliment. Nilainya tidak muncul di omzet mana pun — memang digratiskan —
  // jadi kalau tidak ditulis di sini, tidak ada laporan yang pernah
  // menyebutkannya dan pemilik baru tahu saat stok tidak cocok.
  const { data: comps } = await db
    .from('order_items')
    .select('name, qty, comp_price, comp_reason, comp_by, orders(order_no, table_number, status)')
    .eq('complimentary', true)
    .is('cancelled_at', null)
    .gte('comp_at', mulaiISO)
    .lt('comp_at', selesaiISO);
  const compHidup = (comps || []).filter((c) => c.orders?.status !== 'cancelled');
  const compValue = compHidup.reduce((s, c) => s + Number(c.comp_price || 0) * Number(c.qty || 0), 0);

  // Pembanding: hari yang sama minggu lalu (Sabtu vs Sabtu, bukan vs kemarin).
  const lalu = await omzetHari(db, geserHari(hari, -7));
  const bedaPersen = persen(revenue, lalu.omzet);

  const tgl = new Date(`${hari}T12:00:00+07:00`).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
  });

  let msg =
    `📊 *LAPORAN HARIAN* — ${merchant}\n${tgl}\n(jam 17.00 s/d tutup)\n\n` +
    `💰 Omzet (lunas): ${rupiahWA(revenue)}\n` +
    `   • QRIS: ${rupiahWA(qris)}\n` +
    `   • Kasir: ${rupiahWA(cash)}\n`;

  if (lalu.omzet) {
    const arah = bedaPersen > 0 ? '🔼' : bedaPersen < 0 ? '🔽' : '➖';
    msg += `${arah} vs minggu lalu: ${rupiahWA(lalu.omzet)} (${bedaPersen > 0 ? '+' : ''}${bedaPersen}%)\n`;
  } else {
    msg += `➖ vs minggu lalu: tidak ada data\n`;
  }

  msg +=
    `🧾 Bill: ${live.length} (lunas ${paid.length}, belum ${live.length - paid.length})\n` +
    `👤 Rata-rata per bill: ${rupiahWA(rata)}\n` +
    `🏷️ Diskon promo: ${rupiahWA(diskon)}\n` +
    `🛒 Belanja: ${rupiahWA(purchase)}\n` +
    `🚫 Void: ${cancelled.length}× (${rupiahWA(voidValue)})\n` +
    `🎁 Kompliment: ${compHidup.length}× (${rupiahWA(compValue)})`;

  if (terlaris.length) {
    msg += '\n\n*Terlaris:*';
    terlaris.forEach(([nama, qty]) => { msg += `\n• ${qty}× ${nama}`; });
  }

  const promoDipakai = Object.entries(pakaiPromo);
  if (promoDipakai.length) {
    msg += '\n\n*Kode promo dipakai:*';
    promoDipakai.forEach(([kode, v]) => { msg += `\n• ${kode}: ${v.n}× (${rupiahWA(v.nilai)})`; });
  }

  if (compHidup.length) {
    msg += '\n\n*Detail Kompliment:*';
    compHidup.slice(0, 10).forEach((c) => {
      msg += `\n• #${c.orders?.order_no} Meja ${c.orders?.table_number} ${c.qty}× ${c.name}`
        + ` ${rupiahWA(Number(c.comp_price || 0) * Number(c.qty || 0))}`
        + ` — ${c.comp_reason || '-'} (${c.comp_by || '-'})`;
    });
  }

  if (cancelled.length) {
    msg += '\n\n*Detail Void:*';
    cancelled.slice(0, 10).forEach((o) => {
      msg += `\n• #${o.order_no} Meja ${o.table_number} ${rupiahWA(o.total)} — ${o.void_reason || '-'} (${o.voided_by || '-'})`;
    });
  }

  const channel = channelNotif();
  const sent = bolehKirim ? await sendNotif(msg) : false;
  return NextResponse.json({
    ok: true,
    hari,
    mulai: mulaiISO,
    selesai: selesaiISO,
    channel,          // 'none' = server ini belum punya env Telegram/WA
    terkirim: sent,
    omzet: revenue,
    omzet_minggu_lalu: lalu.omzet,
    beda_persen: bedaPersen,
    bill: live.length,
    bill_lunas: paid.length,
    rata_per_bill: rata,
    diskon,
    belanja: purchase,
    void: cancelled.length,
    kompliment: compHidup.length,
    nilai_kompliment: compValue,
    message: msg,
  });
}
