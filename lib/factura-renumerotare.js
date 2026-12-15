"use strict";
// Factura Warehouse All făcută în ERP a primit în SmartBill ALT număr decât
// cel dat de ERP, iar sincronizarea a adus-o apoi ca factură nouă: aceeași
// factură de două ori.
//
// Vali, 15.12.2026: „Factura Juguar 1113 și 1114, una e dublată, trebuie să
// fie doar una, ca în SmartBill; verifică care e ok și șterge-o pe cealaltă,
// cu toate implicațiile aferente."
//
// Ce se întâmplase: în SmartBill, WHA1113 era o factură către Cash Machine,
// scrisă acolo direct, pe care ERP-ul n-o avea în seria Warehouse All. ERP-ul
// a dat deci facturii Juguar numărul 1113; introdusă de mână în SmartBill, a
// luat 1114; sincronizarea, care recunoaște factura după serie și număr, a
// scris WHA1114 ca factură nouă, fără produse.
//
// Îndreptarea ține factura făcută în ERP — ea are produsele, agentul, comanda
// și mișcările de stoc — și îi dă numărul din SmartBill. Dublura adusă de
// sincronizare dispare, iar tot ce se legase de ea (încasări, tranzacții de
// bancă, corespondență, istoric de stare) trece pe factura păstrată. Notele
// contabile ale dublurii se șterg; ale facturii păstrate iau numărul nou.
//
// Nu se atinge nimic dacă dublura nu e chiar aceeași factură: alt client,
// altă sumă, sau o notă a ei deja scrisă în Conta.
const db = require("./db");

const nr = (v) => Number(v || 0);
const total = async (id) => {
  const r = await db.prepare("SELECT COALESCE(SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva, 0) / 100.0)), 0) AS t FROM facturi_linii WHERE factura_id = ?").get(id);
  return Math.round(nr(r && r.t) * 100) / 100;
};
const nume = (f) => `${f.serie || ""}${f.numar == null ? "" : f.numar}`;

// Ce s-ar întâmpla, fără să scrie nimic.
async function plan(facturaId, numarNou) {
  const f = await db.prepare("SELECT * FROM facturi WHERE id = ? AND activ = 1").get(Number(facturaId));
  if (!f || f.directie !== "vanzare") return { ok: false, mesaj: "Factura nu există." };
  const n = parseInt(String(numarNou || "").replace(/[^0-9]/g, ""), 10);
  if (!(n > 0)) return { ok: false, mesaj: "Scrie numărul din SmartBill, doar cifrele." };
  if ((await require("./factura-firma").cheie(f)) !== "wa") return { ok: false, mesaj: "Numărul se schimbă de mână doar la facturile Warehouse All; cele Cash Machine își iau numărul din SmartBill la trimitere." };
  if (String(f.sursa_import || "").trim()) return { ok: false, mesaj: "Factura asta e adusă din SmartBill: numărul ei e deja cel de acolo." };
  if (!["emisa", "platita", "platita_partial"].includes(String(f.status))) return { ok: false, mesaj: "Numărul se schimbă doar pe o factură emisă." };
  if (Number(f.numar) === n) return { ok: false, mesaj: `Factura are deja numărul ${n}.` };
  const serie = String(f.serie || "").trim().toUpperCase();
  const alta = await db
    .prepare(
      `SELECT * FROM facturi WHERE activ = 1 AND directie = 'vanzare' AND id <> ?
          AND ((UPPER(TRIM(COALESCE(serie, ''))) = ? AND numar = ?) OR REPLACE(UPPER(COALESCE(document_extern, '')), ' ', '') = ?)
        ORDER BY id LIMIT 1`
    )
    .get(f.id, serie, n, `${serie}${n}`);
  const p = { ok: true, f, numarNou: n, serie, vechi: nume(f), nou: `${serie}${n}`, alta: alta || null };
  if (!alta) return p;
  const tf = await total(f.id);
  const ta = await total(alta.id);
  if (Number(alta.partener_id) !== Number(f.partener_id)) return { ok: false, mesaj: `${p.nou} există deja, pe alt client. N-am schimbat nimic.` };
  if (Math.abs(tf - ta) > 0.05) return { ok: false, mesaj: `${p.nou} există deja, dar cu altă sumă (${ta.toFixed(2)} față de ${tf.toFixed(2)} lei). N-am schimbat nimic.` };
  if (!String(alta.sursa_import || "").trim()) return { ok: false, mesaj: `${p.nou} există deja și e făcută tot în ERP, nu adusă din SmartBill. N-am schimbat nimic: una din ele se anulează de mână.` };
  // Notele dublurii deja scrise în Conta (conta_lot_note ține id-urile notelor).
  const aleEi = (await db.prepare("SELECT id FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ?").all(alta.id).catch(() => [])).map((x) => String(x.id));
  const trimise = await db.prepare("SELECT note_ids FROM conta_lot_note WHERE stare = 'scrisa' AND actiune <> 'scoate'").all().catch(() => []);
  const scrise = { n: trimise.filter((x) => String(x.note_ids || "").split(/[^0-9]+/).some((id) => aleEi.includes(id))).length };
  if (nr(scrise && scrise.n) > 0) return { ok: false, mesaj: `Dublura ${p.nou} are note deja scrise în Conta. N-am schimbat nimic: întâi se scot de acolo.` };
  p.total = tf;
  return p;
}

async function aplica(facturaId, numarNou, user) {
  const p = await plan(facturaId, numarNou);
  if (!p.ok) return p;
  const { f, alta, serie } = p;
  const facut = [];
  if (alta) {
    const muta = async (tabel, ce) => {
      const r = await db.prepare(`UPDATE ${tabel} SET factura_id = ? WHERE factura_id = ?`).run(f.id, alta.id).catch(() => ({ changes: 0 }));
      if (r && r.changes) facut.push(`${r.changes} ${ce}`);
    };
    await muta("plati", "încasări mutate");
    await muta("tranzactii_banca", "tranzacții de bancă mutate");
    await muta("email_mesaje", "emailuri mutate");
    await muta("facturi_stare_istoric", "stări mutate");
    await muta("comision_manual", "comisioane scrise de mână mutate");
    await muta("comision_ajustari", "ajustări de comision mutate");
    await muta("taskuri", "taskuri mutate");
    await db.prepare("UPDATE comenzi SET factura_id = ? WHERE factura_id = ?").run(f.id, alta.id).catch(() => {});
    await db.prepare("UPDATE note_contabile SET factura_id = ? WHERE factura_id = ? AND NOT (sursa_tip = 'factura' AND sursa_id = ?)").run(f.id, alta.id, alta.id).catch(() => {});
    const note = await db.prepare("DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ?").run(alta.id).catch(() => ({ changes: 0 }));
    if (note && note.changes) facut.push(`${note.changes} note contabile ale dublurii șterse`);
    await db.prepare("DELETE FROM notificari_facturi WHERE factura_id = ?").run(alta.id).catch(() => {});
    await db.prepare("DELETE FROM facturi_comenzi WHERE factura_id = ?").run(alta.id).catch(() => {});
    await db.prepare("DELETE FROM facturi_linii WHERE factura_id = ?").run(alta.id);
    await db.prepare("DELETE FROM facturi WHERE id = ?").run(alta.id);
    facut.unshift(`dublura ${p.nou} adusă din SmartBill a fost ștearsă`);
    // Scadența din SmartBill, dacă factura din ERP n-o avea; plata se socotește din nou.
    if (!String(f.data_scadenta || "").trim() && String(alta.data_scadenta || "").trim()) await db.prepare("UPDATE facturi SET data_scadenta = ? WHERE id = ?").run(alta.data_scadenta, f.id);
    const incasat = await db.prepare("SELECT COALESCE(SUM(suma), 0) AS s FROM plati WHERE factura_id = ? AND COALESCE(activ, 1) = 1").get(f.id).catch(() => ({ s: 0 }));
    const s = nr(incasat && incasat.s);
    if (s > 0.004) await db.prepare("UPDATE facturi SET status = ? WHERE id = ?").run(s >= p.total - 0.05 ? "platita" : "platita_partial", f.id);
  }
  await db.prepare("UPDATE facturi SET numar = ?, document_extern = ? WHERE id = ?").run(p.numarNou, p.nou, f.id);
  // Mișcările de stoc și notele contabile poartă numărul facturii în text.
  const vechiRef = `Factura ${f.serie || ""} ${f.numar}`.trim();
  const nouRef = `Factura ${f.serie || ""} ${p.numarNou}`.trim();
  const ms = await db.prepare("UPDATE miscari_stoc SET document_ref = ? WHERE document_ref = ?").run(nouRef, vechiRef).catch(() => ({ changes: 0 }));
  if (ms && ms.changes) facut.push(`${ms.changes} mișcări de stoc trecute pe numărul nou`);
  let note = 0;
  for (const v of [...new Set([p.vechi, `${f.serie || ""}-${f.numar}`, `${f.serie || ""} ${f.numar}`, String(f.document_extern || "")].filter(Boolean))]) {
    const r = await db
      .prepare("UPDATE note_contabile SET document = REPLACE(document, ?, ?), explicatie = REPLACE(COALESCE(explicatie, ''), ?, ?) WHERE sursa_tip = 'factura' AND sursa_id = ? AND (document LIKE ? OR explicatie LIKE ?)")
      .run(v, p.nou, v, p.nou, f.id, `%${v}%`, `%${v}%`)
      .catch(() => ({ changes: 0 }));
    note += nr(r && r.changes);
  }
  if (note) facut.push(`${note} note contabile trecute pe numărul nou`);
  // Numărul următor al seriei nu rămâne în urmă.
  const pus = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = 'factura_urmator_wa'").get().catch(() => null);
  if (nr(pus && pus.valoare) <= p.numarNou) {
    await db
      .prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('factura_urmator_wa', ?, ?) ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la")
      .run(String(p.numarNou + 1), new Date().toISOString().slice(0, 10))
      .catch(() => {});
  }
  console.log(`[facturi] ${(user && user.nume) || "?"}: factura #${f.id} ${p.vechi} → ${p.nou}${alta ? `, dublura #${alta.id} ștearsă` : ""}`);
  return { ok: true, vechi: p.vechi, nou: p.nou, stearsa: alta ? Number(alta.id) : null, mesaj: `Factura ${p.vechi} are acum numărul din SmartBill: ${p.nou}.${facut.length ? " " + facut.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join("; ") + "." : ""}` };
}

module.exports = { plan, aplica };
