"use strict";
// NOTE CONTABILE PENTRU STOC ȘI PRODUCȚIE (Vali, 14.12.2026): „la fiecare lot
// de produse generat în producție și dus în depozit trebuie să generăm, pe
// planul de conturi românesc, note contabile pentru orice operațiune. La orice
// intrare de marfă în producție facem producție în curs […], la fel pentru
// bonuri de consum intern sau la recepții, pe care le corelezi cu facturile de
// la furnizori […] și lași posibilitatea adminilor sau Ștefaniei să le modifice."
//
// CE FACE: citește operațiunile din depozit (recepții, ieșiri spre producție,
// intrări din producție, consum intern) și PROPUNE câte o notă contabilă pentru
// fiecare, la valoarea de cost ținută pe paleți (loturi, FIFO — lib/loturi.js).
// Notele se păstrează într-un tabel al lor (note_contabile), nu în motorul de
// balanță (lib/contabilitate.js), care se regenerează din facturi și ar șterge
// orice corectură făcută de om.
//
// TREI REGULI:
//   1. Nota propusă urmează operațiunea: dacă se întoarce marfă din producție
//      sau se corectează prețul recepției, suma se recalculează la următoarea
//      generare. Nota MODIFICATĂ sau VALIDATĂ de om nu mai e atinsă niciodată.
//   2. Conturile vin dintr-un tabel de reguli (note_reguli), pe tip de
//      operațiune și categorie de marfă. Ce e aici, în REGULI, e doar punctul
//      de plecare — monografia uzuală (OMFP 1802). Contabila le schimbă din
//      pagină, o dată, și toate notele propuse de atunci le urmează.
//   3. Nimic nu se trimite nicăieri: notele rămân în ERP. În SmartBill Conta
//      nu se scrie nimic (API-ul lor e oricum doar de citire).
//
// CE NU FACE (încă): TVA-ul și factura furnizorului (le ține motorul de
// balanță, din facturi), descărcarea de gestiune la vânzare, diferențele de
// preț, amortizarea. Analiticele din SmartBill Conta se pot scrie de mână pe
// fiecare notă (ex. 401.00012); alinierea automată cu lunile anterioare din
// Conta se face după ce Conta e conectată prin API.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const bani = (v) => Math.round(nr(v) * 100) / 100;
const text = (v) => String(v == null ? "" : v).trim();
const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const zi = (s) => (/^\d{4}-\d{2}-\d{2}/.test(text(s)) ? text(s).slice(0, 10) : "");

// Categoria paletului → felul stocului. Ce n-are categorie e tratat ca materie primă.
function fel(categorie) {
  const c = text(categorie).toLowerCase();
  if (c.startsWith("produs finit") || c.startsWith("produse finite")) return "finite";
  if (c.startsWith("produs intermediar") || c.startsWith("produse intermediare")) return "intermediare";
  if (c.startsWith("consumabil")) return "consumabile";
  return "materie";
}

const OPERATIUNI = {
  receptie: "Recepție de la furnizor",
  receptie_fara_factura: "Recepție, factura nesosită",
  consum_productie: "Materie dată în producție",
  productie_in_curs: "Producție în curs",
  produse_finite: "Produse finite intrate în depozit",
  inchidere_in_curs: "Închiderea producției în curs",
  consum_intern: "Consum intern",
};

// Punctul de plecare. Cheia: operațiune + „:" + felul stocului.
// Aliniate pe 14.12.2026 cu notele din SmartBill Conta (Cash Machine, noiembrie 2026, citite prin API):
// recepție 301 / 371 / 3028 = 401.<analiticul furnizorului>; bon de consum 601 = 301 și 6028 = 3028;
// bon de producție 345 = 711; consum de produse finite 711 = 345. Contul 331 (producție în curs) nu apare
// acolo — notele „producție în curs" și „închidere" sunt cerute de Vali în plus față de ce e în Conta.
const REGULI = {
  "receptie:materie": ["301", "401"],
  "receptie:consumabile": ["3028", "401"],
  "receptie:intermediare": ["301", "401"],
  "receptie:finite": ["371", "401"],
  "receptie_fara_factura:materie": ["301", "408"],
  "receptie_fara_factura:consumabile": ["3028", "408"],
  "receptie_fara_factura:intermediare": ["301", "408"],
  "receptie_fara_factura:finite": ["371", "408"],
  "consum_productie:materie": ["601", "301"],
  "consum_productie:consumabile": ["6028", "3028"],
  "consum_productie:intermediare": ["711", "341"],
  "consum_productie:finite": ["711", "345"],
  "productie_in_curs:materie": ["331", "711"],
  "productie_in_curs:consumabile": ["331", "711"],
  "productie_in_curs:intermediare": ["331", "711"],
  "productie_in_curs:finite": ["331", "711"],
  "produse_finite:finite": ["345", "711"],
  "produse_finite:intermediare": ["341", "711"],
  "produse_finite:materie": ["345", "711"],
  "produse_finite:consumabile": ["345", "711"],
  "inchidere_in_curs:finite": ["711", "331"],
  "inchidere_in_curs:intermediare": ["711", "331"],
  "inchidere_in_curs:materie": ["711", "331"],
  "inchidere_in_curs:consumabile": ["711", "331"],
  "consum_intern:materie": ["601", "301"],
  "consum_intern:consumabile": ["6028", "3028"],
  "consum_intern:intermediare": ["711", "341"],
  "consum_intern:finite": ["711", "345"],
};
const FELURI = { materie: "materie primă", consumabile: "consumabile", intermediare: "produse intermediare", finite: "produse finite / mărfuri" };

// „1.480,50", „1480,5", „1480.50" → 1480.5; ce nu e număr → NaN.
function suma(v) {
  let t = text(v).replace(/\s/g, "");
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

const eCont = (s) => /^\d{3,4}(\.[0-9A-Za-z]{1,12}){0,2}$/.test(text(s));

async function reguli() {
  const scrise = await db.prepare("SELECT cheie, cont_debit, cont_credit, modificat_de, modificat_la FROM note_reguli").all().catch(() => []);
  const h = new Map(scrise.map((r) => [r.cheie, r]));
  return Object.keys(REGULI).map((cheie) => {
    const [op, f] = cheie.split(":");
    const s = h.get(cheie);
    return { cheie, operatiune: op, fel: f, debit: s ? s.cont_debit : REGULI[cheie][0], credit: s ? s.cont_credit : REGULI[cheie][1], implicit: REGULI[cheie], schimbat: !!s, de: s ? s.modificat_de : "", la: s ? s.modificat_la : "" };
  });
}

async function schimbaRegula(cheie, debit, credit, user) {
  if (!REGULI[cheie]) return { ok: false, eroare: "Regula nu există." };
  if (!eCont(debit) || !eCont(credit)) return { ok: false, eroare: "Contul se scrie cu cifre, cu analitic după punct dacă e cazul (ex. 301 sau 401.00012)." };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ?").run(cheie);
  if (text(debit) !== REGULI[cheie][0] || text(credit) !== REGULI[cheie][1])
    await db.prepare("INSERT INTO note_reguli (cheie, cont_debit, cont_credit, modificat_de, modificat_la) VALUES (?, ?, ?, ?, ?)").run(cheie, text(debit), text(credit), (user && user.nume) || null, acum());
  return { ok: true };
}

async function firmaImplicita() {
  const f = await db.prepare("SELECT id FROM firme ORDER BY implicita DESC, id LIMIT 1").get().catch(() => null);
  return f ? Number(f.id) : null;
}

// ---- ce propune ERP-ul ------------------------------------------------------
// Întoarce [{ sursa_tip, sursa_id, rol, data, operatiune, fel, suma, document, explicatie, partener_id, firma_id }]
async function propuneri() {
  const out = [];
  const firma = await firmaImplicita();

  // 1. Recepțiile de la furnizori, finalizate — pe felul de stoc al paleților.
  const rec = await db
    .prepare(
      `SELECT r.id, r.numar, r.data, r.finalizata_la, r.partener_id, r.document_extern, f.nume AS furnizor,
              COALESCE(p.categorie, '') AS categorie, SUM(COALESCE(p.cantitate_intrare, p.cantitate) * COALESCE(p.pret_unitar, 0)) AS valoare, COUNT(*) AS paleti,
              SUM(CASE WHEN COALESCE(p.pret_unitar, 0) > 0 THEN 0 ELSE 1 END) AS fara_pret
         FROM receptii r JOIN ct_paleti p ON p.receptie_id = r.id
         LEFT JOIN parteneri f ON f.id = r.partener_id
        WHERE r.sursa = 'furnizor' AND r.stare = 'finalizata'
        GROUP BY r.id, r.numar, r.data, r.finalizata_la, r.partener_id, r.document_extern, f.nume, COALESCE(p.categorie, '')`
    )
    .all()
    .catch((e) => { console.error("[note] recepțiile:", e.message); return []; });
  // Factura furnizorului: același partener și același număr de document.
  const facturi = await db
    .prepare("SELECT id, partener_id, firma_id, document_extern, serie, numar FROM facturi WHERE activ = 1 AND directie = 'achizitie' AND status <> 'anulata'")
    .all()
    .catch(() => []);
  const curat = (s) => text(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const gasesteFactura = (r) => {
    const d = curat(r.document_extern);
    if (!d || d.length < 3 || !r.partener_id) return null;
    return facturi.find((f) => Number(f.partener_id) === Number(r.partener_id) && (curat(f.document_extern) === d || curat(`${f.serie || ""}${f.numar || ""}`) === d || (curat(f.document_extern).length >= 4 && (d.endsWith(curat(f.document_extern)) || curat(f.document_extern).endsWith(d))))) || null;
  };
  const peRec = new Map();
  for (const r of rec) {
    const k = `${r.id}|${fel(r.categorie)}`;
    const g = peRec.get(k) || { r, fel: fel(r.categorie), valoare: 0, paleti: 0, fara_pret: 0 };
    g.valoare += nr(r.valoare); g.paleti += nr(r.paleti); g.fara_pret += nr(r.fara_pret);
    peRec.set(k, g);
  }
  for (const g of peRec.values()) {
    const fact = gasesteFactura(g.r);
    out.push({
      sursa_tip: "receptie", sursa_id: Number(g.r.id), rol: "stoc:" + g.fel, data: zi(g.r.finalizata_la) || zi(g.r.data),
      operatiune: fact ? "receptie" : "receptie_fara_factura", fel: g.fel, suma: bani(g.valoare),
      document: g.r.numar + (text(g.r.document_extern) ? " · " + text(g.r.document_extern) : ""),
      explicatie: `Recepție ${FELURI[g.fel]} de la ${g.r.furnizor || "furnizor nescris"}${fact ? `, factura ${text(fact.document_extern) || [fact.serie, fact.numar].filter(Boolean).join("-")}` : ", factura nelegată"}${g.fara_pret ? ` — ${g.fara_pret} ${g.fara_pret === 1 ? "palet fără preț" : "paleți fără preț"}` : ""}`,
      partener_id: g.r.partener_id || null, firma_id: (fact && fact.firma_id) || firma, factura_id: fact ? Number(fact.id) : null,
    });
  }

  // 2. și 4. Ieșirile din depozit spre producție și pe consum intern, la costul paleților (minus ce s-a întors).
  const CL = require("./cost-loturi");
  const bucati = await CL.iesiriPeLoturi("(i.destinatie = 'productie' OR i.destinatie = 'consum' OR (i.destinatie = 'comanda' AND i.consum_motiv IS NOT NULL))", []);
  const ies = await db
    .prepare(
      `SELECT i.id, i.data, i.destinatie, i.consum_motiv, i.consum_solicitant, i.comanda_numar, COALESCE(p.categorie, '') AS categorie, p.cod AS palet, cp.numar AS productie_numar
         FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id LEFT JOIN comenzi_productie cp ON cp.id = i.comanda_productie_id
        WHERE i.intoarsa_la IS NULL AND (i.destinatie IN ('productie', 'consum') OR (i.destinatie = 'comanda' AND i.consum_motiv IS NOT NULL))`
    )
    .all()
    .catch(() => []);
  const peIesire = new Map();
  for (const b of bucati) {
    const g = peIesire.get(b.iesire_id) || { cost: 0, cantitate: 0, um: b.um, denumiri: new Set(), faraPret: 0 };
    g.cost += nr(b.cost); g.cantitate += nr(b.cantitate); g.denumiri.add(b.denumire); if (b.pret === null && b.cantitate > 0) g.faraPret++;
    peIesire.set(b.iesire_id, g);
  }
  for (const i of ies) {
    const g = peIesire.get(Number(i.id));
    if (!g) continue;
    const f = fel(i.categorie);
    const ce = `${[...g.denumiri].slice(0, 2).join(", ")}${g.denumiri.size > 2 ? " …" : ""}, ${g.cantitate.toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${g.um || ""}, palet ${i.palet}${g.faraPret ? " — fără preț de intrare" : ""}`;
    if (i.destinatie === "productie") {
      const doc = i.productie_numar ? "producție " + i.productie_numar : "ieșire spre producție #" + i.id;
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "consum", data: zi(i.data), operatiune: "consum_productie", fel: f, suma: bani(g.cost), document: doc, explicatie: "Dat în consum: " + ce, firma_id: firma });
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "in_curs", data: zi(i.data), operatiune: "productie_in_curs", fel: f, suma: bani(g.cost), document: doc, explicatie: "Producție în curs: " + ce, firma_id: firma });
    } else {
      const doc = i.destinatie === "comanda" ? "mostre, comanda " + (i.comanda_numar || "") : "consum intern #" + i.id;
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "consum_intern", data: zi(i.data), operatiune: "consum_intern", fel: f, suma: bani(g.cost), document: doc.trim(), explicatie: `Consum intern${text(i.consum_motiv) ? " (" + text(i.consum_motiv) + ")" : ""}${text(i.consum_solicitant) ? ", cerut de " + text(i.consum_solicitant) : ""}: ${ce}`, firma_id: firma });
    }
  }

  // 3. Produsele finite intrate din producție în depozit, la costul scris pe paleți.
  const prod = await db
    .prepare(
      `SELECT r.id, r.numar, r.data, r.finalizata_la, cp.numar AS productie_numar, COALESCE(p.categorie, '') AS categorie,
              SUM(COALESCE(p.cantitate_intrare, p.cantitate) * COALESCE(p.pret_unitar, 0)) AS valoare, SUM(COALESCE(p.cantitate_intrare, p.cantitate)) AS cantitate, MAX(p.um) AS um,
              SUM(CASE WHEN COALESCE(p.pret_unitar, 0) > 0 THEN 0 ELSE 1 END) AS fara_pret, MIN(COALESCE(pr.denumire, p.produs_text)) AS produs, COUNT(DISTINCT COALESCE(p.produs_id, 0)) AS produse
         FROM receptii r JOIN ct_paleti p ON p.receptie_id = r.id
         LEFT JOIN comenzi_productie cp ON cp.id = r.comanda_productie_id LEFT JOIN produse pr ON pr.id = p.produs_id
        WHERE r.sursa = 'productie' AND r.stare = 'finalizata'
        GROUP BY r.id, r.numar, r.data, r.finalizata_la, cp.numar, COALESCE(p.categorie, '')`
    )
    .all()
    .catch((e) => { console.error("[note] producția:", e.message); return []; });
  for (const r of prod) {
    const f = fel(r.categorie) === "materie" ? "finite" : fel(r.categorie);
    const doc = `${r.numar}${r.productie_numar ? " · producție " + r.productie_numar : ""}`;
    const ce = `${r.produs || "produs"}${nr(r.produse) > 1 ? " și altele" : ""}, ${nr(r.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${r.um || ""}${nr(r.fara_pret) ? " — cost încă necalculat pe " + r.fara_pret + (nr(r.fara_pret) === 1 ? " palet" : " paleți") : ""}`;
    const data = zi(r.finalizata_la) || zi(r.data);
    out.push({ sursa_tip: "receptie", sursa_id: Number(r.id), rol: "finite:" + f, data, operatiune: "produse_finite", fel: f, suma: bani(r.valoare), document: doc, explicatie: "Produse obținute: " + ce, firma_id: firma });
    out.push({ sursa_tip: "receptie", sursa_id: Number(r.id), rol: "inchidere:" + f, data, operatiune: "inchidere_in_curs", fel: f, suma: bani(r.valoare), document: doc, explicatie: "Scoaterea din producția în curs: " + ce, firma_id: firma });
  }
  return out.filter((p) => p.data);
}

// ANALITICUL FURNIZORULUI din SmartBill Conta (Vali: „folosește analiticele din
// SmartBill Conta, nu crea altele decât dacă sunt noi"). Pentru 401 și 408 se
// caută contul analitic al partenerului, după CUI, în planul firmei (conta_conturi).
// Negăsit = rămâne sinteticul și nota o spune; ERP-ul nu inventează analitice.
async function analiticeFurnizori() {
  const firme = await db.prepare("SELECT id, cui FROM firme").all().catch(() => []);
  const cifFirma = new Map(firme.map((f) => [Number(f.id), String(f.cui || "").replace(/\D/g, "")]));
  const r = await db.prepare("SELECT firma_cif, simbol, partener_cif FROM conta_conturi WHERE partener_cif IS NOT NULL AND (simbol LIKE '401.%' OR simbol LIKE '408.%')").all().catch(() => []);
  const h = new Map();
  for (const x of r) h.set(`${x.firma_cif}|${String(x.simbol).split(".")[0]}|${x.partener_cif}`, x.simbol);
  const parteneri = new Map();
  return {
    are: r.length > 0,
    async pentru(cont, firmaId, partenerId) {
      if (!/^(401|408)$/.test(cont) || !partenerId) return null;
      if (!parteneri.has(Number(partenerId))) {
        const p = await db.prepare("SELECT cui FROM parteneri WHERE id = ?").get(Number(partenerId)).catch(() => null);
        parteneri.set(Number(partenerId), p ? String(p.cui || "").replace(/\D/g, "") : "");
      }
      const cif = parteneri.get(Number(partenerId));
      if (!cif) return null;
      return h.get(`${cifFirma.get(Number(firmaId)) || ""}|${cont}|${cif}`) || null;
    },
  };
}

// Scrie propunerile noi și le aduce la zi pe cele neatinse de om. Întoarce { noi, actualizate, neatinse }.
async function genereaza() {
  const p = await propuneri();
  const rg = new Map((await reguli()).map((r) => [r.cheie, r]));
  const AN = await analiticeFurnizori();
  for (const x of p) {
    const regula = rg.get(`${x.operatiune}:${x.fel}`);
    if (!regula || !x.partener_id) continue;
    const analitic = await AN.pentru(regula.credit, x.firma_id, x.partener_id);
    if (analitic) x.creditAnalitic = analitic;
    else if (AN.are && /^(401|408)$/.test(regula.credit)) x.explicatie += " — furnizorul n-are analitic în SmartBill Conta";
  }
  const existente = await db.prepare("SELECT id, sursa_tip, sursa_id, rol, stare, suma, cont_debit, cont_credit, operatiune, data, explicatie, document FROM note_contabile WHERE sursa_tip <> 'manual'").all().catch(() => []);
  const h = new Map(existente.map((n) => [`${n.sursa_tip}|${n.sursa_id}|${n.rol}`, n]));
  let noi = 0, actualizate = 0, neatinse = 0;
  const vazute = new Set();
  for (const x of p) {
    const k = `${x.sursa_tip}|${x.sursa_id}|${x.rol}`;
    vazute.add(k);
    const regulaBaza = rg.get(`${x.operatiune}:${x.fel}`);
    if (!regulaBaza) continue;
    const regula = x.creditAnalitic ? Object.assign({}, regulaBaza, { credit: x.creditAnalitic }) : regulaBaza;
    const n = h.get(k);
    if (!n) {
      await db
        .prepare(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare, generat_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'propusa', ?)`)
        .run(x.firma_id || null, x.data, x.operatiune, x.sursa_tip, x.sursa_id, x.rol, x.document, regula.debit, regula.credit, x.suma, x.explicatie, x.partener_id || null, acum());
      noi++;
    } else if (n.stare === "propusa") {
      if (Math.abs(nr(n.suma) - x.suma) > 0.004 || n.cont_debit !== regula.debit || n.cont_credit !== regula.credit || n.operatiune !== x.operatiune || n.data !== x.data || n.explicatie !== x.explicatie || n.document !== x.document) {
        await db.prepare("UPDATE note_contabile SET data = ?, operatiune = ?, document = ?, cont_debit = ?, cont_credit = ?, suma = ?, explicatie = ?, generat_la = ? WHERE id = ?").run(x.data, x.operatiune, x.document, regula.debit, regula.credit, x.suma, x.explicatie, acum(), n.id);
        actualizate++;
      }
    } else neatinse++;
  }
  // Operațiunea a dispărut (ieșire întoarsă cu totul, recepție redeschisă): nota propusă pleacă odată cu ea.
  for (const n of existente) {
    if (n.stare === "propusa" && !vazute.has(`${n.sursa_tip}|${n.sursa_id}|${n.rol}`)) await db.prepare("DELETE FROM note_contabile WHERE id = ?").run(n.id);
  }
  return { noi, actualizate, neatinse };
}

// ---- citirea și modificarea -------------------------------------------------
async function lista({ firma, de, la, operatiune, stare } = {}) {
  const unde = ["n.data >= ?", "n.data <= ?"], args = [de, la];
  if (nr(firma)) { unde.push("n.firma_id = ?"); args.push(nr(firma)); }
  if (OPERATIUNI[operatiune]) { unde.push("n.operatiune = ?"); args.push(operatiune); }
  if (["propusa", "modificata", "validata"].includes(stare)) { unde.push("n.stare = ?"); args.push(stare); }
  return db
    .prepare(`SELECT n.*, f.nume AS firma, p.nume AS partener FROM note_contabile n LEFT JOIN firme f ON f.id = n.firma_id LEFT JOIN parteneri p ON p.id = n.partener_id WHERE ${unde.join(" AND ")} ORDER BY n.data DESC, n.id DESC LIMIT 3000`)
    .all(...args)
    .catch((e) => { console.error("[note] lista:", e.message); return []; });
}

// Centralizator: total pe perechea de conturi.
function centralizator(note) {
  const h = new Map();
  for (const n of note) {
    const k = `${n.cont_debit}|${n.cont_credit}`;
    const g = h.get(k) || { debit: n.cont_debit, credit: n.cont_credit, suma: 0, note: 0 };
    g.suma += nr(n.suma); g.note++;
    h.set(k, g);
  }
  return [...h.values()].map((g) => Object.assign(g, { suma: bani(g.suma) })).sort((a, b) => a.debit.localeCompare(b.debit) || a.credit.localeCompare(b.credit));
}

async function modifica(id, b, user) {
  const n = await db.prepare("SELECT * FROM note_contabile WHERE id = ?").get(nr(id));
  if (!n) return { ok: false, eroare: "Nota nu există." };
  const debit = text(b.cont_debit), credit = text(b.cont_credit);
  if (!eCont(debit) || !eCont(credit)) return { ok: false, eroare: "Contul se scrie cu cifre, cu analitic după punct dacă e cazul (ex. 301 sau 401.00012)." };
  const valoare = suma(b.suma);
  if (!(valoare >= 0)) return { ok: false, eroare: "Suma nu e bună." };
  const data = zi(b.data) || n.data;
  const firma = nr(b.firma_id) || n.firma_id || null;
  const valideaza = String(b.valideaza || "") === "1";
  await db
    .prepare("UPDATE note_contabile SET data = ?, firma_id = ?, cont_debit = ?, cont_credit = ?, suma = ?, explicatie = ?, stare = ?, modificat_de = ?, modificat_la = ? WHERE id = ?")
    .run(data, firma, debit, credit, bani(valoare), text(b.explicatie).slice(0, 500) || n.explicatie, valideaza ? "validata" : "modificata", (user && user.nume) || null, acum(), n.id);
  return { ok: true };
}

// Nota modificată se întoarce la propunerea ERP-ului (la următoarea generare se recalculează).
async function laPropunere(id) {
  const n = await db.prepare("SELECT id, sursa_tip FROM note_contabile WHERE id = ?").get(nr(id));
  if (!n) return { ok: false, eroare: "Nota nu există." };
  if (n.sursa_tip === "manual") return { ok: false, eroare: "Nota scrisă de mână nu are o propunere a ERP-ului." };
  await db.prepare("UPDATE note_contabile SET stare = 'propusa', modificat_de = NULL, modificat_la = NULL WHERE id = ?").run(n.id);
  return { ok: true };
}

module.exports = { OPERATIUNI, REGULI, FELURI, fel, eCont, suma, reguli, schimbaRegula, propuneri, genereaza, lista, centralizator, modifica, laPropunere, firmaImplicita };
