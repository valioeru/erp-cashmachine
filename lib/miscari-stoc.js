"use strict";
// Mișcările de stoc pe produs, din CT-Park.
//
// CEREREA LUI VALI, 02.12.2026: „Fă un raport cu mișcări stocuri per produs și
// cu breakdown pe comenzi la click pe stocuri. În rapoarte." · „Cu filtru pe
// perioadă etc. și afișat luna în curs standard."
//
// DE UNDE VIN MIȘCĂRILE. Stocul din ERP e CT-Park; acolo se scrie fiecare lucru
// care schimbă o cantitate:
//   INTRARE   — paletul intrat în depozit (ct_paleti, la data_intrare)
//   ADĂUGARE  — marfă pusă ulterior pe un palet (ct_palet_adaugari)
//   IEȘIRE    — de pe palet, parțială (ct_iesiri_linii) sau cu tot paletul
//               (ct_iesiri fără linii): pe comandă, în producție, la
//               fulfillment sau consum intern
//   CORECȚIE  — cantitate îndreptată de mână pe palet (ct_palet_corectii)
//
// CANTITATEA DE LA INTRARE nu e ținută nicăieri ca atare: linia paletului
// poartă doar cât e pe el ACUM. Se reface din mers:
//   intrat = ce e acum + ce a ieșit parțial − ce s-a adăugat − corecțiile
// Pentru paletul ieșit cu totul, linia rămâne cu ce a plecat, deci socoteala e
// aceeași. Așa, suma mișcărilor unui produs dă exact stocul lui de acum.
//
// Ce NU intră: schimbarea mărfii de pe un palet (corecția „marfă") — cantitatea
// apare la produsul pe care îl poartă linia acum.
//
// Partea de sus e fără bază de date, ca să se poată verifica într-un test.

const EPS = 0.0001;
const nr = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
const rot = (v) => Math.round(nr(v) * 1000) / 1000;
const zi = (v) => String(v === null || v === undefined ? "" : v).slice(0, 10);
const umCurat = (v) => String(v === null || v === undefined ? "" : v).trim().toLowerCase().replace(/\.$/, "")
  .replace(/^(bucata|bucati|bucată|bucăți|buc)$/, "buc").replace(/^(rola|role|rolă)$/, "role").replace(/^(kilogram|kilograme|kg)$/, "kg");

const FELURI = { intrare: "intrare", adaugare: "adăugare pe palet", iesire: "ieșire", corectie: "corecție" };
const DESTINATII = { comanda: "pe comandă", productie: "în producție", fulfillment: "la fulfillment", consum: "consum intern", retur: "retur marfă neconformă" };

// ---------------------------------------------------------------------------
// Din rândurile brute → lista de mișcări, fiecare cu semn:
//   { produs_id, um, data, fel, cantitate (+ intră, − iese), destinatie,
//     comanda_id, comanda_numar, client, aviz_id, palet, cine, nota }
// d = { linii, paletiVechi, iesiriLinii, iesiriIntregi, adaugari, corectii }
// ---------------------------------------------------------------------------
function miscari(d) {
  const out = [];
  const iesitPeLinie = new Map(), adaugatPeLinie = new Map(), corectatPeLinie = new Map();
  const aduna = (m, k, v) => m.set(Number(k), (m.get(Number(k)) || 0) + nr(v));

  for (const i of d.iesiriLinii || []) {
    if (i.palet_linie_id) aduna(iesitPeLinie, i.palet_linie_id, i.cantitate);
    if (!Number(i.produs_id)) continue;
    out.push({ produs_id: Number(i.produs_id), um: umCurat(i.um), data: zi(i.data), fel: "iesire", cantitate: -nr(i.cantitate), destinatie: i.destinatie || "",
      comanda_id: Number(i.comanda_id) || null, comanda_numar: i.comanda_numar || null, client: i.client || null, aviz_id: Number(i.aviz_id) || null, palet: i.palet || "", cine: i.creat_de || "", nota: i.observatii || "" });
  }
  for (const i of d.iesiriIntregi || []) {
    if (!Number(i.produs_id) || !(nr(i.cantitate) > EPS)) continue;
    out.push({ produs_id: Number(i.produs_id), um: umCurat(i.um), data: zi(i.data), fel: "iesire", cantitate: -nr(i.cantitate), destinatie: i.destinatie || "",
      comanda_id: Number(i.comanda_id) || null, comanda_numar: i.comanda_numar || null, client: i.client || null, aviz_id: Number(i.aviz_id) || null, palet: i.palet || "", cine: i.creat_de || "", nota: i.observatii || "", totPaletul: true });
  }
  for (const a of d.adaugari || []) {
    if (a.palet_linie_id) aduna(adaugatPeLinie, a.palet_linie_id, a.cantitate);
    if (!Number(a.produs_id)) continue;
    out.push({ produs_id: Number(a.produs_id), um: umCurat(a.um), data: zi(a.data), fel: "adaugare", cantitate: nr(a.cantitate), palet: a.palet || "", cine: a.creat_de || "", nota: a.observatii || "" });
  }
  for (const c of d.corectii || []) {
    const delta = nr(c.cantitate_noua) - nr(c.cantitate_veche);
    if (c.palet_linie_id) aduna(corectatPeLinie, c.palet_linie_id, delta);
    if (!Number(c.produs_id) || Math.abs(delta) <= EPS) continue;
    out.push({ produs_id: Number(c.produs_id), um: umCurat(c.um), data: zi(c.creat_la), fel: "corectie", cantitate: delta, palet: c.palet || "", cine: c.creat_de || "", nota: c.motiv || "" });
  }
  for (const l of d.linii || []) {
    if (!Number(l.produs_id)) continue;
    const id = Number(l.id);
    const intrat = nr(l.cantitate) + (iesitPeLinie.get(id) || 0) - (adaugatPeLinie.get(id) || 0) - (corectatPeLinie.get(id) || 0);
    if (!(intrat > EPS)) continue;
    out.push({ produs_id: Number(l.produs_id), um: umCurat(l.um), data: zi(l.data_intrare), fel: "intrare", cantitate: intrat, palet: l.palet || "", cine: l.creat_de || "", nota: l.furnizor ? "de la " + l.furnizor : "" });
  }
  for (const p of d.paletiVechi || []) {
    if (!Number(p.produs_id) || !(nr(p.cantitate) > EPS)) continue;
    out.push({ produs_id: Number(p.produs_id), um: umCurat(p.um), data: zi(p.data_intrare), fel: "intrare", cantitate: nr(p.cantitate), palet: p.palet || "", cine: p.creat_de || "", nota: p.furnizor ? "de la " + p.furnizor : "" });
  }
  return out.sort((a, b) => a.data.localeCompare(b.data) || (b.cantitate > 0) - (a.cantitate > 0));
}

// Stocul de acum, numărat direct de pe paleții care sunt încă în depozit — nu
// din mișcări. E cifra pe care o arată și „Stoc la zi"; raportul o pune lângă
// suma mișcărilor și spune dacă nu se potrivesc.
function stocReal(linii, paletiVechi) {
  const m = new Map();
  for (const l of (linii || []).concat(paletiVechi || [])) {
    if (!Number(l.produs_id) || String(l.data_iesire || "").trim() || !(nr(l.cantitate) > EPS)) continue;
    const k = Number(l.produs_id) + "|" + umCurat(l.um);
    m.set(k, (m.get(k) || 0) + nr(l.cantitate));
  }
  return m;
}

// ---------------------------------------------------------------------------
// Rezumatul pe produs și unitate, pentru perioada [de, la].
// `real` = stocul numărat de pe paleți (stocReal); fără el, „acum" e suma
// mișcărilor.
// ---------------------------------------------------------------------------
function rezumat(toate, de, la, produse, real) {
  const pe = new Map();
  const rand = (m) => {
    const k = m.produs_id + "|" + m.um;
    if (!pe.has(k)) {
      const p = (produse && produse.get(m.produs_id)) || {};
      pe.set(k, { cheie: k, produs_id: m.produs_id, um: m.um, denumire: p.denumire || "produs #" + m.produs_id, cod: p.cod || "",
        inceput: 0, intrat: 0, iesit: 0, peComenzi: 0, productie: 0, fulfillment: 0, consum: 0, altele: 0, corectii: 0, sfarsit: 0, acum: 0, miscari: 0, comenzi: new Set() });
    }
    return pe.get(k);
  };
  for (const m of toate) {
    const r = rand(m);
    r.acum += m.cantitate;
    if (m.data < de) { r.inceput += m.cantitate; r.sfarsit += m.cantitate; continue; }
    if (m.data > la) continue;
    r.sfarsit += m.cantitate;
    r.miscari++;
    if (m.fel === "intrare" || m.fel === "adaugare") r.intrat += m.cantitate;
    else if (m.fel === "corectie") r.corectii += m.cantitate;
    else {
      const q = -m.cantitate;
      r.iesit += q;
      if (m.destinatie === "comanda") { r.peComenzi += q; if (m.comanda_id) r.comenzi.add(m.comanda_id); }
      else if (m.destinatie === "productie") r.productie += q;
      else if (m.destinatie === "fulfillment") r.fulfillment += q;
      else if (m.destinatie === "consum") r.consum += q;
      else r.altele += q;
    }
  }
  return [...pe.values()].map((r) => {
    for (const k of ["inceput", "intrat", "iesit", "peComenzi", "productie", "fulfillment", "consum", "altele", "corectii", "sfarsit", "acum"]) r[k] = rot(r[k]);
    r.nrComenzi = r.comenzi.size; delete r.comenzi;
    // Suma mișcărilor față de ce e pe paleți: diferența înseamnă un palet scos
    // fără ieșire scrisă (date vechi) — se arată, nu se ascunde.
    if (real) {
      const adevarat = rot(real.get(r.cheie) || 0);
      r.nepotrivire = Math.abs(r.acum - adevarat) > 0.001 ? rot(r.acum - adevarat) : 0;
      r.acum = adevarat;
    } else r.nepotrivire = 0;
    return r;
  }).sort((a, b) => a.denumire.localeCompare(b.denumire, "ro") || a.um.localeCompare(b.um));
}

// Defalcarea pe comenzi a ieșirilor unui produs, în perioadă: câte o linie pe
// comandă, cu cât a ieșit, de câte ori, între ce date și cu ce avize.
function peComenzi(miscariProdus, de, la) {
  const pe = new Map();
  for (const m of miscariProdus) {
    if (m.fel !== "iesire" || m.destinatie !== "comanda" || m.data < de || m.data > la) continue;
    const k = (m.comanda_id || "fara:" + (m.comanda_numar || "")) + "|" + m.um;
    if (!pe.has(k)) pe.set(k, { comanda_id: m.comanda_id, comanda_numar: m.comanda_numar || (m.comanda_id ? "#" + m.comanda_id : "fără număr"), client: m.client || "", um: m.um, cantitate: 0, iesiri: 0, prima: m.data, ultima: m.data, avize: [] });
    const r = pe.get(k);
    r.cantitate += -m.cantitate; r.iesiri++;
    if (m.data < r.prima) r.prima = m.data;
    if (m.data > r.ultima) r.ultima = m.data;
    if (m.aviz_id && !r.avize.includes(m.aviz_id)) r.avize.push(m.aviz_id);
    if (!r.client && m.client) r.client = m.client;
  }
  return [...pe.values()].map((r) => Object.assign(r, { cantitate: rot(r.cantitate) })).sort((a, b) => b.ultima.localeCompare(a.ultima) || b.cantitate - a.cantitate);
}

// ---------------------------------------------------------------------------
// Citirea din bază. `produsId` = doar un produs (pagina lui), altfel toate.
// ---------------------------------------------------------------------------
async function citeste(produsId) {
  const db = require("./db");
  const pid = Number(produsId) || 0;
  const doar = (col) => (pid ? ` AND ${col} = ${pid}` : "");
  const sigur = (p) => p.catch((e) => { console.error("[miscari-stoc]", e.message); return []; });
  const FURN = "COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), ''))";
  const [linii, paletiVechi, iesiriLinii, iesiriIntregiLinii, iesiriIntregiVechi, adaugari, corectii] = await Promise.all([
    sigur(db.prepare(`SELECT pl.id, pl.produs_id, pl.cantitate, pl.um, p.cod AS palet, p.data_intrare, p.data_iesire, p.creat_de, ${FURN} AS furnizor
                        FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id LEFT JOIN parteneri f ON f.id = p.furnizor_id
                       WHERE pl.produs_id IS NOT NULL${doar("pl.produs_id")}`).all()),
    sigur(db.prepare(`SELECT p.produs_id, p.cantitate, p.um, p.cod AS palet, p.data_intrare, p.data_iesire, p.creat_de, ${FURN} AS furnizor
                        FROM ct_paleti p LEFT JOIN parteneri f ON f.id = p.furnizor_id
                       WHERE p.produs_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ct_palet_linii x WHERE x.palet_id = p.id)${doar("p.produs_id")}`).all()),
    sigur(db.prepare(`SELECT il.palet_linie_id, il.produs_id, il.cantitate, il.um, i.data, i.destinatie, i.comanda_id, i.comanda_numar, i.client, i.aviz_id, i.creat_de, i.observatii, p.cod AS palet
                        FROM ct_iesiri_linii il JOIN ct_iesiri i ON i.id = il.iesire_id JOIN ct_paleti p ON p.id = i.palet_id
                       WHERE i.intoarsa_la IS NULL${doar("il.produs_id")}`).all()),
    sigur(db.prepare(`SELECT pl.produs_id, pl.cantitate, pl.um, i.data, i.destinatie, i.comanda_id, i.comanda_numar, i.client, i.aviz_id, i.creat_de, i.observatii, p.cod AS palet
                        FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id JOIN ct_palet_linii pl ON pl.palet_id = p.id
                       WHERE i.intoarsa_la IS NULL AND NOT EXISTS (SELECT 1 FROM ct_iesiri_linii x WHERE x.iesire_id = i.id)${doar("pl.produs_id")}`).all()),
    sigur(db.prepare(`SELECT p.produs_id, p.cantitate, p.um, i.data, i.destinatie, i.comanda_id, i.comanda_numar, i.client, i.aviz_id, i.creat_de, i.observatii, p.cod AS palet
                        FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id
                       WHERE i.intoarsa_la IS NULL AND NOT EXISTS (SELECT 1 FROM ct_iesiri_linii x WHERE x.iesire_id = i.id)
                         AND NOT EXISTS (SELECT 1 FROM ct_palet_linii y WHERE y.palet_id = p.id)${doar("p.produs_id")}`).all()),
    sigur(db.prepare(`SELECT a.palet_linie_id, COALESCE(a.produs_id, pl.produs_id) AS produs_id, a.cantitate, COALESCE(a.um, pl.um) AS um, a.data, a.creat_de, a.observatii, p.cod AS palet
                        FROM ct_palet_adaugari a JOIN ct_paleti p ON p.id = a.palet_id LEFT JOIN ct_palet_linii pl ON pl.id = a.palet_linie_id
                       WHERE 1 = 1${doar("COALESCE(a.produs_id, pl.produs_id)")}`).all()),
    sigur(db.prepare(`SELECT c.palet_linie_id, pl.produs_id, pl.um, c.cantitate_veche, c.cantitate_noua, c.motiv, c.creat_de, c.creat_la, p.cod AS palet
                        FROM ct_palet_corectii c JOIN ct_paleti p ON p.id = c.palet_id LEFT JOIN ct_palet_linii pl ON pl.id = c.palet_linie_id
                       WHERE c.camp = 'cantitate'${doar("pl.produs_id")}`).all()),
  ]);
  const toate = miscari({ linii, paletiVechi, iesiriLinii, iesiriIntregi: iesiriIntregiLinii.concat(iesiriIntregiVechi), adaugari, corectii });
  const ids = [...new Set(toate.map((m) => m.produs_id))];
  const produse = new Map();
  if (ids.length) {
    const ps = await sigur(db.prepare(`SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod FROM produse WHERE id IN (${ids.join(",")})`).all());
    for (const p of ps) produse.set(Number(p.id), p);
  }
  return { miscari: toate, produse, stocReal: stocReal(linii, paletiVechi) };
}

module.exports = { EPS, FELURI, DESTINATII, umCurat, miscari, rezumat, peComenzi, stocReal, citeste };
