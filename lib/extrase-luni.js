"use strict";
// Extrasele de cont, pe luni: fiecare firmă, fiecare bancă, fiecare cont.
//
// CE A CERUT VALI, 17.12.2026: „Extrasele pe lună să fie afișate pe luni, în
// Financiar, parsate deja, pe fiecare bancă și pe cele două firme; când adaug
// unul nou nu se suprascriu sumele… începe doar cu decembrie 2026."
//
// CE ARATĂ. Pentru luna aleasă (prima e decembrie 2026) și fiecare cont:
// soldul de la începutul lunii, încasările, plățile, soldul până unde e urcat,
// dacă socoteala se închide, ce zile lipsesc, fișierele urcate și tranzacțiile.
//
// DE CE NU SE SUPRASCRIU SUMELE. Sumele lunii NU se iau de pe extrase, ci din
// tranzacțiile ținute o singură dată fiecare (`tranzactii_banca`, amprenta).
// Un extras nou care se suprapune cu unul vechi (1–15, apoi 1–17) aduce doar
// tranzacțiile noi; cele deja urcate sunt sărite. Fiecare extras urcat își
// păstrează rândul lui, cu perioada și soldurile lui.
const db = { prepare: (...a) => require("./db").prepare(...a) };

const START_LUNA = "2026-12";
const bani = (v) => Math.round(Number(v) * 100) / 100;
const ziPlus = (zi, n) => { const d = new Date(zi + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const aziRo = () => new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10);
const ultimaZi = (luna) => { const [a, l] = luna.split("-").map(Number); return new Date(Date.UTC(a, l, 0)).toISOString().slice(0, 10); };

// Lunile de arătat: de la decembrie 2026 până la luna de azi.
function luni(azi) {
  const acum = String(azi || aziRo()).slice(0, 7);
  const out = [];
  let [a, l] = START_LUNA.split("-").map(Number);
  for (let i = 0; i < 240; i++) {
    const k = `${a}-${String(l).padStart(2, "0")}`;
    if (k > acum) break;
    out.push(k);
    l++; if (l > 12) { l = 1; a++; }
  }
  return out.length ? out.reverse() : [START_LUNA];
}
function lunaBuna(v, azi) {
  const toate = luni(azi);
  return toate.includes(String(v || "")) ? String(v) : toate[0];
}

// Socoteala unui cont pe o lună, fără bază de date.
//   extrase     — rândurile din extrase_banca ale contului (orice perioadă)
//   tranzactii  — tranzacțiile contului din lună: [{ data, suma }]
//   luna, azi
function socoteste({ extrase, tranzactii, luna, azi }) {
  const prima = luna + "-01", ultima = ultimaZi(luna);
  const pana = azi && azi <= ultima ? ziPlus(azi, -1) : ultima; // până ieri, în luna în curs
  const aleLunii = (extrase || []).filter((e) => String(e.pana_la) >= prima && String(e.de_la) <= ultima).sort((a, b) => String(a.de_la).localeCompare(String(b.de_la)) || String(a.pana_la).localeCompare(String(b.pana_la)));
  const incasari = bani((tranzactii || []).filter((t) => Number(t.suma) > 0).reduce((s, t) => s + Number(t.suma), 0));
  const plati = bani((tranzactii || []).filter((t) => Number(t.suma) < 0).reduce((s, t) => s - Number(t.suma), 0));
  // Soldul de început: al extrasului care începe în prima zi a lunii; altfel soldul final al celui care se termină cu o zi înainte.
  const deInceput = aleLunii.find((e) => String(e.de_la) === prima && e.sold_initial != null);
  const dinainte = (extrase || []).filter((e) => String(e.pana_la) === ziPlus(prima, -1) && e.sold_final != null)[0];
  const soldInceput = deInceput ? Number(deInceput.sold_initial) : dinainte ? Number(dinainte.sold_final) : null;
  // Până unde e urcat fără gol, pornind din prima zi.
  let acoperit = null;
  for (const e of aleLunii) {
    const de = String(e.de_la) < prima ? prima : String(e.de_la);
    if (acoperit === null ? de !== prima : de > ziPlus(acoperit, 1)) break;
    const la = String(e.pana_la) > ultima ? ultima : String(e.pana_la);
    if (acoperit === null || la > acoperit) acoperit = la;
  }
  // Zilele lipsă din lună (până ieri / până la sfârșitul lunii).
  const goluri = [];
  let cursor = prima;
  for (const e of aleLunii) {
    const de = String(e.de_la) < prima ? prima : String(e.de_la), la = String(e.pana_la) > ultima ? ultima : String(e.pana_la);
    if (de > cursor && cursor <= pana) goluri.push({ de_la: cursor, pana_la: ziPlus(de, -1) < pana ? ziPlus(de, -1) : pana });
    if (ziPlus(la, 1) > cursor) cursor = ziPlus(la, 1);
  }
  if (cursor <= pana) goluri.push({ de_la: cursor, pana_la: pana });
  // Soldul de la capătul urcat: al extrasului care se termină acolo.
  const deCapat = acoperit ? aleLunii.filter((e) => String(e.pana_la) === acoperit && e.sold_final != null).slice(-1)[0] : null;
  const soldCapat = deCapat ? Number(deCapat.sold_final) : null;
  // Verificarea: sold de început + încasări − plăți (până la capătul urcat) = soldul de la capăt.
  let verificare = null;
  if (soldInceput != null && soldCapat != null && acoperit) {
    const pana2 = (tranzactii || []).filter((t) => String(t.data).slice(0, 10) <= acoperit);
    const socotit = bani(soldInceput + pana2.reduce((s, t) => s + Number(t.suma), 0));
    verificare = { socotit, diferenta: bani(socotit - soldCapat), bun: Math.abs(socotit - soldCapat) < 0.005 };
  }
  return { extrase: aleLunii, incasari, plati, net: bani(incasari - plati), tranzactii: (tranzactii || []).length, soldInceput, soldCapat, acoperit, goluri: goluri.filter((g) => g.de_la <= g.pana_la), verificare, completa: acoperit === ultima };
}

// Totul pentru pagină: firmele (toate, și cele fără niciun extras) cu conturile lor.
async function peLuna(luna, azi) {
  azi = azi || aziRo();
  const prima = luna + "-01", ultima = ultimaZi(luna);
  const firme = await db.prepare("SELECT id, nume, COALESCE(implicita, 0) AS implicita FROM firme WHERE COALESCE(in_grup, 1) = 1 ORDER BY COALESCE(implicita, 0) DESC, id").all().catch(() => []);
  const extrase = await db
    .prepare("SELECT e.*, u.nume AS urcat_de_nume FROM extrase_banca e LEFT JOIN utilizatori u ON u.id = e.urcat_de WHERE e.cont IS NOT NULL ORDER BY e.de_la, e.pana_la, e.id")
    .all()
    .catch(() => []);
  const tranz = await db
    .prepare(
      `SELECT t.id, t.data, t.suma, t.descriere, t.cont, t.firma_id, t.tip, t.partener_nume, t.status, t.factura_id
         FROM tranzactii_banca t WHERE SUBSTR(t.data, 1, 10) BETWEEN ? AND ? ORDER BY SUBSTR(t.data, 1, 10), t.id`
    )
    .all(prima, ultima)
    .catch(() => []);
  const conturi = new Map();
  for (const e of extrase) {
    if (!conturi.has(e.cont)) conturi.set(e.cont, { cont: e.cont, banca: e.banca || "", valuta: e.valuta || "", firma_id: Number(e.firma_id) || 0, titular: e.titular || "", extrase: [], tranzactii: [] });
    const c = conturi.get(e.cont);
    c.extrase.push(e);
    if (!c.firma_id && e.firma_id) c.firma_id = Number(e.firma_id);
  }
  const faraCont = [];
  for (const t of tranz) {
    if (t.cont && conturi.has(t.cont)) conturi.get(t.cont).tranzactii.push(t);
    else faraCont.push(t);
  }
  const lista = [...conturi.values()].map((c) => Object.assign(c, socoteste({ extrase: c.extrase, tranzactii: c.tranzactii, luna, azi }), { toateTranzactiile: c.tranzactii }));
  const out = firme.map((f) => ({ firma: f, conturi: lista.filter((c) => c.firma_id === Number(f.id)).sort((a, b) => (a.banca + a.valuta + a.cont).localeCompare(b.banca + b.valuta + b.cont)) }));
  const alteConturi = lista.filter((c) => !firme.some((f) => Number(f.id) === c.firma_id));
  if (alteConturi.length) out.push({ firma: { id: 0, nume: "Fără firmă recunoscută" }, conturi: alteConturi });
  return { luna, prima, ultima, firme: out, faraCont };
}

module.exports = { START_LUNA, luni, lunaBuna, socoteste, peLuna, ultimaZi };
