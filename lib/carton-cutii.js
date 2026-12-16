"use strict";
// Cartonul din calculatorul de cutii: din stoc (FIFO) sau din listele de prețuri ale furnizorilor.
//
// CEREREA LUI VALI, 16.12.2026, cu poza calculatorului de cutii: „Aici alege tipul de carton din stoc
// sau din lista de prețuri pe care o poți urca în Procurement. Funcție de tipul ăsta de carton fă
// calculul la cutie, sau de la cel din stoc după FIFO."
//
// DIN STOC. Plăcile de carton de pe paleții din CT-Park (produsul recunoscut drept carton ondulat după
// denumire, ca la listele de prețuri — lib/liste-preturi.js, caCarton). Prețul se ia FIFO: pentru câte
// plăci cere lotul se merge de la paletul intrat cel mai demult și se face media ponderată a prețurilor
// lor. Ce nu acoperă stocul se socotește la prețul ultimului palet, iar rezultatul o spune.
// Prețul de pe palet e în lei pe unitatea produsului: pe m² direct, pe placă împărțit la aria plăcii
// (formatul din denumire, „2007x996"). Un produs pe kg sau fără format nu se poate aduce la m² și nu
// apare în listă (fără gramaj, kilogramul nu spune câți m² sunt).
//
// DIN LISTE. Rândurile de carton din cea mai nouă listă a fiecărui furnizor (LP.cartoane), cu prețul
// lor pe m². În lei se împart la cursul calculatorului; în USD nu se pot folosi (cursul calculatorului
// e doar RON/EUR) și nu apar.
//
// Ce se schimbă în calcul: doar prețul cartonului (€/1000 m²) și, dacă sursa are format, dimensiunile
// plăcii propuse în formular. Restul (transport, cerneală, manoperă…) rămâne din asumpții.

const db = require("./db");
const LP = require("./liste-preturi");

const EPS = 1e-9;
const rot = (v, z) => { const p = Math.pow(10, z); return Math.round(v * p) / p; };
const umDe = (u) => String(u || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[\s.²]/g, (c) => (c === "²" ? "2" : ""));
const ePeM2 = (u) => /^(m2|mp|metripatrati|metrupatrat)$/.test(umDe(u));
const ePePlaca = (u) => /^(buc|bucata|bucati|placa|placi|pcs|pc|)$/.test(umDe(u));

// Paleții cu carton din stoc, pe produs, cei mai vechi întâi. Fără bază: primește rândurile.
//   randuri: [{ produs_id, denumire, cod, um, cantitate, pret (lei/um), data_intrare, palet }]
function grupeazaStoc(randuri) {
  const pe = new Map();
  for (const r of randuri || []) {
    const id = Number(r.produs_id);
    if (!id || !(Number(r.cantitate) > EPS)) continue;
    const c = LP.caCarton({ denumire: r.denumire, um: r.um, pret: 1 });
    if (!c.e_carton) continue;
    const peM2 = ePeM2(r.um);
    const arie = c.lungime_mm && c.latime_mm ? (c.lungime_mm * c.latime_mm) / 1e6 : 0;
    if (!peM2 && !(ePePlaca(r.um) && arie > 0)) continue; // pe kg sau fără format: nu se poate aduce la m²
    if (!pe.has(id)) pe.set(id, { produs_id: id, denumire: r.denumire, cod: r.cod || "", um: r.um || "", peM2, arie, tip: c.tip_carton, lungime_mm: c.lungime_mm, latime_mm: c.latime_mm, paleti: [], stoc: 0 });
    const g = pe.get(id);
    g.paleti.push({ palet: r.palet || "", data: String(r.data_intrare || "").slice(0, 10), cantitate: Number(r.cantitate), pret: Number(r.pret) > 0 ? Number(r.pret) : null });
    g.stoc += Number(r.cantitate);
  }
  for (const g of pe.values()) g.paleti.sort((a, b) => (a.data || "9999").localeCompare(b.data || "9999"));
  return [...pe.values()];
}

// Prețul FIFO, în lei/m², pentru `m2` metri pătrați. { pret_m2_lei, acoperit_m2, fara_pret, paleti_folositi } sau null.
function fifo(g, m2) {
  const peUm = (p) => (g.peM2 ? p.pret : p.pret / g.arie); // lei/m²
  const cuPret = g.paleti.filter((p) => p.pret > 0);
  if (!cuPret.length) return null;
  const nevoie = m2 > EPS ? m2 : g.peM2 ? cuPret[0].cantitate : cuPret[0].cantitate * g.arie;
  let luat = 0, valoare = 0, folositi = 0, faraPret = 0;
  for (const p of g.paleti) {
    if (luat >= nevoie - EPS) break;
    const m2Palet = g.peM2 ? p.cantitate : p.cantitate * g.arie;
    const cat = Math.min(m2Palet, nevoie - luat);
    if (!(p.pret > 0)) { faraPret += cat; continue; } // paletul fără preț se sare: nu se ghicește
    valoare += cat * peUm(p);
    luat += cat;
    folositi++;
  }
  const acoperit = luat;
  if (luat < nevoie - EPS) {
    // Ce nu acoperă stocul: la prețul ultimului palet cu preț.
    valoare += (nevoie - luat) * peUm(cuPret[cuPret.length - 1]);
    luat = nevoie;
  }
  return { pret_m2_lei: valoare / luat, acoperit_m2: acoperit, nevoie_m2: nevoie, fara_pret_m2: faraPret, paleti_folositi: folositi };
}

async function stocCarton() {
  const randuri = await db
    .prepare(
      `SELECT * FROM (
         SELECT pl.produs_id, pr.denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod, COALESCE(NULLIF(TRIM(pl.um), ''), pr.unitate_masura) AS um,
                pl.cantitate, pl.pret_unitar AS pret, p.data_intrare, p.cod AS palet
           FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id JOIN produse pr ON pr.id = pl.produs_id
          WHERE p.data_iesire IS NULL AND pl.cantitate > 0 AND COALESCE(p.neconform, 0) = 0
         UNION ALL
         SELECT p.produs_id, pr.denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat), COALESCE(NULLIF(TRIM(p.um), ''), pr.unitate_masura),
                p.cantitate, p.pret_unitar, p.data_intrare, p.cod
           FROM ct_paleti p JOIN produse pr ON pr.id = p.produs_id
          WHERE p.data_iesire IS NULL AND p.cantitate > 0 AND COALESCE(p.neconform, 0) = 0
            AND NOT EXISTS (SELECT 1 FROM ct_palet_linii x WHERE x.palet_id = p.id)
       ) t ORDER BY data_intrare, palet`
    )
    .all()
    .catch(() => []);
  return grupeazaStoc(randuri);
}

// Toate sursele de ales. curs = RON/EUR din calculator.
async function optiuni(curs) {
  const stoc = await stocCarton();
  const liste = (await LP.cartoane()).filter((c) => ["EUR", "RON"].includes(String(c.moneda || "").toUpperCase()));
  return {
    stoc: stoc.map((g) => ({ cheie: "s" + g.produs_id, fel: "stoc", g, lungime_mm: g.lungime_mm, latime_mm: g.latime_mm, tip: g.tip })),
    liste: liste.map((c) => ({
      cheie: "l" + c.id, fel: "lista", c, lungime_mm: c.lungime_mm, latime_mm: c.latime_mm, tip: c.tip_carton,
      pret_m2_eur: String(c.moneda).toUpperCase() === "EUR" ? Number(c.pret_m2) : curs > 0 ? Number(c.pret_m2) / curs : 0,
    })),
  };
}

// Prețul ales, în €/1000 m², pentru lotul dat. { pret_carton, eticheta, detalii, lungime_mm, latime_mm } sau null.
function pretAles(opt, cheie, { curs, m2Lot }) {
  const toate = (opt.stoc || []).concat(opt.liste || []);
  const o = toate.find((x) => x.cheie === String(cheie || ""));
  if (!o) return null;
  if (o.fel === "lista") {
    if (!(o.pret_m2_eur > 0)) return null;
    return {
      pret_carton: rot(o.pret_m2_eur * 1000, 2),
      eticheta: `${o.c.furnizor} — ${o.c.denumire}`,
      detalii: `din lista „${o.c.lista_nume}” (${o.c.valabil_de_la || "fără dată"}): ${rot(o.c.pret_m2, 4)} ${o.c.moneda}/m²${String(o.c.moneda).toUpperCase() === "RON" ? ` (la ${curs} lei/€)` : ""}${o.c.cantitate_minima ? `, comandă minimă ${o.c.cantitate_minima}` : ""}`,
      lungime_mm: o.lungime_mm, latime_mm: o.latime_mm,
    };
  }
  const f = fifo(o.g, m2Lot);
  if (!f || !(curs > 0)) return null;
  const stocM2 = o.g.peM2 ? o.g.stoc : o.g.stoc * o.g.arie;
  const lipsa = f.nevoie_m2 - f.acoperit_m2;
  return {
    pret_carton: rot((f.pret_m2_lei / curs) * 1000, 2),
    eticheta: `din stoc — ${o.g.denumire}`,
    detalii: `FIFO pe ${rot(f.nevoie_m2, 1)} m² (${f.paleti_folositi} ${f.paleti_folositi === 1 ? "palet" : "paleți"}, de la cel mai vechi): ${rot(f.pret_m2_lei, 4)} lei/m²; pe stoc ${rot(stocM2, 1)} m²${
      lipsa > EPS ? ` — stocul nu ajunge pentru lot, restul de ${rot(lipsa, 1)} m² e socotit la prețul ultimului palet` : ""
    }${f.fara_pret_m2 > EPS ? `; ${rot(f.fara_pret_m2, 1)} m² de pe paleți fără preț au fost sărite` : ""}`,
    lungime_mm: o.lungime_mm, latime_mm: o.latime_mm,
    lipsaStoc: lipsa > EPS,
  };
}

module.exports = { grupeazaStoc, fifo, stocCarton, optiuni, pretAles };
