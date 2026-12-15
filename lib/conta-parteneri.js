"use strict";
// ANALITICE PE TOȚI CLIENȚII ȘI FURNIZORII (Vali, 15.12.2026):
//   „La toți 411 să faci analitice, te rog, automat, și la fel la 401" și
//   „iar în Conta creezi analitic nou pentru toate care nu au deja."
//
// Cum stau lucrurile în SmartBill Conta: analiticul unui partener nu se scrie
// de mână în planul de conturi. Se adaugă PARTENERUL (Nomenclatoare →
// Parteneri → Adaugă partener, cu CUI și denumire), iar Conta îi dă singură
// următorul cod și îi face toate conturile deodată: 401.<cod>, 404, 408,
// 4111.<cod>, 419 ș.a., cu numele partenerului ca denumire. De-aia ERP-ul NU
// inventează coduri: ar ieși altele decât cele din Conta.
//
// Ce face fișierul ăsta:
//   1. completeazaAnalitice — orice notă pe 4111 / 401 / 408 „goale", care
//      are partener, își ia analiticul partenerului din planul firmei
//      (conta_conturi), după CUI sau, în lipsa lui, după numele întreg. Pe
//      toate notele, și pe cele validate: contul sintetic nu e o hotărâre a
//      omului, e doar lipsa analiticului.
//   2. faraAnalitic — partenerii care au note dar n-au analitic în Conta: ei
//      sunt de adăugat acolo. Lista o citește cine scrie în Conta (agentul din
//      oră în oră), îi adaugă și raportează.
//   3. dupaCreare — după raport, planul firmei se aduce din nou din Conta și
//      notele își iau analiticele noi.
const db = require("./db");

const START = "2026-12-01";
const SINTETICE = ["4111", "401", "408"];
const cifre = (s) => String(s == null ? "" : s).replace(/\D/g, "");
const curat = (s) =>
  String(s == null ? "" : s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(s\.?\s?r\.?\s?l\.?|s\.?\s?a\.?|s\.?\s?c\.?|srl|sa|sc|pfa|ii|if)\b/g, " ").replace(/[^a-z0-9]/g, "");

// Analiticele firmelor, pe CUI și pe nume. `gaseste(firmaId, sintetic, partener)`.
async function harta() {
  const firme = await db.prepare("SELECT id, cui FROM firme").all().catch(() => []);
  const cifFirma = new Map(firme.map((f) => [Number(f.id), cifre(f.cui)]));
  const conturi = await db
    .prepare("SELECT firma_cif, simbol, denumire, partener_cif FROM conta_conturi WHERE simbol LIKE '4111.%' OR simbol LIKE '401.%' OR simbol LIKE '408.%'")
    .all()
    .catch(() => []);
  const peCif = new Map();
  const peNume = new Map();
  for (const c of conturi) {
    const sint = String(c.simbol).split(".")[0];
    if (cifre(c.partener_cif)) peCif.set(`${c.firma_cif}|${sint}|${cifre(c.partener_cif)}`, c.simbol);
    const n = curat(c.denumire);
    if (n.length >= 4) {
      const k = `${c.firma_cif}|${sint}|${n}`;
      peNume.set(k, peNume.has(k) ? null : c.simbol); // același nume pe două analitice: nu se ghicește
    }
  }
  return {
    are: conturi.length > 0,
    gaseste(firmaId, sintetic, partener) {
      const fc = cifFirma.get(Number(firmaId)) || "";
      if (!fc || !partener) return null;
      const c = cifre(partener.cui);
      if (c.length >= 2) {
        const s = peCif.get(`${fc}|${sintetic}|${c}`);
        if (s) return s;
      }
      const n = curat(partener.nume);
      return n.length >= 4 ? peNume.get(`${fc}|${sintetic}|${n}`) || null : null;
    },
  };
}

// Notele pe sintetic, cu partenerul lor.
async function notePeSintetic(firmaId) {
  const semne = SINTETICE.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT n.id, n.firma_id, n.partener_id, n.cont_debit, n.cont_credit, n.suma, n.stare, p.nume, p.cui
         FROM note_contabile n JOIN parteneri p ON p.id = n.partener_id
        WHERE n.data >= ? AND (n.cont_debit IN (${semne}) OR n.cont_credit IN (${semne}))${Number(firmaId) ? " AND n.firma_id = ?" : ""}`
    )
    .all(START, ...SINTETICE, ...SINTETICE, ...(Number(firmaId) ? [Number(firmaId)] : []))
    .catch((e) => { console.error("[conta-parteneri] notele:", e.message); return []; });
}

async function completeazaAnalitice(firmaId) {
  const H = await harta();
  if (!H.are) return { completate: 0 };
  let completate = 0;
  for (const n of await notePeSintetic(firmaId)) {
    const p = { cui: n.cui, nume: n.nume };
    const d = SINTETICE.includes(n.cont_debit) ? H.gaseste(n.firma_id, n.cont_debit, p) : null;
    const c = SINTETICE.includes(n.cont_credit) ? H.gaseste(n.firma_id, n.cont_credit, p) : null;
    if (!d && !c) continue;
    await db
      .prepare("UPDATE note_contabile SET cont_debit = ?, cont_credit = ?, explicatie = REPLACE(COALESCE(explicatie, ''), ' — furnizorul n-are analitic în SmartBill Conta', '') WHERE id = ?")
      .run(d || n.cont_debit, c || n.cont_credit, n.id);
    completate++;
  }
  if (completate) console.log(`[conta-parteneri] ${completate} note și-au luat analiticul partenerului`);
  return { completate };
}

// Partenerii cu note pe sintetic care n-au analitic în planul firmei: de adăugat în Conta.
async function faraAnalitic(firmaId) {
  const H = await harta();
  const pe = new Map();
  for (const n of await notePeSintetic(firmaId)) {
    const p = { cui: n.cui, nume: n.nume };
    const lipsa = [n.cont_debit, n.cont_credit].filter((x) => SINTETICE.includes(x) && !H.gaseste(n.firma_id, x, p));
    if (!lipsa.length) continue;
    const k = `${n.firma_id}|${n.partener_id}`;
    const g = pe.get(k) || { firma_id: Number(n.firma_id), partener_id: Number(n.partener_id), nume: n.nume, cui: String(n.cui || "").trim(), note: 0, suma: 0, conturi: new Set() };
    g.note++; g.suma += Number(n.suma) || 0;
    for (const x of lipsa) g.conturi.add(x);
    pe.set(k, g);
  }
  return [...pe.values()]
    .map((g) => Object.assign(g, { suma: Math.round(g.suma * 100) / 100, conturi: [...g.conturi].sort(), cu_cui: cifre(g.cui).length >= 2 }))
    .sort((a, b) => b.note - a.note || String(a.nume).localeCompare(String(b.nume)));
}

// După ce partenerii au fost adăugați în Conta: planul la zi, apoi analiticele pe note.
async function dupaCreare(firmaId) {
  let plan = null;
  try {
    plan = await require("./smartbill-conta").aducePlanul({ firma: Number(firmaId), maxOre: 0 });
  } catch (e) {
    plan = { adus: false, motiv: e.message };
  }
  const c = await completeazaAnalitice(firmaId);
  const ramasi = await faraAnalitic(firmaId);
  return { plan, completate: c.completate, ramasi: ramasi.length };
}

module.exports = { START, SINTETICE, curat, harta, completeazaAnalitice, faraAnalitic, dupaCreare };
