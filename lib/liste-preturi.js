"use strict";
// Listele de prețuri ale furnizorilor.
//
// CEREREA LUI VALI, 02.12.2026: „să facem și la partener, dacă e furnizor,
// posibilitatea de a urca o listă de prețuri", din care generatorul de cutii
// să ia prețul plăcii de carton.
//
// O listă = un fișier urcat (Excel sau CSV) sau rânduri scrise de mână, pe un
// furnizor. Fișierul rămâne atașat, ca să se poată verifica oricând de unde a
// venit un preț. Rândurile sunt de orice fel (lista unui furnizor nu e doar
// carton); cele de carton ondulat sunt recunoscute și primesc tipul de
// carton, grosimea, formatul plăcii și prețul adus la m² — singura formă în
// care se pot compara doi furnizori.
//
// Recunoașterea e prudentă: ce nu se înțelege rămâne rând obișnuit, cu prețul
// cum a fost scris, și se poate corecta de mână pe pagină. Un preț pe
// kilogram sau pe tonă NU se transformă în preț pe m² (ar trebui gramajul):
// rămâne necalculat și pagina o spune.

const IU = require("./import-utils");
const CD = require("./cutie-desfasurata");

const MONEDE = ["EUR", "RON", "USD"];
const MAX_FISIER = 8 * 1024 * 1024;
const MAX_RANDURI = 5000;

const ALIASE = {
  denumire: ["denumire", "denumireprodus", "produs", "articol", "descriere", "sortiment", "calitate", "calitatecarton", "tipcarton", "material", "name", "description", "product"],
  cod: ["cod", "codprodus", "codarticol", "sku", "code", "referinta"],
  um: ["um", "unitate", "unitatemasura", "unitatedemasura", "unit"],
  pret: ["pret", "pretunitar", "pretfaratva", "pretunitarfaratva", "pretlista", "pretnet", "price", "unitprice", "preteur", "pretlei", "pretron", "preteurm2", "preteurmp", "pretm2", "pretmp", "eurm2", "eurmp", "leim2", "leimp", "pret1000m2", "preteur1000m2", "preteur1000mp", "eur1000m2", "eur1000mp"],
  moneda: ["moneda", "valuta", "currency"],
  grosime: ["grosime", "grosimemm", "grosimecarton", "thickness"],
  lungime: ["lungime", "lungimemm", "lungimeplaca", "length"],
  latime: ["latime", "latimemm", "latimeplaca", "width"],
  format: ["format", "formatplaca", "dimensiune", "dimensiuni", "dimensiuniplaca", "size"],
  minim: ["cantitateminima", "minim", "comandaminima", "moq", "cantitateminimacomanda"],
  observatii: ["observatii", "obs", "note", "mentiuni", "remarks"],
};

const text = (v) => String(v === null || v === undefined ? "" : v).trim();
const fara = (s) => text(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const rot = (v, z) => { const p = Math.pow(10, z); return Math.round(v * p) / p; };

// Ce spune un rând despre carton, din denumire și din unitatea de măsură.
function caCarton(linie) {
  const den = " " + fara(linie.denumire) + " " + fara(linie.observatii) + " ";
  const um = fara(linie.um).replace(/\s+/g, "");
  const r = { e_carton: 0, tip_carton: null, grosime_mm: null, lungime_mm: null, latime_mm: null, pret_m2: null };
  const tip = den.match(/\b(?:onda|ondul[a-z]*|tip|co|calitate|carton)\s*(bc|eb|b|c|e)\b/) || den.match(/\b(bc|eb)\b/);
  const eCarton = /carton|ondul|\bco\s*[35]\b|\b[35]\s*straturi\b|\bplac[ai]\b/.test(den) || Boolean(tip);
  if (!eCarton) return r;
  r.e_carton = 1;
  if (tip) r.tip_carton = tip[1].toUpperCase();
  else if (/micro\s*ondul/.test(den)) r.tip_carton = "E";
  else if (/\bco\s*5\b|\b5\s*straturi\b/.test(den)) r.tip_carton = "BC";
  else if (/\bco\s*3\b|\b3\s*straturi\b/.test(den)) r.tip_carton = "B";
  const gr = Number(linie.grosime) > 0 ? Number(linie.grosime) : IU.parseNumar((den.match(/(\d+(?:[.,]\d+)?)\s*mm\b(?!\s*x)/) || [])[1] || 0);
  if (gr > 0 && gr <= 15) r.grosime_mm = gr;
  else if (r.tip_carton) r.grosime_mm = CD.carton(r.tip_carton).grosime;
  // Formatul plăcii: din coloanele lui sau din „2000x1000" scris în denumire.
  let l = Number(linie.lungime) || 0, w = Number(linie.latime) || 0;
  if (!(l > 0 && w > 0)) {
    const f = (fara(linie.format) + " " + den).match(/(\d{3,4})\s*(?:x|×|\*)\s*(\d{3,4})/);
    if (f) { l = Number(f[1]); w = Number(f[2]); }
  }
  if (l > 0 && w > 0) { r.lungime_mm = Math.max(l, w); r.latime_mm = Math.min(l, w); }
  // Prețul pe m². Unitatea hotărăște; fără unitate, un rând de carton cu
  // format se socotește pe placă, iar unul fără format rămâne necalculat.
  const pret = Number(linie.pret) || 0;
  if (pret > 0) {
    if (/1000m2|1000mp|miam2|miamp|miedem2|miademp/.test(um)) r.pret_m2 = pret / 1000;
    else if (/^(m2|mp|m²|metrupatrat|metripatrati)$/.test(um)) r.pret_m2 = pret;
    else if (/^(buc|bucata|bucati|placa|placi|pcs|pc)?$/.test(um) && r.lungime_mm) r.pret_m2 = pret / ((r.lungime_mm * r.latime_mm) / 1e6);
    if (r.pret_m2) r.pret_m2 = rot(r.pret_m2, 5);
  }
  return r;
}

// Din rândurile fișierului (tabel de tabele) în rânduri de listă.
function citeste(rows, monedaImplicita) {
  const rr = (rows || []).filter((r) => Array.isArray(r) && r.some((c) => text(c) !== ""));
  if (!rr.length) return { ok: false, eroare: "Fișierul nu are niciun rând." };
  const ih = IU.gasesteRandHeader(rr, ALIASE);
  if (ih < 0) return { ok: false, eroare: "Nu am găsit capul de tabel. Fișierul trebuie să aibă cel puțin o coloană cu denumirea și una cu prețul (de exemplu „Denumire” și „Preț”)." };
  // „m²" se scrie și cu cifra sus; capul se citește ca „m2".
  const cap = rr[ih].map((c) => IU.normalizeHeader(String(c === null || c === undefined ? "" : c).replace(/²/g, "2")));
  const col = {};
  for (const k of Object.keys(ALIASE)) col[k] = IU.gasesteColoana(cap, ALIASE[k]);
  if (col.denumire < 0 || col.pret < 0) return { ok: false, eroare: "Lipsește coloana cu denumirea sau cea cu prețul. Am găsit: " + rr[ih].map(text).filter(Boolean).join(", ") + "." };
  // Capul coloanei de preț spune des și unitatea și moneda („Preț EUR/1000 m²").
  const capPret = cap[col.pret];
  const monedaCap = /eur/.test(capPret) ? "EUR" : /lei|ron/.test(capPret) ? "RON" : null;
  const umCap = /1000m2|1000mp/.test(capPret) ? "1000 m2" : /m2|mp/.test(capPret) ? "m2" : "";
  const v = (r, k) => (col[k] >= 0 ? text(r[col[k]]) : "");
  const linii = [];
  let sarite = 0;
  for (const r of rr.slice(ih + 1, ih + 1 + MAX_RANDURI)) {
    const denumire = v(r, "denumire");
    const pret = IU.parseNumar(v(r, "pret"));
    if (!denumire || !(pret > 0)) { sarite++; continue; }
    const m = v(r, "moneda").toUpperCase().replace("LEI", "RON");
    const linie = {
      denumire: denumire.slice(0, 300), cod: v(r, "cod").slice(0, 80), um: (v(r, "um") || umCap).slice(0, 30), pret: rot(pret, 5),
      moneda: MONEDE.includes(m) ? m : monedaCap || monedaImplicita || "EUR",
      grosime: IU.parseNumar(v(r, "grosime")), lungime: IU.parseNumar(v(r, "lungime")), latime: IU.parseNumar(v(r, "latime")),
      format: v(r, "format"), cantitate_minima: IU.parseNumar(v(r, "minim")) || null, observatii: v(r, "observatii").slice(0, 300),
    };
    linii.push(Object.assign(linie, caCarton(linie)));
  }
  if (!linii.length) return { ok: false, eroare: "Am găsit capul de tabel, dar niciun rând cu denumire și preț." };
  return { ok: true, linii, sarite, coloane: Object.keys(col).filter((k) => col[k] >= 0) };
}

// Un rând scris de mână pe pagină.
function dinFormular(b) {
  const linie = {
    denumire: text(b.denumire).slice(0, 300), cod: text(b.cod).slice(0, 80), um: text(b.um).slice(0, 30), pret: rot(IU.parseNumar(b.pret), 5),
    moneda: MONEDE.includes(text(b.moneda).toUpperCase()) ? text(b.moneda).toUpperCase() : "EUR",
    grosime: IU.parseNumar(b.grosime), lungime: IU.parseNumar(b.lungime), latime: IU.parseNumar(b.latime), format: "",
    cantitate_minima: IU.parseNumar(b.cantitate_minima) || null, observatii: text(b.observatii).slice(0, 300),
  };
  if (!linie.denumire) return { ok: false, eroare: "Scrie denumirea." };
  if (!(linie.pret > 0)) return { ok: false, eroare: "Scrie prețul." };
  // Tipul de carton ales din listă bate ce s-ar ghici din denumire.
  const ales = CD.carton(b.tip_carton);
  const c = caCarton(ales ? Object.assign({}, linie, { denumire: "carton tip " + ales.cheie + " " + linie.denumire }) : linie);
  return { ok: true, linie: Object.assign(linie, c) };
}

// ---------------------------------------------------------------------------
// Baza de date
// ---------------------------------------------------------------------------
const db = () => require("./db");
const acum = () => new Date().toISOString();

async function alePartenerului(partenerId) {
  return db().prepare(
    `SELECT l.id, l.nume, l.valabil_de_la, l.fisier_nume, l.creat_la, l.creat_de, u.nume AS creat_de_nume,
            (SELECT COUNT(*) FROM liste_preturi_linii x WHERE x.lista_id = l.id) AS randuri,
            (SELECT COUNT(*) FROM liste_preturi_linii x WHERE x.lista_id = l.id AND x.e_carton = 1) AS randuri_carton
       FROM liste_preturi l LEFT JOIN utilizatori u ON u.id = l.creat_de
      WHERE l.partener_id = ? AND l.activa = 1 ORDER BY l.id DESC`
  ).all(Number(partenerId)).catch(() => []);
}
async function liniile(listaId) {
  return db().prepare("SELECT * FROM liste_preturi_linii WHERE lista_id = ? ORDER BY ordine, id").all(Number(listaId)).catch(() => []);
}
async function scrieLinie(listaId, l, ordine) {
  await db().prepare(
    `INSERT INTO liste_preturi_linii (lista_id, denumire, cod, um, pret, moneda, e_carton, tip_carton, grosime_mm, lungime_mm, latime_mm, pret_m2, cantitate_minima, observatii, ordine)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(listaId), l.denumire, l.cod || null, l.um || null, l.pret, l.moneda, l.e_carton ? 1 : 0, l.tip_carton || null, l.grosime_mm || null,
    l.lungime_mm || null, l.latime_mm || null, l.pret_m2 || null, l.cantitate_minima || null, l.observatii || null, ordine || 0);
}
async function adauga({ partenerId, nume, valabilDeLa, fisier, linii, user }) {
  const r = await db().prepare(
    `INSERT INTO liste_preturi (partener_id, nume, valabil_de_la, fisier_nume, fisier_tip, fisier, activa, creat_de, creat_la)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) RETURNING id`
  ).get(Number(partenerId), text(nume).slice(0, 120) || "Listă de prețuri", /^\d{4}-\d{2}-\d{2}$/.test(text(valabilDeLa)) ? text(valabilDeLa) : acum().slice(0, 10),
    fisier ? text(fisier.nume).slice(0, 200) : null, fisier ? text(fisier.tip).slice(0, 100) : null, fisier ? fisier.data.toString("base64") : null,
    user ? user.id : null, acum());
  const id = Number(r.id);
  let i = 0;
  for (const l of linii || []) await scrieLinie(id, l, ++i);
  return id;
}
// Lista nu se șterge: se scoate din folosință, ca prețurile deja folosite în
// calcule să rămână de găsit.
async function scoate(partenerId, listaId) {
  await db().prepare("UPDATE liste_preturi SET activa = 0 WHERE id = ? AND partener_id = ?").run(Number(listaId), Number(partenerId));
}
// Rândurile de carton din toate listele în folosință, pentru generator. Dintr-un
// furnizor contează doar lista cea mai nouă: prețurile vechi nu mai sunt oferta lui.
async function cartoane() {
  return db().prepare(
    `SELECT x.id, x.denumire, x.um, x.pret, x.moneda, x.tip_carton, x.grosime_mm, x.lungime_mm, x.latime_mm, x.pret_m2, x.cantitate_minima,
            l.id AS lista_id, l.nume AS lista_nume, l.valabil_de_la, p.id AS partener_id, p.nume AS furnizor
       FROM liste_preturi_linii x JOIN liste_preturi l ON l.id = x.lista_id JOIN parteneri p ON p.id = l.partener_id
      WHERE l.activa = 1 AND x.e_carton = 1 AND x.pret_m2 > 0
        AND l.id = (SELECT MAX(l2.id) FROM liste_preturi l2 WHERE l2.partener_id = l.partener_id AND l2.activa = 1
                      AND EXISTS (SELECT 1 FROM liste_preturi_linii x2 WHERE x2.lista_id = l2.id AND x2.e_carton = 1))
      ORDER BY p.nume, x.tip_carton, x.pret_m2`
  ).all().catch(() => []);
}

module.exports = { MONEDE, MAX_FISIER, ALIASE, caCarton, citeste, dinFormular, alePartenerului, liniile, scrieLinie, adauga, scoate, cartoane };
