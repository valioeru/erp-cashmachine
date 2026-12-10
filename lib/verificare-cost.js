"use strict";
// Procurement → Verificare cost de achiziție (Vali, 10.12.2026): „Vreau în
// Procurement o subpagină «verificare cost achiziție», unde să compari
// costurile de achiziție din comenzile către furnizori cu cel primit pe
// facturile de recepție marfă, și să apară cu roșu când sunt diferențe."
//
// Pentru fiecare linie cu preț dintr-o comandă la furnizor se pun alături:
//   • prețul COMANDAT, în moneda comenzii și în lei (la cursul comenzii, ori
//     BNR din ziua ei);
//   • prețul de la RECEPȚIE: rândurile de recepție legate de linia comenzii și
//     paleții făcuți din ele (prețul cu care marfa a intrat de fapt în stoc);
//   • prețul de pe FACTURA de achiziție: facturile aceluiași furnizor, cu
//     același produs, emise de la data comenzii încoace (cel mult 120 de zile),
//     cea mai apropiată întâi.
// Diferența se socotește în lei, față de prețul comandat. Peste prag (1%) e
// roșu. Fără bază de date aici: doar socoteala.

const PRAG_PCT = 1;
const ZILE_FACTURA = 120;
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const rot = (v, z) => { const k = Math.pow(10, z == null ? 4 : z); return Math.round(n(v) * k) / k; };

// Media ponderată cu cantitatea a unor { pret, cantitate }; null dacă nu e niciun preț.
function medie(randuri) {
  let val = 0, cant = 0, simplu = 0, cate = 0;
  for (const r of randuri || []) {
    if (!(n(r.pret) > 0)) continue;
    cate++;
    simplu += n(r.pret);
    if (n(r.cantitate) > 0) { val += n(r.pret) * n(r.cantitate); cant += n(r.cantitate); }
  }
  if (!cate) return null;
  return cant > 0 ? val / cant : simplu / cate;
}

// Diferența unui preț găsit față de cel comandat: { lei, pct, rosu }.
function diferenta(comandat, gasit, prag) {
  if (!(n(comandat) > 0) || gasit === null || gasit === undefined || !(n(gasit) > 0)) return null;
  const lei = n(gasit) - n(comandat);
  const pct = (lei / n(comandat)) * 100;
  return { lei: rot(lei), pct: rot(pct, 2), rosu: Math.abs(pct) > (prag == null ? PRAG_PCT : prag) + 1e-9 };
}

const zile = (a, b) => Math.round((Date.parse(String(b).slice(0, 10)) - Date.parse(String(a).slice(0, 10))) / 86400000);

// Facturile care se potrivesc unei linii: același furnizor și produs, emise
// după comandă, în fereastra de zile. Cele mai apropiate de comandă întâi.
function facturilePotrivite(linie, facturi) {
  if (!linie.produs_id || !linie.furnizor_id) return [];
  return (facturi || [])
    .filter((f) => Number(f.produs_id) === Number(linie.produs_id) && Number(f.partener_id) === Number(linie.furnizor_id))
    .map((f) => Object.assign({ dupa: zile(linie.data, f.data_emiterii) }, f))
    .filter((f) => Number.isFinite(f.dupa) && f.dupa >= 0 && f.dupa <= ZILE_FACTURA)
    .sort((a, b) => a.dupa - b.dupa || Number(a.factura_id) - Number(b.factura_id));
}

// Rândul de verificare al unei linii de comandă.
//   linie:    { id, comanda_id, numar, data, furnizor_id, furnizor, moneda, curs (lei pe unitate de monedă; null = necunoscut), produs_id, denumire, cod, um, cantitate, pret_unitar }
//   receptii: [{ comanda_furnizor_linie_id, receptie_id, receptie_numar, cantitate, pret }]  (preț în lei)
//   paleti:   [{ comanda_furnizor_linie_id, cantitate, pret }]                               (preț în lei)
//   facturi:  [{ factura_id, numar, data_emiterii, partener_id, produs_id, cantitate, pret, moneda }]
function rand(linie, receptii, paleti, facturi, prag) {
  const curs = linie.curs === null || linie.curs === undefined ? null : n(linie.curs);
  const comandatLei = curs && curs > 0 ? rot(n(linie.pret_unitar) * curs, 6) : null;
  const rl = (receptii || []).filter((r) => Number(r.comanda_furnizor_linie_id) === Number(linie.id));
  const pl = (paleti || []).filter((p) => Number(p.comanda_furnizor_linie_id) === Number(linie.id));
  const receptie = medie(rl);
  const palet = medie(pl);
  const fp = facturilePotrivite(linie, facturi);
  // Factura în aceeași valută ca și comanda se compară în valuta aceea; altfel în lei.
  const inValuta = fp.length && String(linie.moneda || "RON") !== "RON" && fp.every((f) => String(f.moneda || "RON") === String(linie.moneda));
  const factura = medie(fp.slice(0, 3));
  const dRec = diferenta(comandatLei, receptie, prag);
  const dPal = diferenta(comandatLei, palet, prag);
  const dFac = diferenta(inValuta ? n(linie.pret_unitar) : comandatLei, factura, prag);
  const rosu = Boolean((dRec && dRec.rosu) || (dPal && dPal.rosu) || (dFac && dFac.rosu));
  const verificat = Boolean(dRec || dPal || dFac);
  // Cât costă diferența: pe factură dacă există, altfel pe ce a intrat în stoc.
  const d = dFac || dPal || dRec;
  const cantitate = n(linie.cantitate);
  const cursBani = inValuta && dFac === d ? curs || 0 : 1;
  return {
    linie, comandatLei, receptie, palet, factura, facturaMoneda: inValuta ? linie.moneda : "RON",
    receptii: rl, facturi: fp.slice(0, 3), dRec, dPal, dFac, rosu, verificat,
    valoareDiferenta: d && rosu ? rot(d.lei * cantitate * cursBani, 2) : 0,
    stare: !comandatLei ? "fara_curs" : !verificat ? "neverificat" : rosu ? "diferenta" : "ok",
  };
}

function rezumat(randuri) {
  const r = { linii: randuri.length, verificate: 0, ok: 0, diferente: 0, neverificate: 0, plus: 0, minus: 0 };
  for (const x of randuri) {
    if (x.verificat) r.verificate++;
    if (x.stare === "ok") r.ok++;
    else if (x.stare === "diferenta") { r.diferente++; if (x.valoareDiferenta > 0) r.plus += x.valoareDiferenta; else r.minus += x.valoareDiferenta; }
    else r.neverificate++;
  }
  r.plus = rot(r.plus, 2); r.minus = rot(r.minus, 2);
  return r;
}

module.exports = { PRAG_PCT, ZILE_FACTURA, medie, diferenta, facturilePotrivite, rand, rezumat };
