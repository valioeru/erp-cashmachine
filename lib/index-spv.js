"use strict";
// Indexul de încărcare SPV (e-Factura) al facturilor emise, adus din SmartBill Facturare.
//
// Vali, 21.12.2026: „când transmitem facturile din ERP în Conta trebuie și indexul de încărcare SPV, pe care
// îl găsești în SmartBill Facturare". Indexul stă pe factură (facturi.index_spv); coada pentru Conta îl pune în
// explicația documentului (lib/conta-trimitere.js). Aici e scrierea lui, pentru mai multe facturi odată:
// din puntea SmartBill (/api/ingest, tip „index_spv") și din /facturi/index-spv.
//
// Reguli: doar facturi emise (nu ciorne, nu anulate), găsite după serie + număr la firma lor; indexul e doar
// din cifre; un index deja scris nu se înlocuiește cu altul — se raportează ca „diferit" și îl corectează un om.
const db = require("./db");

const curat = (s) => String(s == null ? "" : s).toUpperCase().replace(/[^A-Z0-9]/g, "");
const eIndex = (x) => /^\d{6,15}$/.test(String(x || ""));

// Firmele din ERP care se potrivesc cu numele dat („CASH MACHINE S.R.L." ↔ „Cash Machine"). Gol = orice firmă.
async function firmele(nume) {
  const n = curat(nume).replace(/SRL$|SA$/, "");
  if (!n) return null;
  const toate = await db.prepare("SELECT id, nume FROM firme").all().catch(() => []);
  return toate.filter((f) => { const c = curat(f.nume).replace(/SRL$|SA$/, ""); return c && (c.includes(n) || n.includes(c)); }).map((f) => Number(f.id));
}

// randuri: [{ document: "CSHM3557", index: "7225348399" }]. Întoarce { scrise, la_fel, diferite, negasite, rele }.
async function scrie(randuri, firma, cine) {
  const rez = { scrise: 0, la_fel: 0, diferite: [], negasite: [], rele: [] };
  const ids = await firmele(firma);
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  for (const r of (Array.isArray(randuri) ? randuri : []).slice(0, 500)) {
    const doc = curat(r && r.document);
    const x = String((r && r.index) || "").replace(/\s+/g, "");
    if (!doc || !eIndex(x)) { rez.rele.push(doc || "?"); continue; }
    if (ids && !ids.length) { rez.negasite.push(doc); continue; }
    const gasite = (
      await db
        .prepare(
          `SELECT f.id, f.index_spv, f.firma_id FROM (SELECT * FROM facturi WHERE activ = 1) f
            WHERE f.directie = 'vanzare' AND f.status NOT IN ('ciorna', 'anulata')
              AND (UPPER(REGEXP_REPLACE(COALESCE(f.serie, '') || COALESCE(f.numar::text, ''), '[^A-Za-z0-9]', '', 'g')) = ?
                OR UPPER(REGEXP_REPLACE(COALESCE(f.smartbill_serie, '') || COALESCE(f.smartbill_numar, ''), '[^A-Za-z0-9]', '', 'g')) = ?)`
        )
        .all(doc, doc)
    ).filter((f) => !ids || ids.includes(Number(f.firma_id)));
    if (gasite.length !== 1) { rez.negasite.push(doc); continue; }
    const f = gasite[0];
    if (String(f.index_spv || "") === x) { rez.la_fel++; continue; }
    if (f.index_spv) { rez.diferite.push(`${doc}: ${f.index_spv} în ERP, ${x} citit`); continue; }
    await db.prepare("UPDATE facturi SET index_spv = ?, index_spv_la = ?, index_spv_de = ? WHERE id = ? AND index_spv IS NULL").run(x, acum, String(cine || "SmartBill").slice(0, 80), f.id);
    rez.scrise++;
  }
  console.log(`[index-spv] ${firma || "orice firmă"}: ${rez.scrise} scrise, ${rez.la_fel} la fel, ${rez.diferite.length} diferite, ${rez.negasite.length} negăsite, ${rez.rele.length} rele`);
  return rez;
}

module.exports = { scrie, firmele, eIndex, curat };
