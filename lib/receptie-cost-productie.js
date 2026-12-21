"use strict";
// Recepția din producție își primește singură costul pe rând.
//
// Vali, 15.12.2026, cu poza unei note 711 = 331 de 1.766,54 lei pe o recepție
// care arăta „fără preț, 0,00 lei": „De unde ia suma aici iar? Și de ce nu are
// la intrare?" și apoi: „vreau să calc preț așa cum ai spus".
//
// Marfa făcută de noi nu vine cu factură, deci rândul recepției rămânea fără
// preț; costul era scris doar pe paleți, uneori ca simplă estimare. Acum, la
// finalizarea recepției, rândul își ia costul, în ordinea asta:
//
//   1. COSTUL REAL al comenzii de producție: materia scoasă din depozit pe
//      comanda aceea, pe loturi (FIFO), minus deșeul recuperat, împărțită la
//      cât s-a produs (lib/cost-loturi.js);
//   2. COSTUL DIN REȚETĂ al produsului (lib/cost.js), dacă rețeta e completă.
//
// Ce NU se pune pe rând:
//   • o estimare („72,5% din prețul de vânzare", prețul de achiziție de pe
//     fișă): rândul rămâne fără preț, iar nota contabilă rămâne la verificat
//     (regula lui Vali din aceeași zi: recepția fără preț nu intră în lista
//     pentru Conta);
//   • un cost care nu stă în picioare față de prețul cu care se vinde produsul
//     (sub 5% sau peste de trei ori — rețetă incompletă sau scrisă pe lot);
//   • un cost pe altă unitate de măsură decât a rândului.
//
// Prețul scris de om pe rând nu se atinge niciodată. Cel pus de aici își spune
// sursa în pret_nota (începe cu „calculat:"). Costul din rețetă e cel de la
// intrare și nu se mai schimbă după rețeta de azi; îl înlocuiește doar costul
// real al comenzii, când a intrat toată marfa ei. Costul real rămâne cum e.
//
// Paleții recepției care n-aveau preț sau aveau doar o estimare iau același
// cost, ca nota contabilă (socotită de pe paleți) și rândul să spună același
// lucru.
const db = require("./db");

const MARCA = "calculat: ";
const START = "2026-12-01";
const nr = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const rot6 = (v) => Math.round(nr(v) * 1e6) / 1e6;

// Sursele de pe palet care sunt doar estimări și pot fi înlocuite.
const ESTIMARE_SQL = "(p.pret_unitar IS NULL OR p.pret_unitar = 0 OR p.pret_sursa LIKE 'estimat:%' OR p.pret_sursa LIKE 'costul din rețetă%' OR p.pret_sursa LIKE 'costul de producție de pe produs%' OR p.pret_sursa LIKE 'preț de achiziție de pe produs%' OR p.pret_sursa LIKE 'calculat:%')";

// Costul unui rând: { pret, sursa } sau { motiv }.
//   l    — rândul, cu um_produs, cost_reteta, cost_reteta_lipsa, pret_vanzare
//   real — rezultatul CL.productie pentru comanda de producție a recepției (sau null)
//   reper — Map din COST.preturiReper
function costulRandului(l, real, reper, opt) {
  const COST = require("./cost");
  const PC = require("./pret-completare");
  const ref = COST.pretReperProdus(reper, l.produs_id, l.pret_vanzare).pret;
  const bun = (c, ceri) => {
    const v = COST.verdictReteta(c, ref).cheie;
    return v === "ok" || (!ceri && v === "necunoscut");
  };
  const motive = [];
  // „rola" și „buc" sunt aici aceeași unitate: produsul ținut pe role se recepționează pe bucăți, o rolă e o bucată
  // (Vali, 21.12.2026, „prețul de ce nu îl iei din rețetă": REC-352 rămânea fără preț doar pentru „rețeta e pe rola, rândul pe buc").
  const bucata = (u) => ["buc", "rola", "role", "rolă", "bucati", "bucăți", "bucata", "bucată", "pcs"].includes(String(u == null ? "" : u).trim().toLowerCase().replace(/\.$/, ""));
  const aceeasiUm = (x, y) => PC.aceeasiUm(x, y) || (bucata(x) && bucata(y));
  const lei = (v) => (Math.round(nr(v) * 10000) / 10000).toLocaleString("ro-RO", { maximumFractionDigits: 4 });
  if (real && real.unitar > 0 && real.loturi && real.loturi.length) {
    const alLui = !real.cp.produs_id || Number(real.cp.produs_id) === Number(l.produs_id);
    if (!alLui) motive.push("comanda de producție e pe alt produs");
    // Cu marfa intrată doar în parte, toată materia scoasă s-ar împărți la puțin: costul ar ieși umflat.
    else if (!real.gata) motive.push("comanda de producție nu e încheiată: costul real se pune când a intrat toată marfa");
    else if (real.faraPret) motive.push("materia scoasă pe comandă are loturi fără preț");
    else if (!aceeasiUm(real.cp.um, l.um)) motive.push(`costul comenzii e pe ${real.cp.um || "?"}, rândul pe ${l.um || "?"}`);
    else if (!bun(real.unitar, false)) motive.push(`costul real al comenzii iese ${lei(real.unitar)} lei pe ${l.um || "unitate"}, iar produsul se vinde cu ${lei(ref)} lei — de verificat cantitățile`);
    else return { pret: rot6(real.unitar), sursa: `${MARCA}costul real al comenzii de producție ${real.cp.numar || "#" + real.cp.id} (materia scoasă pe loturi, ${nr(real.cost).toFixed(2)} lei la ${nr(real.cantitate)} ${real.cp.um || ""})`.trim() };
  }
  if (nr(l.cost_reteta) > 0) {
    if (nr(l.cost_reteta_lipsa) > 0) motive.push("rețeta are componente fără preț");
    else if (!aceeasiUm(l.um_produs, l.um)) motive.push(`rețeta e pe ${l.um_produs || "?"}, rândul pe ${l.um || "?"}`);
    // Fără niciun preț de vânzare cu care să fie comparat, costul din rețetă e singurul pe care îl avem: se ia,
    // cu sursa spusă (Vali, 21.12.2026: „prețul de ce nu îl iei din rețetă"). Omul îl vede în câmp și îl poate schimba.
    // Doar ca PROPUNERE pe pagina recepției (opt.propunere): la finalizare nu se scrie singur, îl confirmă omul salvând rândul.
    else if (!(ref > 0) && opt && opt.propunere) return { pret: rot6(l.cost_reteta), sursa: `${MARCA}costul din rețetă (produsul n-are încă preț de vânzare cu care să fie comparat — verifică-l)` };
    else if (!(ref > 0)) motive.push("costul din rețetă nu stă în picioare față de prețul de vânzare: produsul n-are preț de vânzare cu care să fie comparat");
    else if (!bun(l.cost_reteta, true)) motive.push(`costul din rețetă nu stă în picioare față de prețul de vânzare: rețeta dă ${lei(l.cost_reteta)} lei pe ${l.um || "unitate"}, iar produsul se vinde cu ${lei(ref)} lei (rețetă ${nr(l.cost_reteta) > 3 * ref ? "scrisă pe lot" : "incompletă"})`);
    else return { pret: rot6(l.cost_reteta), sursa: `${MARCA}costul din rețetă` };
  } else motive.push("produsul n-are rețetă cu cost");
  return { motiv: motive.join("; ") };
}

// O recepție. Întoarce { scrise, ramase: [{ produs, motiv }] }.
async function completeaza(receptieId, opt) {
  const r = await db.prepare("SELECT id, numar, sursa, stare, comanda_productie_id FROM receptii WHERE id = ?").get(Number(receptieId)).catch(() => null);
  // `inainte`: chemat chiar înaintea finalizării, ca recepția să intre cu preț (lib/pret-intrare.js).
  if (!r || r.sursa !== "productie" || (r.stare !== "finalizata" && !(opt && opt.inainte))) return { scrise: 0, ramase: [] };
  const linii = await db
    .prepare(
      `SELECT l.id, l.produs_id, l.um, l.pret_unitar, l.pret_nota, COALESCE(NULLIF(TRIM(l.produs_text), ''), p.denumire) AS produs,
              p.unitate_masura AS um_produs, p.cost_reteta, p.cost_reteta_lipsa, p.pret_vanzare
         FROM receptii_linii l LEFT JOIN produse p ON p.id = l.produs_id
        WHERE l.receptie_id = ? AND COALESCE(l.cantitate_primita, 0) > 0`
    )
    .all(r.id)
    .catch(() => []);
  // De lucru: rândurile fără preț și cele cu preț pus tot de aici (se pot îmbunătăți).
  const deLucru = linii.filter((l) => l.produs_id && (!(nr(l.pret_unitar) > 0) || String(l.pret_nota || "").startsWith(MARCA)));
  if (!deLucru.length) return { scrise: 0, ramase: [] };
  const real = r.comanda_productie_id ? await require("./cost-loturi").productie(r.comanda_productie_id).catch(() => null) : null;
  if (real) {
    const cp = await db.prepare("SELECT status, data_finalizare FROM comenzi_productie WHERE id = ?").get(r.comanda_productie_id).catch(() => null);
    const citit = require("./cantitate-text").citesteCantitate(real.cp.cantitate, real.cp.um);
    const plan = nr(citit && typeof citit === "object" ? citit.cantitate : citit);
    real.gata = real.dinCe === "intrată în depozit" && (Boolean(cp && String(cp.data_finalizare || "").trim()) || /final|gata|inchis|închis|livrat|facturat/i.test(String((cp && cp.status) || "")) || (plan > 0 && nr(real.cantitate) >= 0.9 * plan));
  }
  const reper = await require("./cost").preturiReper().catch(() => new Map());
  let scrise = 0;
  const ramase = [];
  for (const l of deLucru) {
    const c = costulRandului(l, real, reper);
    if (!c.pret) {
      if (!(nr(l.pret_unitar) > 0)) {
        ramase.push({ produs: l.produs, motiv: c.motiv });
        // Motivul rămâne scris pe rând, ca să se vadă pe fiecare recepție de ce n-are cost
        // (Vali, 15.12.2026: „da, motivul pe fiecare recepție").
        const nota = ("fără cost: " + (c.motiv || "nu s-a putut calcula")).slice(0, 200);
        if (String(l.pret_nota || "") !== nota) await db.prepare("UPDATE receptii_linii SET pret_nota = ? WHERE id = ? AND COALESCE(pret_unitar, 0) = 0").run(nota, l.id).catch(() => {});
      }
      continue;
    }
    // Costul real, odată scris, rămâne: nota contabilă făcută din el nu se mai mișcă.
    const avea = String(l.pret_nota || "");
    if (nr(l.pret_unitar) > 0 && avea.startsWith(MARCA + "costul real")) continue;
    // Nici costul din rețetă nu se plimbă după rețeta de azi: e cel de la intrare. Îl înlocuiește doar costul real.
    if (nr(l.pret_unitar) > 0 && avea.startsWith(MARCA) && !c.sursa.startsWith(MARCA + "costul real")) continue;
    if (Math.abs(nr(l.pret_unitar) - c.pret) < 1e-9 && avea === c.sursa) continue;
    await db.prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_nota = ? WHERE id = ? AND (COALESCE(pret_unitar, 0) = 0 OR pret_nota LIKE ?)").run(c.pret, c.sursa.slice(0, 200), l.id, MARCA + "%");
    await db.prepare(`UPDATE ct_paleti p SET pret_unitar = ?, pret_sursa = ? WHERE p.receptie_id = ? AND p.produs_id = ? AND ${ESTIMARE_SQL}`).run(c.pret, c.sursa, r.id, l.produs_id).catch(() => {});
    await db
      .prepare(`UPDATE ct_palet_linii p SET pret_unitar = ?, pret_sursa = ? WHERE p.produs_id = ? AND p.palet_id IN (SELECT id FROM ct_paleti WHERE receptie_id = ?) AND ${ESTIMARE_SQL}`)
      .run(c.pret, c.sursa, l.produs_id, r.id)
      .catch(() => {});
    scrise++;
  }
  if (scrise) console.log(`[receptie-cost] ${r.numar || "#" + r.id}: ${scrise} rânduri au primit costul`);
  return { scrise, ramase };
}

// Propunerea, fără să scrie nimic (Vali, 21.12.2026: „ar trebui să aduci tu prețul de intrare din rețetă
// aici automat, ca sugestie"): pe pagina recepției din producție încă nefinalizate, fiecare rând fără
// preț își arată costul calculat (real sau din rețetă) gata scris în câmp, ori motivul pentru care nu
// se poate calcula. Map: id-ul rândului -> { pret, sursa } sau { motiv }.
async function propune(receptieId) {
  const out = new Map();
  const r = await db.prepare("SELECT id, sursa, stare, comanda_productie_id FROM receptii WHERE id = ?").get(Number(receptieId)).catch(() => null);
  if (!r || r.sursa !== "productie" || r.stare === "finalizata") return out;
  const linii = await db
    .prepare(
      `SELECT l.id, l.produs_id, l.um, l.pret_unitar, p.unitate_masura AS um_produs, p.cost_reteta, p.cost_reteta_lipsa, p.pret_vanzare
         FROM receptii_linii l LEFT JOIN produse p ON p.id = l.produs_id
        WHERE l.receptie_id = ? AND l.produs_id IS NOT NULL AND COALESCE(l.pret_unitar, 0) = 0`
    )
    .all(r.id)
    .catch(() => []);
  if (!linii.length) return out;
  const real = r.comanda_productie_id ? await require("./cost-loturi").productie(r.comanda_productie_id).catch(() => null) : null;
  if (real) {
    const cp = await db.prepare("SELECT status, data_finalizare FROM comenzi_productie WHERE id = ?").get(r.comanda_productie_id).catch(() => null);
    const citit = require("./cantitate-text").citesteCantitate(real.cp.cantitate, real.cp.um);
    const plan = nr(citit && typeof citit === "object" ? citit.cantitate : citit);
    real.gata = real.dinCe === "intrată în depozit" && (Boolean(cp && String(cp.data_finalizare || "").trim()) || /final|gata|inchis|închis|livrat|facturat/i.test(String((cp && cp.status) || "")) || (plan > 0 && nr(real.cantitate) >= 0.9 * plan));
  }
  const reper = await require("./cost").preturiReper().catch(() => new Map());
  for (const l of linii) out.set(Number(l.id), costulRandului(l, real, reper, { propunere: true }));
  return out;
}

// Toate recepțiile din producție finalizate de la `deLa` încoace care au rânduri de lucrat.
async function completeazaToate(deLa) {
  const lista = await db
    .prepare(
      `SELECT DISTINCT r.id FROM receptii r JOIN receptii_linii l ON l.receptie_id = r.id
        WHERE r.sursa = 'productie' AND r.stare = 'finalizata' AND COALESCE(l.cantitate_primita, 0) > 0
          AND SUBSTR(COALESCE(r.finalizata_la, r.data, ''), 1, 10) >= ?
          AND (COALESCE(l.pret_unitar, 0) = 0 OR l.pret_nota LIKE ?)
        ORDER BY r.id`
    )
    .all(deLa || START, MARCA + "%")
    .catch(() => []);
  let scrise = 0, receptii = 0, ramase = 0;
  for (const x of lista) {
    const c = await completeaza(x.id).catch((e) => { console.error("[receptie-cost]", x.id, e.message); return { scrise: 0, ramase: [] }; });
    scrise += c.scrise;
    if (c.scrise) receptii++;
    ramase += c.ramase.length;
  }
  return { scrise, receptii, ramase };
}

// La deschiderea notelor: cel mult o dată la `minute`, ca pagina să nu aștepte după asta de fiecare dată.
let ultima = 0;
async function dacaETimpul(minute) {
  if (Date.now() - ultima < (Number(minute) || 30) * 60000) return null;
  ultima = Date.now();
  return completeazaToate();
}

module.exports = { MARCA, START, costulRandului, completeaza, completeazaToate, dacaETimpul, propune };
