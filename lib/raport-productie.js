"use strict";
// Raportul „Ce am produs": pe zile și pe produse, cu cantități și cost de producție.
//
// CEREREA LUI VALI, 14.12.2026: „fă și un raport pe zile și cu total la nivel de filtru,
// cu luna în curs standard, pe produse și cantități și prețuri de producție, ca să văd și
// cât am produs pe lună, indiferent că e produs intermediar etc.; căutare pe produs."
// „Raportul ăsta să fie în rapoarte, producție și profitabilitate."
//
// CE NUMĂRĂ. Marfa intrată în depozit DIN PRODUCȚIE: paleții recepțiilor cu sursa
// „producție", finalizate. Ziua e ziua în care recepția s-a finalizat (marfa a ajuns în
// depozit), nu ziua în care a pornit comanda de producție. Cantitatea e cea cu care a
// intrat paletul; costul e prețul de intrare de pe palet (costul real pe loturi, costul
// din rețetă ori o estimare — sursa lui e scrisă pe palet). Intră tot ce s-a produs:
// produse finite, semifabricate, orice categorie; filtrul de categorie le desparte.
//
// Cantitățile se adună doar pe aceeași unitate de măsură: kilogramele cu kilogramele,
// rolele cu rolele. Un total „pe toate" ar aduna mere cu pere.

const db = require("./db");

const nr = (v) => Number(v) || 0;
const text = (v) => String(v == null ? "" : v).trim();
const eZi = (s) => /^\d{4}-\d{2}-\d{2}$/.test(text(s));
const curat = (s) => text(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const rot = (v, z) => { const k = Math.pow(10, z == null ? 2 : z); return Math.round(nr(v) * k) / k; };
const UM_LA_FEL = { bucati: "buc", bucata: "buc", pcs: "buc", role: "rola", kilograme: "kg", kilogram: "kg", saci: "sac", cutii: "cutie", seturi: "set" };
const um = (v) => { const u = curat(v).replace(/\.$/, ""); return UM_LA_FEL[u] || u || "—"; };

// Luna în curs, din oficiu.
function perioada(q, azi) {
  const z = eZi(text(azi).slice(0, 10)) ? text(azi).slice(0, 10) : new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 10);
  const [a, l] = z.split("-").map(Number);
  let de = eZi(q && q.de) ? q.de : `${z.slice(0, 7)}-01`;
  let la = eZi(q && q.la) ? q.la : `${z.slice(0, 7)}-${String(new Date(Date.UTC(a, l, 0)).getUTCDate()).padStart(2, "0")}`;
  if (de > la) [de, la] = [la, de];
  return { de, la, implicit: !eZi(q && q.de) && !eZi(q && q.la) };
}

// Rândurile brute: un rând pe zi + produs + unitate + categorie.
async function randuri({ de, la }) {
  return db
    .prepare(
      `SELECT SUBSTR(COALESCE(NULLIF(r.finalizata_la, ''), r.data), 1, 10) AS zi, p.produs_id,
              COALESCE(pr.denumire, NULLIF(TRIM(p.produs_text), ''), 'marfă fără denumire') AS produs,
              COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat, '') AS cod,
              COALESCE(NULLIF(TRIM(p.categorie), ''), 'fără categorie') AS categorie, COALESCE(p.um, '') AS um,
              SUM(COALESCE(p.cantitate_intrare, p.cantitate, 0)) AS cantitate,
              SUM(COALESCE(p.cantitate_intrare, p.cantitate, 0) * COALESCE(p.pret_unitar, 0)) AS valoare,
              SUM(CASE WHEN COALESCE(p.pret_unitar, 0) > 0 THEN 0 ELSE COALESCE(p.cantitate_intrare, p.cantitate, 0) END) AS fara_cost,
              COUNT(*) AS paleti, COUNT(DISTINCT r.comanda_productie_id) AS comenzi,
              MIN(cp.numar) AS productie_numar, MIN(r.comanda_productie_id) AS productie_id
         FROM receptii r JOIN ct_paleti p ON p.receptie_id = r.id
         LEFT JOIN produse pr ON pr.id = p.produs_id
         LEFT JOIN comenzi_productie cp ON cp.id = r.comanda_productie_id
        WHERE r.sursa = 'productie' AND r.stare = 'finalizata'
          AND SUBSTR(COALESCE(NULLIF(r.finalizata_la, ''), r.data), 1, 10) >= ? AND SUBSTR(COALESCE(NULLIF(r.finalizata_la, ''), r.data), 1, 10) <= ?
        GROUP BY 1, p.produs_id, 3, 4, 5, 6
        ORDER BY 1 DESC, 3`
    )
    .all(de, la)
    .catch((e) => { console.error("[raport-productie]", e.message); return []; });
}

// Adună cantitățile pe unitate: Map um → cantitate.
function peUm(lista) {
  const h = new Map();
  for (const x of lista) h.set(um(x.um), rot((h.get(um(x.um)) || 0) + nr(x.cantitate), 3));
  return [...h.entries()].filter(([, c]) => Math.abs(c) > 0.0005).sort((a, b) => b[1] - a[1]).map(([u, c]) => ({ um: u, cantitate: c }));
}

// Raportul întreg: { detaliu (zi × produs), zile, produse, categorii, total }.
async function raport({ de, la, categorie, q } = {}) {
  let brut = (await randuri({ de, la })).map((x) => ({
    zi: x.zi, produs_id: x.produs_id ? Number(x.produs_id) : null, produs: x.produs, cod: x.cod || "", categorie: x.categorie, um: um(x.um),
    cantitate: rot(x.cantitate, 3), valoare: rot(x.valoare), fara_cost: rot(x.fara_cost, 3), paleti: nr(x.paleti), comenzi: nr(x.comenzi),
    productie_numar: x.productie_numar || "", productie_id: x.productie_id ? Number(x.productie_id) : null,
  }));
  // „rola" și „role" sunt aceeași unitate scrisă altfel: rândurile lor se adună.
  const unite = new Map();
  for (const x of brut) {
    const k = [x.zi, x.produs_id || x.produs, x.categorie, x.um].join("|");
    const g = unite.get(k);
    if (!g) { unite.set(k, x); continue; }
    g.cantitate = rot(g.cantitate + x.cantitate, 3); g.valoare = rot(g.valoare + x.valoare); g.fara_cost = rot(g.fara_cost + x.fara_cost, 3); g.paleti += x.paleti; g.comenzi = Math.max(g.comenzi, x.comenzi);
  }
  brut = [...unite.values()];
  const categorii = [...new Set(brut.map((x) => x.categorie))].sort();
  if (text(categorie)) brut = brut.filter((x) => x.categorie === text(categorie));
  // Căutarea: toate cuvintele, în denumire sau cod, fără diacritice și fără litere mari.
  const cuvinte = curat(q).split(/\s+/).filter(Boolean);
  if (cuvinte.length) brut = brut.filter((x) => { const t = curat(x.produs + " " + x.cod); return cuvinte.every((c) => t.includes(c)); });
  for (const x of brut) {
    const cuCost = x.cantitate - x.fara_cost;
    x.cost_unitar = cuCost > 0.0005 && x.valoare > 0 ? rot(x.valoare / cuCost, 4) : null;
  }

  const strange = (cheie, f) => {
    const h = new Map();
    for (const x of brut) { const k = cheie(x); (h.get(k) || h.set(k, []).get(k)).push(x); }
    return [...h.entries()].map(([k, l]) => f(k, l));
  };
  const zile = strange((x) => x.zi, (zi, l) => ({ zi, produse: new Set(l.map((x) => x.produs)).size, cantitati: peUm(l), valoare: rot(l.reduce((t, x) => t + x.valoare, 0)), paleti: l.reduce((t, x) => t + x.paleti, 0), fara_cost: l.some((x) => x.fara_cost > 0.0005) })).sort((a, b) => b.zi.localeCompare(a.zi));
  const produse = strange((x) => `${x.produs_id || x.produs}|${x.um}`, (k, l) => {
    const cant = rot(l.reduce((t, x) => t + x.cantitate, 0), 3), val = rot(l.reduce((t, x) => t + x.valoare, 0)), fara = rot(l.reduce((t, x) => t + x.fara_cost, 0), 3);
    return { produs_id: l[0].produs_id, produs: l[0].produs, cod: l[0].cod, categorie: l[0].categorie, um: l[0].um, cantitate: cant, valoare: val, fara_cost: fara, cost_unitar: cant - fara > 0.0005 && val > 0 ? rot(val / (cant - fara), 4) : null, zile: new Set(l.map((x) => x.zi)).size, paleti: l.reduce((t, x) => t + x.paleti, 0) };
  }).sort((a, b) => b.valoare - a.valoare || b.cantitate - a.cantitate);
  const total = {
    valoare: rot(brut.reduce((t, x) => t + x.valoare, 0)), cantitati: peUm(brut), produse: new Set(brut.map((x) => x.produs)).size, zile: zile.length,
    paleti: brut.reduce((t, x) => t + x.paleti, 0), randuriFaraCost: brut.filter((x) => x.fara_cost > 0.0005).length,
  };
  return { de, la, detaliu: brut, zile, produse, categorii, total };
}

module.exports = { perioada, raport, peUm };
