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
  // Categoria „mărfuri" din depozit (21.12.2026): marfă cumpărată și vândută ca atare, 371, de oriunde ar veni.
  if (c.startsWith("mărf") || c.startsWith("marf")) return "marfuri";
  if (c.startsWith("produs intermediar") || c.startsWith("produse intermediare")) return "intermediare";
  if (c.startsWith("consumabil")) return "consumabile";
  return "materie";
}

// PRODUSE FINITE (345) ȘI MĂRFURI (371) SUNT DOUĂ LUCRURI (Vali, 14.12.2026, cu poza
// regulilor: „produse finite e 345 și mărfuri 371, trebuie separate peste tot, și în
// reguli la note"). În depozit amândouă poartă categoria „produse finite". Le desparte
// de unde vine marfa:
//   • din producția noastră (recepție din producție)            → produse finite, 345;
//   • de la un furnizor (recepție de la furnizor)               → mărfuri, 371;
//   • fără recepție (inventarul de început, intrare de mână)    → produs finit dacă
//     produsul are rețetă sau a fost vreodată pe o comandă de producție; altfel marfă.
// o = { sursa: sursa recepției paletului, facut: produsul are rețetă / s-a produs }.
function felMarfa(categorie, o) {
  const f = fel(categorie);
  if (f !== "finite") return f;
  const sursa = text(o && o.sursa);
  if (sursa === "productie") return "finite";
  if (sursa === "furnizor") return "marfuri";
  return nr(o && o.facut) > 0 ? "finite" : "marfuri";
}
const SQL_FACUT = (p) => `(CASE WHEN ${p}.produs_id IS NOT NULL AND (EXISTS (SELECT 1 FROM retete_componente rcx WHERE rcx.produs_id = ${p}.produs_id) OR EXISTS (SELECT 1 FROM comenzi_productie cpx WHERE cpx.produs_id = ${p}.produs_id)) THEN 1 ELSE 0 END)`;

const OPERATIUNI = {
  receptie: "Recepție de la furnizor",
  receptie_fara_factura: "Recepție, factura nesosită",
  consum_productie: "Materie dată în producție",
  productie_in_curs: "Producție în curs",
  produse_finite: "Produse finite intrate în depozit",
  inchidere_in_curs: "Închiderea producției în curs",
  consum_intern: "Consum intern",
  descarcare_vanzare: "Descărcare de gestiune la vânzare",
  factura_emisa: "Factură emisă",
  factura_emisa_tva: "Factură emisă — TVA",
  factura_furnizor: "Factură de la furnizor",
  factura_furnizor_tva: "Factură de la furnizor — TVA",
  // Notele de bancă, validate din Financiar → Bancă (lib/banca-note.js).
  banca_incasare: "Încasare prin bancă",
  banca_plata: "Plată prin bancă",
  banca_comision: "Comision bancar",
  banca_alta: "Altă operațiune de bancă",
};

// DE UNDE ÎNCEPE (Vali, 14.12.2026): „fă tot doar începând cu noiembrie 2026, nu
// merge mai în spate". Nicio notă propusă înainte de data asta; cele mai vechi,
// neatinse de om, dispar la următoarea generare.
const START = "2026-11-01";
// SUMELE MARI (Vali, 15.12.2026: „sumele mari, peste 300.000 RON, să intre la verificat oricum"). O notă — sau o grupă
// strânsă pe produs — peste prag nu pleacă în Conta și nu se face singură până n-o validează un om, pe ea anume
// (mare_verificata_de). Validarea la grămadă a lunii nu ține loc de verificarea asta.
const PRAG_MARE = 300000;
// PRODUSELE FINITE FĂRĂ PREȚ (Vali, 15.12.2026, cu poza unei note de 16,9 mil. lei pe o recepție „fără preț":
// „asta, dacă e fără preț, nu trebuie să fie în lista pentru Conta"). Nota de produse finite (345 = 711) și cea de
// închidere a producției în curs (711 = 331) își iau valoarea din cost; dacă recepția din producție are un rând primit
// fără preț, valoarea aceea nu e de crezut și nota rămâne la verificat, oricât ar arăta suma.
const OPERATII_PRODUCTIE = ["produse_finite", "inchidere_in_curs"];
async function receptiiFaraPret() {
  const r = await db
    .prepare(
      `SELECT DISTINCT l.receptie_id AS id FROM receptii_linii l
        WHERE COALESCE(l.pret_unitar, 0) <= 0 AND COALESCE(l.cantitate_primita, l.cantitate_asteptata, 0) > 0
          AND l.receptie_id IN (SELECT sursa_id FROM note_contabile WHERE sursa_tip = 'receptie' AND operatiune IN ('produse_finite', 'inchidere_in_curs'))`
    )
    .all()
    .catch(() => []);
  return new Set(r.map((x) => Number(x.id)));
}
// Nota asta stă pe o recepție din producție fără preț?
const eFaraPret = (n, fara) => n.sursa_tip === "receptie" && OPERATII_PRODUCTIE.includes(n.operatiune) && fara.has(Number(n.sursa_id));
const MAI_MULTE = "mai multe produse";
const CLARIFICARE = "473";

// Punctul de plecare. Cheia: operațiune + „:" + felul stocului.
// Aliniate pe 14.12.2026 cu notele din SmartBill Conta (Cash Machine, noiembrie 2026, citite prin API):
// recepție 301 / 371 / 3028 = 401.<analiticul furnizorului>; bon de consum 601 = 301 și 6028 = 3028;
// bon de producție 345 = 711; consum de produse finite 711 = 345. Contul 331 (producție în curs) nu apare
// acolo — notele „producție în curs" și „închidere" sunt cerute de Vali în plus față de ce e în Conta.
// SEMIFABRICATELE („produse intermediare" în depozit) stau pe 341 (Vali, 14.12.2026: „pune și
// produse semifabricate 341"): 341 = 711 când ies din producție, 711 = 341 când se consumă.
// LA RECEPȚIA DE LA FURNIZOR nu există produse finite și nici semifabricate (Vali, tot atunci:
// „recepție, factură nesosită, se poate doar cu mărfuri sau materii prime, nu produse finite"):
// ce se cumpără e marfă (371), materie primă (301) sau consumabil (3028).
const REGULI = {
  "receptie:materie": ["301", "401"],
  "receptie:consumabile": ["3028", "401"],
  "receptie:marfuri": ["371", "401"],
  "receptie_fara_factura:materie": ["301", "408"],
  "receptie_fara_factura:consumabile": ["3028", "408"],
  "receptie_fara_factura:marfuri": ["371", "408"],
  "consum_productie:materie": ["601", "301"],
  "consum_productie:consumabile": ["6028", "3028"],
  "consum_productie:intermediare": ["711", "341"],
  "consum_productie:finite": ["711", "345"],
  "consum_productie:marfuri": ["607", "371"],
  "productie_in_curs:materie": ["331", "711"],
  "productie_in_curs:consumabile": ["331", "711"],
  "productie_in_curs:intermediare": ["331", "711"],
  "productie_in_curs:finite": ["331", "711"],
  "productie_in_curs:marfuri": ["331", "711"],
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
  "consum_intern:marfuri": ["607", "371"],
};
const FELURI = { materie: "materie primă", consumabile: "consumabile", intermediare: "semifabricate (produse intermediare)", finite: "produse finite", marfuri: "mărfuri" };

// „1.480,50", „1480,5", „1480.50" → 1480.5; ce nu e număr → NaN.
function suma(v) {
  let t = text(v).replace(/\s/g, "");
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

const eCont = (s) => /^\d{3,4}(\.[0-9A-Za-z]{1,12}){0,2}$/.test(text(s));

// REGULI ADĂUGATE ȘI ȘTERSE DE OM (Vali, 14.12.2026: „la reguli să pot adăuga una nouă sau
// să șterg din ele"). Lista e: regulile din oficiu (REGULI) care n-au fost șterse, cu conturile
// schimbate unde e cazul, plus cele adăugate (o pereche operațiune + fel de marfă care nu e
// din oficiu). O regulă ștearsă = operațiunea aia, pe felul ăla de marfă, NU mai face note
// (ex. „Producție în curs", dacă 331 nu se folosește); notele ei propuse dispar la următoarea
// generare, cele ținute de om rămân. Se poate pune înapoi oricând.
const OPERATIUNI_CU_REGULI = [...new Set(Object.keys(REGULI).map((k) => k.split(":")[0]))];
const cheieBuna = (cheie) => { const [op, f] = text(cheie).split(":"); return OPERATIUNI_CU_REGULI.includes(op) && !!FELURI[f]; };

async function randuriReguli() {
  return db.prepare("SELECT cheie, cont_debit, cont_credit, modificat_de, modificat_la, COALESCE(stearsa, 0) AS stearsa FROM note_reguli").all().catch(() => []);
}

async function reguli() {
  const scrise = await randuriReguli();
  const h = new Map(scrise.map((r) => [r.cheie, r]));
  const out = [];
  for (const cheie of Object.keys(REGULI)) {
    const [op, f] = cheie.split(":");
    const s = h.get(cheie);
    if (s && nr(s.stearsa)) continue;
    out.push({ cheie, operatiune: op, fel: f, debit: s ? s.cont_debit : REGULI[cheie][0], credit: s ? s.cont_credit : REGULI[cheie][1], implicit: REGULI[cheie], schimbat: !!s, adaugata: false, de: s ? s.modificat_de : "", la: s ? s.modificat_la : "" });
  }
  for (const s of scrise) {
    if (REGULI[s.cheie] || nr(s.stearsa) || !cheieBuna(s.cheie)) continue;
    const [op, f] = s.cheie.split(":");
    out.push({ cheie: s.cheie, operatiune: op, fel: f, debit: s.cont_debit, credit: s.cont_credit, implicit: null, schimbat: false, adaugata: true, de: s.modificat_de || "", la: s.modificat_la || "" });
  }
  const ordine = (r) => OPERATIUNI_CU_REGULI.indexOf(r.operatiune) * 100 + Object.keys(FELURI).indexOf(r.fel);
  return out.sort((a, b) => ordine(a) - ordine(b));
}

// Regulile din oficiu scoase de om, ca să poată fi puse înapoi.
async function reguliSterse() {
  return (await randuriReguli()).filter((s) => nr(s.stearsa) && REGULI[s.cheie]).map((s) => { const [op, f] = s.cheie.split(":"); return { cheie: s.cheie, operatiune: op, fel: f, implicit: REGULI[s.cheie], de: s.modificat_de || "", la: s.modificat_la || "" }; });
}

const MESAJ_CONT = "Contul se scrie cu cifre, cu analitic după punct dacă e cazul (ex. 301 sau 401.00012).";
const scrieRegula = (cheie, debit, credit, stearsa, user) =>
  db.prepare("INSERT INTO note_reguli (cheie, cont_debit, cont_credit, modificat_de, modificat_la, stearsa) VALUES (?, ?, ?, ?, ?, ?)").run(cheie, text(debit), text(credit), (user && user.nume) || null, acum(), stearsa ? 1 : 0);

async function schimbaRegula(cheie, debit, credit, user) {
  const exista = (await reguli()).find((r) => r.cheie === cheie);
  if (!exista) return { ok: false, eroare: "Regula nu există." };
  if (!eCont(debit) || !eCont(credit)) return { ok: false, eroare: MESAJ_CONT };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ?").run(cheie);
  if (exista.adaugata || text(debit) !== REGULI[cheie][0] || text(credit) !== REGULI[cheie][1]) await scrieRegula(cheie, debit, credit, 0, user);
  return { ok: true };
}

async function adaugaRegula(operatiune, felMarfii, debit, credit, user) {
  const cheie = `${text(operatiune)}:${text(felMarfii)}`;
  if (!cheieBuna(cheie)) return { ok: false, eroare: "Alege operațiunea și felul de marfă din liste." };
  if (!eCont(debit) || !eCont(credit)) return { ok: false, eroare: MESAJ_CONT };
  if ((await reguli()).some((r) => r.cheie === cheie)) return { ok: false, eroare: `Regula „${OPERATIUNI[text(operatiune)]} / ${FELURI[text(felMarfii)]}” există deja — schimbă-i conturile în tabel.` };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ?").run(cheie);
  if (!REGULI[cheie] || text(debit) !== REGULI[cheie][0] || text(credit) !== REGULI[cheie][1]) await scrieRegula(cheie, debit, credit, 0, user);
  return { ok: true, cheie };
}

async function stergeRegula(cheie, user) {
  const r = (await reguli()).find((x) => x.cheie === cheie);
  if (!r) return { ok: false, eroare: "Regula nu există." };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ?").run(cheie);
  if (!r.adaugata) await scrieRegula(cheie, REGULI[cheie][0], REGULI[cheie][1], 1, user);
  return { ok: true, regula: r };
}

async function repuneRegula(cheie) {
  if (!REGULI[cheie]) return { ok: false, eroare: "Regula nu e una din oficiu." };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ? AND COALESCE(stearsa, 0) = 1").run(cheie);
  return { ok: true };
}

// CONTURILE FACTURILOR (Vali, 17.12.2026, cererea contabilei: „trebuie să poți modifica formulele
// contabile dacă ceva e greșit în ERP"). Până acum conturile notelor de pe facturi erau scrise în cod
// (701, 707, 4427, 4426). Acum sunt un tabel pe care financiarul îl schimbă din pagină, ca regulile
// de stoc. Stau tot în note_reguli, cu cheia „factura:<ce>" și contul în cont_debit.
//   • Contul SCHIMBAT de om trece înaintea celui învățat din SmartBill Conta pe codul produsului.
//   • Nescris de om: întâi ce s-a învățat din Conta, apoi contul din oficiu de aici.
//   • 7015 pentru produsele făcute de noi (hotărât cu contabilitatea pe 15.12.2026; înainte 701).
//   • 709 pentru factura de discount fără descărcare de stoc (lib/factura-fara-stoc.js).
// Clientul (4111), furnizorul (401) și facturile nesosite (408) rămân fixe: analiticul lor vine din Conta.
const CONTURI_FACTURI = {
  venit_produs: ["7015", "Factură emisă — venit din produsele făcute de noi (credit)"],
  venit_marfa: ["707", "Factură emisă — venit din mărfuri și restul liniilor cu produs (credit)"],
  // Vali, 20.12.2026 (factura de servicii de administrare CSHM3556 ieșise pe 7015): linia scrisă de mână,
  // fără produs din nomenclator, pe o factură făcută în ERP e un serviciu — 704, nu contul învățat din Conta.
  venit_serviciu: ["704", "Factură emisă în ERP — venit din servicii: linii scrise de mână, fără produs din nomenclator (credit)"],
  discount: ["709", "Factură de discount fără descărcare de stoc — reduceri acordate (credit, cu minus)"],
  tva_colectata: ["4427", "Factură emisă — TVA colectată (credit)"],
  tva_deductibila: ["4426", "Factură de la furnizor — TVA deductibilă (debit)"],
  leasing_principal: ["167", "Factură de leasing — rata de capital (debit); analiticul e numărul contractului, 167.<contract>"],
  leasing_dobanda: ["666", "Factură de leasing — dobânda din rată (debit)"],
  leasing_curs: ["668", "Factură de leasing — diferențele de curs la rată, la dobândă și la plată (debit)"],
};

// FACTURILE DE LEASING (Vali, 18.12.2026, cu poza facturii BCR L.4824768 intrate toată pe 668: „leasing-urile
// nu le vreau pe toate în același cont, vreau fiecare contract pe analiticul lui"). Modelul e cel al contabilei,
// din factura BCR L.4808373 din noiembrie: rata de capital a fiecărui contract pe 167.<numărul contractului>,
// toată dobânda pe 666, toate diferențele de curs pe 668. Felul liniei se citește din denumirea ei de pe factură:
//   „Rata - principal - Ctr 188117"                      → principal, contractul 188117
//   „Rata - dobanda - Ctr 188117"                        → dobândă
//   „Diferente de curs rata - principal/dobanda - Ctr …", „Diferente de curs valutar - plata - Ctr …" → curs
// O factură e de leasing dacă are măcar o linie de rată (principal sau dobândă).
function linieLeasing(denumire) {
  const d = text(denumire).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");
  if (/^diferente de curs/.test(d)) return { fel: "curs" };
  if (!/^rata\b/.test(d)) return null;
  if (/\bdobanda\b/.test(d)) return { fel: "dobanda" };
  if (/\bprincipal\b/.test(d)) {
    const m = /\bctr\.?\s*(?:nr\.?\s*)?([a-z0-9]{3,20})\b/.exec(d);
    return { fel: "principal", contract: m ? m[1].toUpperCase() : "" };
  }
  return null;
}
async function conturiFacturi() {
  const scrise = new Map((await randuriReguli()).filter((r) => /^factura:/.test(r.cheie)).map((r) => [r.cheie.slice(8), r]));
  return Object.keys(CONTURI_FACTURI).map((k) => {
    const s = scrise.get(k);
    return { cheie: k, text: CONTURI_FACTURI[k][1], cont: s ? s.cont_debit : CONTURI_FACTURI[k][0], implicit: CONTURI_FACTURI[k][0], schimbat: !!s, de: s ? s.modificat_de || "" : "", la: s ? s.modificat_la || "" : "" };
  });
}
async function schimbaContFactura(cheie, cont, user) {
  if (!CONTURI_FACTURI[text(cheie)]) return { ok: false, eroare: "Contul ăsta nu e în tabel." };
  if (!eCont(cont)) return { ok: false, eroare: MESAJ_CONT };
  await db.prepare("DELETE FROM note_reguli WHERE cheie = ?").run("factura:" + text(cheie));
  if (text(cont) !== CONTURI_FACTURI[text(cheie)][0]) await scrieRegula("factura:" + text(cheie), cont, "", 0, user);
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
    .prepare(
      `SELECT f.id, f.partener_id, f.firma_id, f.document_extern, f.serie, f.numar, f.data_emiterii,
              COALESCE((SELECT SUM(l.cantitate * l.pret_unitar) FROM facturi_linii l WHERE l.factura_id = f.id), 0) AS net
         FROM facturi f WHERE f.activ = 1 AND f.directie = 'achizitie' AND f.status <> 'anulata'`
    )
    .all()
    .catch(() => []);
  const curat = (s) => text(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const gasesteFactura = (r) => {
    const d = curat(r.document_extern);
    if (!d || d.length < 3 || !r.partener_id) return null;
    return facturi.find((f) => Number(f.partener_id) === Number(r.partener_id) && (curat(f.document_extern) === d || curat(`${f.serie || ""}${f.numar || ""}`) === d || (curat(f.document_extern).length >= 4 && (d.endsWith(curat(f.document_extern)) || curat(f.document_extern).endsWith(d))))) || null;
  };
  const cheiReguli = new Set((await reguli()).map((x) => x.cheie));
  const areRegulaRec = (f) => cheiReguli.has("receptie:" + f) || cheiReguli.has("receptie_fara_factura:" + f);
  const peRec = new Map();
  for (const r of rec) {
    // Din oficiu, la recepție semifabricatele merg ca materie primă și „produsele finite" ca marfă;
    // o regulă adăugată de om pentru felul lor (ex. recepție / semifabricate pe 341) are întâietate.
    const crud = fel(r.categorie);
    const fr0 = felMarfa(r.categorie, { sursa: "furnizor" });
    const fr = areRegulaRec(crud) ? crud : fr0 === "intermediare" || fr0 === "finite" ? (fr0 === "finite" ? "marfuri" : "materie") : fr0;
    const k = `${r.id}|${fr}`;
    const g = peRec.get(k) || { r, fel: fr, valoare: 0, paleti: 0, fara_pret: 0 };
    g.valoare += nr(r.valoare); g.paleti += nr(r.paleti); g.fara_pret += nr(r.fara_pret);
    peRec.set(k, g);
  }
  // RECEPȚIA DE LA FURNIZOR ÎȘI CAUTĂ NEAPĂRAT FACTURA (Vali, 14.12.2026, noaptea: „la recepții asociază
  // facturile neapărat; doar recepțiile din producție nu vor avea facturi"). Când numărul de document nu se
  // potrivește (pe recepție e avizul, pe factură alt număr), factura se caută după furnizor și VALOARE: aceeași
  // valoare fără TVA (1% sau 2 lei), cu data la cel mult 10 zile înainte și 45 după recepție. Se leagă doar
  // dacă e o singură factură care se potrivește și n-a luat-o altă recepție; altfel rămâne pe 408, de legat de om.
  const valoareRec = new Map();
  for (const g of peRec.values()) valoareRec.set(Number(g.r.id), (valoareRec.get(Number(g.r.id)) || 0) + nr(g.valoare));
  const dupaNumar = new Map();
  for (const g of peRec.values()) { const f = gasesteFactura(g.r); if (f) dupaNumar.set(Number(g.r.id), f); }
  const luate = new Set([...dupaNumar.values()].map((f) => Number(f.id)));
  const zile = (a, b) => Math.round((new Date(zi(a)) - new Date(zi(b))) / 86400000);
  const dupaValoare = new Map();
  const deCautat = [...new Map([...peRec.values()].map((g) => [Number(g.r.id), g.r])).values()].filter((r) => !dupaNumar.has(Number(r.id)) && r.partener_id);
  deCautat.sort((a, b) => text(zi(a.finalizata_la) || zi(a.data)).localeCompare(text(zi(b.finalizata_la) || zi(b.data))) || a.id - b.id);
  for (const r of deCautat) {
    const v = valoareRec.get(Number(r.id)) || 0;
    const dataRec = zi(r.finalizata_la) || zi(r.data);
    if (!(v > 0) || !dataRec) continue;
    const cand = facturi.filter((f) => {
      if (Number(f.partener_id) !== Number(r.partener_id) || luate.has(Number(f.id)) || !zi(f.data_emiterii)) return false;
      const d = zile(f.data_emiterii, dataRec);
      return d >= -10 && d <= 45 && Math.abs(nr(f.net) - v) <= Math.max(2, v * 0.01);
    });
    if (cand.length !== 1) continue;
    dupaValoare.set(Number(r.id), cand[0]);
    luate.add(Number(cand[0].id));
  }
  // FACTURA GĂSITĂ SCHIMBĂ NOTA RECEPȚIEI DIRECT PE FURNIZOR DOAR DACĂ LUNA RECEPȚIEI NU E ÎNCHISĂ ÎN CONTA
  // (Vali, 14.12.2026, noaptea: „dacă găsești tu factura, leagă automat și schimbă nota direct, dacă luna nu e
  // închisă"). Luna închisă nu se mai atinge: recepția rămâne pe 408, iar factura, în luna ei, stinge 408-ul
  // (408 = 401) în loc să mai încarce o dată stocul. Lunile închise se știu din ce s-a citit din Conta (conta_luni).
  const inchise = new Set((await db.prepare("SELECT firma_id, luna FROM conta_luni WHERE deschisa = 0 OR COALESCE(blocata, 0) = 1").all().catch(() => [])).map((x) => `${Number(x.firma_id)}|${x.luna}`));
  for (const g of peRec.values()) {
    let fact = dupaNumar.get(Number(g.r.id)) || dupaValoare.get(Number(g.r.id)) || null;
    let dupaInchidere = null;
    const lunaRec = text(zi(g.r.finalizata_la) || zi(g.r.data)).slice(0, 7);
    if (fact && inchise.has(`${Number(fact.firma_id) || firma}|${lunaRec}`)) { dupaInchidere = fact; fact = null; }
    if (dupaInchidere) {
      const numeF = text(dupaInchidere.document_extern) || [dupaInchidere.serie, dupaInchidere.numar].filter(Boolean).join("-");
      out.push({
        sursa_tip: "receptie", sursa_id: Number(g.r.id), rol: "stoc:" + g.fel, data: zi(g.r.finalizata_la) || zi(g.r.data),
        operatiune: "receptie_fara_factura", fel: g.fel, suma: bani(g.valoare),
        document: g.r.numar + (text(g.r.document_extern) ? " · " + text(g.r.document_extern) : ""),
        explicatie: `Recepție ${FELURI[g.fel]} de la ${g.r.furnizor || "furnizor nescris"}, factura ${numeF} sosită după închiderea lunii — rămâne pe 408, factura o stinge`,
        partener_id: g.r.partener_id || null, firma_id: Number(dupaInchidere.firma_id) || firma, factura_id: null, factura_408: Number(dupaInchidere.id),
      });
      continue;
    }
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
      `SELECT i.id, i.data, i.destinatie, i.consum_motiv, i.consum_solicitant, i.comanda_numar, COALESCE(p.categorie, '') AS categorie, p.cod AS palet, cp.numar AS productie_numar,
              rcp.sursa AS palet_sursa, ${SQL_FACUT("p")} AS facut
         FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id LEFT JOIN comenzi_productie cp ON cp.id = i.comanda_productie_id
         LEFT JOIN receptii rcp ON rcp.id = p.receptie_id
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
    // Ieșirea din care s-a întors tot (0 kg rămase) n-a consumat nimic: nu face notă.
    if (!(nr(g.cantitate) > 0.0005) && !(Math.abs(nr(g.cost)) > 0.004)) continue;
    const f = felMarfa(i.categorie, { sursa: i.palet_sursa, facut: i.facut });
    const ce = `${[...g.denumiri].slice(0, 2).join(", ")}${g.denumiri.size > 2 ? " …" : ""}, ${g.cantitate.toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${g.um || ""}, palet ${i.palet}${g.faraPret ? " — fără preț de intrare" : ""}`;
    // PRODUSUL notei (Vali, 14.12.2026: „vreau pe același produs o notă, nu pe palet, nu una pe zi; doar valoare
    // la nivel de produs"): după el se strâng notele, în pagină și la trimiterea în Conta.
    const produsul = g.denumiri.size === 1 ? [...g.denumiri][0] : g.denumiri.size > 1 ? MAI_MULTE : null;
    if (i.destinatie === "productie") {
      const doc = i.productie_numar ? "producție " + i.productie_numar : "ieșire spre producție #" + i.id;
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "consum", data: zi(i.data), operatiune: "consum_productie", fel: f, suma: bani(g.cost), document: doc, explicatie: "Dat în consum: " + ce, firma_id: firma, produs: produsul });
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "in_curs", data: zi(i.data), operatiune: "productie_in_curs", fel: f, suma: bani(g.cost), document: doc, explicatie: "Producție în curs: " + ce, firma_id: firma, produs: produsul });
    } else {
      const doc = i.destinatie === "comanda" ? "mostre, comanda " + (i.comanda_numar || "") : "consum intern #" + i.id;
      out.push({ sursa_tip: "iesire", sursa_id: Number(i.id), rol: "consum_intern", data: zi(i.data), operatiune: "consum_intern", fel: f, suma: bani(g.cost), document: doc.trim(), explicatie: `Consum intern${text(i.consum_motiv) ? " (" + text(i.consum_motiv) + ")" : ""}${text(i.consum_solicitant) ? ", cerut de " + text(i.consum_solicitant) : ""}: ${ce}`, firma_id: firma, produs: produsul });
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
    out.push({ sursa_tip: "receptie", sursa_id: Number(r.id), rol: "finite:" + f, data, operatiune: "produse_finite", fel: f, suma: bani(r.valoare), document: doc, explicatie: "Produse obținute: " + ce, firma_id: firma, produs: nr(r.produse) > 1 ? MAI_MULTE : r.produs || null });
    out.push({ sursa_tip: "receptie", sursa_id: Number(r.id), rol: "inchidere:" + f, data, operatiune: "inchidere_in_curs", fel: f, suma: bani(r.valoare), document: doc, explicatie: "Scoaterea din producția în curs: " + ce, firma_id: firma, produs: nr(r.produse) > 1 ? MAI_MULTE : r.produs || null });
  }
  for (const x of await propuneriFacturi(out)) out.push(x);
  return out.filter((p) => p.data && p.data >= START);
}

// ---- facturile emise și cele de la furnizori ---------------------------------
// Emise: tot ce e în ERP — făcute aici sau aduse din SmartBill Facturare.
// De la furnizori: cele aduse din SmartBill (vin prin SPV).
// Conturile: analiticul partenerului din Conta (după CUI) și modelul învățat din
// lunile trecute (conta_model). Ce nu se știe merge pe 473, de lămurit de contabilă.
async function modelul() {
  const firme = await db.prepare("SELECT id, cui FROM firme").all().catch(() => []);
  const cifFirma = new Map(firme.map((f) => [Number(f.id), String(f.cui || "").replace(/\D/g, "")]));
  const r = await db.prepare("SELECT firma_cif, fel, cheie, cont, n FROM conta_model ORDER BY n DESC").all().catch(() => []);
  const h = new Map();
  for (const x of r) { const k = `${x.firma_cif}|${x.fel}|${x.cheie}`; if (!h.has(k)) h.set(k, x.cont); } // primul = cel mai folosit
  return { are: r.length > 0, cont: (firmaId, fel, cheie) => h.get(`${cifFirma.get(Number(firmaId)) || ""}|${fel}|${text(cheie).toLowerCase()}`) || null };
}

async function propuneriFacturi(celelalte) {
  const out = [];
  const firma = await firmaImplicita();
  const M = await modelul();
  const AN = await analitice();
  const CF = new Map((await conturiFacturi()).map((c) => [c.cheie, c]));
  // Contul unei linii: cel scris de om în „Conturile facturilor", apoi cel învățat din Conta, apoi cel din oficiu.
  const contFactura = (cheie, invatat) => { const c = CF.get(cheie); return c.schimbat ? c.cont : invatat || c.cont; };
  // Facturile de furnizor care au deja o recepție legată: stocul e în nota recepției, aici rămâne doar TVA-ul.
  const cuReceptie = new Set((celelalte || []).filter((x) => x.factura_id).map((x) => Number(x.factura_id)));
  // Facturile sosite pentru o recepție dintr-o lună deja închisă: nu mai încarcă stocul, sting 408-ul recepției.
  const sting408 = new Set((celelalte || []).filter((x) => x.factura_408).map((x) => Number(x.factura_408)));
  const linii = await db
    .prepare(
      `SELECT f.id, f.directie, f.serie, f.numar, f.document_extern, SUBSTR(f.data_emiterii, 1, 10) AS data, f.partener_id, f.firma_id, p.nume AS partener,
              CASE WHEN COALESCE(f.fara_stoc, 0) = 1 AND f.fara_stoc_fel = 'discount' THEN 1 ELSE 0 END AS e_discount,
              LOWER(COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat, '')) AS cod,
              CASE WHEN l.produs_id IS NOT NULL AND EXISTS (SELECT 1 FROM retete_componente rc WHERE rc.produs_id = l.produs_id) THEN 1 ELSE 0 END AS produs_aici,
              CASE WHEN l.produs_id IS NULL AND f.sursa_import IS NULL THEN 1 ELSE 0 END AS serviciu,
              SUM(l.cantitate * l.pret_unitar) AS net, SUM(l.cantitate * l.pret_unitar * COALESCE(l.cota_tva, 0) / 100.0) AS tva
         FROM facturi f JOIN parteneri p ON p.id = f.partener_id
         JOIN facturi_linii l ON l.factura_id = f.id LEFT JOIN produse pr ON pr.id = l.produs_id
        WHERE f.activ = 1 AND f.status NOT IN ('anulata', 'ciorna') AND SUBSTR(f.data_emiterii, 1, 10) >= ?
        GROUP BY f.id, f.directie, f.serie, f.numar, f.document_extern, SUBSTR(f.data_emiterii, 1, 10), f.partener_id, f.firma_id, p.nume, 10, 11, 12, 13`
    )
    .all(START)
    .catch((e) => { console.error("[note] facturile:", e.message); return []; });
  const peFactura = new Map();
  for (const l of linii) (peFactura.get(Number(l.id)) || peFactura.set(Number(l.id), []).get(Number(l.id))).push(l);
  // Liniile facturilor de leasing, una câte una, cu denumirea lor (vezi linieLeasing).
  const liniiLeasing = await db
    .prepare(
      `SELECT l.factura_id, l.denumire, l.cantitate * l.pret_unitar AS net
         FROM facturi f JOIN facturi_linii l ON l.factura_id = f.id
        WHERE f.activ = 1 AND f.directie = 'achizitie' AND f.status NOT IN ('anulata', 'ciorna') AND SUBSTR(f.data_emiterii, 1, 10) >= ?
          AND EXISTS (SELECT 1 FROM facturi_linii r WHERE r.factura_id = f.id AND r.denumire ILIKE 'Rata %')
        ORDER BY l.factura_id, l.id`
    )
    .all(START)
    .catch((e) => { console.error("[note] liniile de leasing:", e.message); return []; });
  const leasing = new Map();
  for (const l of liniiLeasing) (leasing.get(Number(l.factura_id)) || leasing.set(Number(l.factura_id), []).get(Number(l.factura_id))).push(l);
  for (const [fid, ll] of leasing) if (!ll.some((l) => { const x = linieLeasing(l.denumire); return x && x.fel !== "curs"; })) leasing.delete(fid);
  for (const [id, ll] of peFactura) {
    const f = ll[0];
    const fid = Number(f.firma_id) || firma;
    const doc = text(f.document_extern) || [f.serie, f.numar].filter((x) => x != null && x !== "").join("-");
    const tva = bani(ll.reduce((s, l) => s + nr(l.tva), 0));
    if (f.directie === "vanzare") {
      const client = (await AN.pentru("4111", fid, f.partener_id)) || "4111";
      const peCont = new Map();
      for (const l of ll) {
        const cont = nr(f.e_discount)
          ? contFactura("discount", null)
          : nr(l.serviciu)
            ? contFactura("venit_serviciu", null)
          : nr(l.produs_aici)
            ? contFactura("venit_produs", M.cont(fid, "venit_produs", l.cod))
            : contFactura("venit_marfa", M.cont(fid, "venit_produs", l.cod) || M.cont(fid, "venit_implicit", ""));
        peCont.set(cont, (peCont.get(cont) || 0) + nr(l.net));
      }
      for (const [cont, net] of peCont) if (Math.abs(net) > 0.004) out.push({ sursa_tip: "factura", sursa_id: id, rol: "venit:" + cont, data: f.data, operatiune: "factura_emisa", suma: bani(net), document: doc, explicatie: `Factură ${doc} — ${f.partener}`, partener_id: f.partener_id, firma_id: fid, debit: client, credit: cont });
      if (Math.abs(tva) > 0.004) out.push({ sursa_tip: "factura", sursa_id: id, rol: "tva", data: f.data, operatiune: "factura_emisa_tva", suma: tva, document: doc, explicatie: `TVA colectată, factura ${doc} — ${f.partener}`, partener_id: f.partener_id, firma_id: fid, debit: client, credit: contFactura("tva_colectata", null) });
    } else {
      const furnizor = (await AN.pentru("401", fid, f.partener_id)) || "401";
      const net = bani(ll.reduce((s, l) => s + nr(l.net), 0));
      const invatat = /\./.test(furnizor) ? M.cont(fid, "cheltuiala_furnizor", furnizor) : null;
      if (sting408.has(id) && Math.abs(net) > 0.004) {
        const nesosite = (await AN.pentru("408", fid, f.partener_id)) || "408";
        out.push({ sursa_tip: "factura", sursa_id: id, rol: "cost", data: f.data, operatiune: "factura_furnizor", suma: net, document: doc, explicatie: `Factură furnizor ${doc} — ${f.partener} — stinge 408 (recepție dintr-o lună închisă)`, partener_id: f.partener_id, firma_id: fid, debit: nesosite, credit: furnizor });
      } else if (!cuReceptie.has(id) && leasing.has(id)) {
        // Factura de leasing: câte un rând pe cont — 167.<contract> pentru fiecare rată de capital, dobânda, diferențele de curs.
        const peCont = new Map();
        const pune = (cont, ce, suma) => { const g = peCont.get(cont) || { ce, suma: 0 }; g.suma += nr(suma); peCont.set(cont, g); };
        for (const l of leasing.get(id)) {
          const x = linieLeasing(l.denumire);
          if (x && x.fel === "principal" && x.contract) pune(`${contFactura("leasing_principal", null)}.${x.contract}`, `rata de capital, contract ${x.contract}`, l.net);
          else if (x && x.fel === "dobanda") pune(contFactura("leasing_dobanda", null), "dobânda", l.net);
          else if (x && x.fel === "curs") pune(contFactura("leasing_curs", null), "diferențe de curs", l.net);
          else pune(invatat || CLARIFICARE, invatat ? "alte linii" : "alte linii — cont de lămurit", l.net);
        }
        for (const [cont, g] of peCont) if (Math.abs(g.suma) > 0.004) out.push({ sursa_tip: "factura", sursa_id: id, rol: "cost:" + cont, data: f.data, operatiune: "factura_furnizor", suma: bani(g.suma), document: doc, explicatie: `Factură furnizor ${doc} — ${f.partener} — ${g.ce}`, partener_id: f.partener_id, firma_id: fid, debit: cont, credit: furnizor });
      } else if (!cuReceptie.has(id) && Math.abs(net) > 0.004) out.push({ sursa_tip: "factura", sursa_id: id, rol: "cost", data: f.data, operatiune: "factura_furnizor", suma: net, document: doc, explicatie: `Factură furnizor ${doc} — ${f.partener}${invatat ? "" : " — cont de lămurit"}`, partener_id: f.partener_id, firma_id: fid, debit: invatat || CLARIFICARE, credit: furnizor });
      if (Math.abs(tva) > 0.004) out.push({ sursa_tip: "factura", sursa_id: id, rol: "tva", data: f.data, operatiune: "factura_furnizor_tva", suma: tva, document: doc, explicatie: `TVA deductibilă, factura ${doc} — ${f.partener}`, partener_id: f.partener_id, firma_id: fid, debit: contFactura("tva_deductibila", null), credit: furnizor });
    }
  }
  return out;
}

// ANALITICUL FURNIZORULUI din SmartBill Conta (Vali: „folosește analiticele din
// SmartBill Conta, nu crea altele decât dacă sunt noi"). Pentru 401 și 408 se
// caută contul analitic al partenerului, după CUI, în planul firmei (conta_conturi).
// Negăsit = rămâne sinteticul și nota o spune; ERP-ul nu inventează analitice.
async function analitice() {
  const firme = await db.prepare("SELECT id, cui FROM firme").all().catch(() => []);
  const cifFirma = new Map(firme.map((f) => [Number(f.id), String(f.cui || "").replace(/\D/g, "")]));
  const r = await db.prepare("SELECT firma_cif, simbol, partener_cif FROM conta_conturi WHERE partener_cif IS NOT NULL AND (simbol LIKE '401.%' OR simbol LIKE '408.%' OR simbol LIKE '4111.%')").all().catch(() => []);
  const h = new Map();
  for (const x of r) h.set(`${x.firma_cif}|${String(x.simbol).split(".")[0]}|${x.partener_cif}`, x.simbol);
  const parteneri = new Map();
  return {
    are: r.length > 0,
    async pentru(cont, firmaId, partenerId) {
      if (!/^(401|408|4111)$/.test(cont) || !partenerId) return null;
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
  // Notele de recepție ținute de om dinainte de despărțirea mărfurilor de produsele finite (14.12.2026)
  // purtau rolul „stoc:finite" și pentru mărfuri; își iau rolul nou, ca propunerea să nu apară a doua oară.
  await db
    .prepare(`UPDATE note_contabile n SET rol = 'stoc:marfuri' WHERE n.sursa_tip = 'receptie' AND n.rol = 'stoc:finite' AND n.operatiune IN ('receptie', 'receptie_fara_factura')
                 AND NOT EXISTS (SELECT 1 FROM note_contabile m WHERE m.sursa_tip = 'receptie' AND m.sursa_id = n.sursa_id AND m.rol = 'stoc:marfuri')`)
    .run()
    .catch((e) => console.error("[note] rolul mărfurilor:", e.message));
  await db
    .prepare(`UPDATE note_contabile n SET rol = 'stoc:materie' WHERE n.sursa_tip = 'receptie' AND n.rol = 'stoc:intermediare' AND n.operatiune IN ('receptie', 'receptie_fara_factura')
                 AND NOT EXISTS (SELECT 1 FROM note_contabile m WHERE m.sursa_tip = 'receptie' AND m.sursa_id = n.sursa_id AND m.rol = 'stoc:materie')`)
    .run()
    .catch(() => null);
  const p = await propuneri();
  const rg = new Map((await reguli()).map((r) => [r.cheie, r]));
  const AN = await analitice();
  // Conturile fiecărei propuneri: date de ea (facturi) sau luate din reguli (stoc și producție).
  for (const x of p) {
    if (x.debit && x.credit) continue;
    const regula = rg.get(`${x.operatiune}:${x.fel}`);
    if (!regula) continue;
    x.debit = regula.debit; x.credit = regula.credit;
    if (!x.partener_id) continue;
    const analitic = await AN.pentru(regula.credit, x.firma_id, x.partener_id);
    if (analitic) x.credit = analitic;
    else if (AN.are && /^(401|408)$/.test(regula.credit)) x.explicatie += " — furnizorul n-are analitic în SmartBill Conta";
  }
  const existente = await db.prepare("SELECT id, sursa_tip, sursa_id, rol, stare, suma, cont_debit, cont_credit, operatiune, data, explicatie, document, produs FROM note_contabile WHERE sursa_tip <> 'manual'").all().catch(() => []);
  const h = new Map(existente.map((n) => [`${n.sursa_tip}|${n.sursa_id}|${n.rol}`, n]));
  // Rolul venitului poartă contul („venit:7015"). Când contul din reguli se schimbă, o factură cu venitul deja
  // validat, modificat sau scris în Conta ar primi încă o notă, pe rolul nou: venitul ei ar apărea de două ori.
  // Facturile astea își țin venitul cum l-a lăsat omul.
  const venitTinut = new Set(existente.filter((n) => n.sursa_tip === "factura" && /^venit:/.test(text(n.rol)) && n.stare !== "propusa").map((n) => Number(n.sursa_id)));
  // La fel la facturile de leasing: costul lor se împarte acum pe conturi („cost:167.188117", „cost:666"…). Factura
  // care are deja costul într-o singură notă ținută de om (validată, modificată sau scrisă în Conta) rămâne cu ea.
  const costTinut = new Set(existente.filter((n) => n.sursa_tip === "factura" && text(n.rol) === "cost" && n.stare !== "propusa").map((n) => Number(n.sursa_id)));
  let noi = 0, actualizate = 0, neatinse = 0;
  const vazute = new Set();
  const deScris = [];
  const deProdus = [];
  const la = acum();
  for (const x of p) {
    if (!x.debit || !x.credit) continue;
    const k = `${x.sursa_tip}|${x.sursa_id}|${x.rol}`;
    if (vazute.has(k)) continue;
    vazute.add(k);
    const n = h.get(k);
    if (!n && x.sursa_tip === "factura" && /^venit:/.test(text(x.rol)) && venitTinut.has(Number(x.sursa_id))) { neatinse++; continue; }
    if (!n && x.sursa_tip === "factura" && /^cost:/.test(text(x.rol)) && costTinut.has(Number(x.sursa_id))) { neatinse++; continue; }
    // Produsul se ține la zi pe orice notă, și pe cele ținute de om: nu e o hotărâre contabilă, e de unde vine nota.
    if (n && text(n.produs) !== text(x.produs)) deProdus.push([Number(n.id), text(x.produs).slice(0, 200) || null]);
    if (!n) {
      deScris.push([x.firma_id || null, x.data, x.operatiune, x.sursa_tip, x.sursa_id, x.rol, x.document, x.debit, x.credit, x.suma, x.explicatie, x.partener_id || null, la, text(x.produs).slice(0, 200) || null]);
      noi++;
    } else if (n.stare === "propusa") {
      if (Math.abs(nr(n.suma) - x.suma) > 0.004 || n.cont_debit !== x.debit || n.cont_credit !== x.credit || n.operatiune !== x.operatiune || n.data !== x.data || n.explicatie !== x.explicatie || n.document !== x.document) {
        await db.prepare("UPDATE note_contabile SET data = ?, operatiune = ?, document = ?, cont_debit = ?, cont_credit = ?, suma = ?, explicatie = ?, generat_la = ? WHERE id = ?").run(x.data, x.operatiune, x.document, x.debit, x.credit, x.suma, x.explicatie, la, n.id);
        actualizate++;
      }
    } else neatinse++;
  }
  for (let i = 0; i < deScris.length; i += 150) {
    const lot = deScris.slice(i, i + 150);
    await db
      .prepare(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare, generat_la, produs) VALUES ${lot.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'propusa', ?, ?)").join(", ")}`)
      .run(...lot.flat());
  }
  for (const [id, produs] of deProdus) await db.prepare("UPDATE note_contabile SET produs = ? WHERE id = ?").run(produs, id).catch(() => null);
  // Operațiunea a dispărut (ieșire întoarsă cu totul, recepție redeschisă, factură anulată) ori e dinaintea datei
  // de început: nota propusă pleacă odată cu ea. Ce a atins omul rămâne.
  const deSters = existente.filter((n) => n.stare === "propusa" && !vazute.has(`${n.sursa_tip}|${n.sursa_id}|${n.rol}`)).map((n) => Number(n.id));
  for (let i = 0; i < deSters.length; i += 500) await db.prepare(`DELETE FROM note_contabile WHERE id IN (${deSters.slice(i, i + 500).join(",")})`).run();
  return { noi, actualizate, neatinse, sterse: deSters.length };
}

// ---- citirea și modificarea -------------------------------------------------
function filtru({ firma, de, la, operatiune, stare } = {}) {
  const unde = ["n.data >= ?", "n.data <= ?"], args = [de, la];
  if (nr(firma)) { unde.push("n.firma_id = ?"); args.push(nr(firma)); }
  if (OPERATIUNI[operatiune] || operatiune === "manual") { unde.push("n.operatiune = ?"); args.push(operatiune); }
  if (["propusa", "modificata", "validata"].includes(stare)) { unde.push("n.stare = ?"); args.push(stare); }
  return { unde: unde.join(" AND "), args };
}

// NOTELE STRÂNSE PE PRODUS: o linie pe operațiune + produs + pereche de conturi, cu suma și câte note are în ea.
// Notele fără produs (recepții, facturi, cele scrise de mână) rămân câte una, pe documentul lor.
async function peProdus(f) {
  const { unde, args } = filtru(f);
  const r = await db
    .prepare(
      `SELECT n.operatiune, COALESCE(n.produs, '') AS produs, n.cont_debit, n.cont_credit, COUNT(*) AS note, SUM(n.suma) AS suma, MIN(n.data) AS de, MAX(n.data) AS la,
              SUM(CASE WHEN ABS(n.suma) < 0.005 THEN 1 ELSE 0 END) AS fara, SUM(CASE WHEN n.stare = 'validata' THEN 1 ELSE 0 END) AS validate,
              SUM(CASE WHEN n.stare = 'modificata' THEN 1 ELSE 0 END) AS modificate, MIN(n.id) AS prima, CASE WHEN MIN(n.firma_id) = MAX(n.firma_id) THEN MIN(n.firma_id) END AS firma_id, MIN(n.document) AS document, MIN(n.explicatie) AS explicatie,
              CASE WHEN COALESCE(n.produs, '') = '' THEN n.id ELSE 0 END AS singura, STRING_AGG(CAST(n.id AS TEXT), ',') AS ids, STRING_AGG(DISTINCT CASE WHEN n.sursa_tip = 'receptie' THEN CAST(n.sursa_id AS TEXT) END, ',') AS receptii
         FROM note_contabile n WHERE ${unde}
        GROUP BY n.operatiune, COALESCE(n.produs, ''), n.cont_debit, n.cont_credit, CASE WHEN COALESCE(n.produs, '') = '' THEN n.id ELSE 0 END
        ORDER BY MAX(n.data) DESC, n.operatiune, COALESCE(n.produs, '')`
    )
    .all(...args)
    .catch((e) => { console.error("[note] pe produs:", e.message); return []; });
  return r.map((x) => Object.assign(x, { produs: x.produs || "", note: nr(x.note), suma: bani(x.suma), fara: nr(x.fara), validate: nr(x.validate), modificate: nr(x.modificate), prima: nr(x.prima), ids: text(x.ids).split(",").filter(Boolean).map(Number), receptii: text(x.receptii).split(",").filter(Boolean).map(Number) }));
}

// `limita` rânduri, cele mai noi întâi (din oficiu toate, până la 20.000 — pentru export).
async function lista(f) {
  const { unde, args } = filtru(f);
  const limita = Math.max(1, Math.min(20000, nr(f && f.limita) || 20000));
  return db
    .prepare(`SELECT n.*, f.nume AS firma, p.nume AS partener, COALESCE(NULLIF(TRIM(fa.document_extern), ''), COALESCE(fa.serie, '') || '-' || COALESCE(CAST(fa.numar AS TEXT), '')) AS factura_asociata FROM note_contabile n LEFT JOIN firme f ON f.id = n.firma_id LEFT JOIN parteneri p ON p.id = n.partener_id LEFT JOIN facturi fa ON fa.id = n.factura_id WHERE ${unde} ORDER BY n.data DESC, n.id DESC LIMIT ${limita}`)
    .all(...args)
    .catch((e) => { console.error("[note] lista:", e.message); return []; });
}

// Totalurile filtrului, socotite în bază (nu pe rândurile afișate): câte note, valoarea, câte fără valoare și centralizatorul.
async function rezumat(f) {
  const { unde, args } = filtru(f);
  const t = await db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(n.suma), 0) AS suma, SUM(CASE WHEN ABS(n.suma) < 0.005 THEN 1 ELSE 0 END) AS fara FROM note_contabile n WHERE ${unde}`).get(...args).catch(() => null);
  const c = await db.prepare(`SELECT n.cont_debit AS debit, n.cont_credit AS credit, COUNT(*) AS note, SUM(n.suma) AS suma FROM note_contabile n WHERE ${unde} GROUP BY n.cont_debit, n.cont_credit`).all(...args).catch(() => []);
  // Analiticele partenerilor se strâng pe sintetic, altfel centralizatorul are o mie de rânduri.
  const h = new Map();
  for (const x of c) {
    const strans = (s) => (/^(401|408|4111|409|419)\./.test(s) ? s.split(".")[0] + ".*" : s);
    const k = `${strans(x.debit)}|${strans(x.credit)}`;
    const g = h.get(k) || { debit: strans(x.debit), credit: strans(x.credit), note: 0, suma: 0 };
    g.note += nr(x.note); g.suma += nr(x.suma);
    h.set(k, g);
  }
  return { note: t ? nr(t.n) : 0, suma: t ? bani(t.suma) : 0, fara: t ? nr(t.fara) : 0, centralizator: [...h.values()].map((g) => Object.assign(g, { suma: bani(g.suma) })).sort((a, b) => a.debit.localeCompare(b.debit) || a.credit.localeCompare(b.credit)) };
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
  if (!Number.isFinite(valoare)) return { ok: false, eroare: "Suma nu e bună." };
  const data = zi(b.data) || n.data;
  const firma = nr(b.firma_id) || n.firma_id || null;
  const valideaza = String(b.valideaza || "") === "1";
  // Factura asociată: câmpul lipsă lasă legătura cum era; gol o desface.
  let facturaId = n.factura_id || null;
  if (b.factura !== undefined) {
    facturaId = idFactura(b.factura) || null;
    if (text(b.factura) && !facturaId) return { ok: false, eroare: "Alege factura din listă (începe cu # și numărul ei din ERP) sau lasă câmpul gol." };
    if (facturaId && !(await facturaCuRest(facturaId))) return { ok: false, eroare: "Factura aleasă nu există." };
  }
  // LEGAREA DE FACTURĂ SCHIMBĂ NOTA (Vali, 14.12.2026: „dacă asociez factura la o
  // notă, se modifică nota corespunzător: practic e vânzare către acel client, nu
  // va mai fi consum intern").
  //   • consum intern + factură EMISĂ  → descărcare de gestiune la vânzare: debitul
  //     trece pe 711 (produse finite, 345 / 341) sau pe 607 (mărfuri și restul),
  //     partenerul și firma devin ale facturii;
  //   • recepție „factura nesosită" + factură de FURNIZOR → recepție pe 401, cu
  //     analiticul furnizorului din Conta, în loc de 408.
  // Contul scris de om în aceeași salvare rămâne al lui: se schimbă doar contul lăsat cum era.
  // Legătura desfăcută de pe o notă astfel schimbată o întoarce la propunerea ERP-ului.
  let operatiune = n.operatiune, partenerId = n.partener_id || null, firmaNota = firma, debitNou = debit, creditNou = credit;
  let explicatie = text(b.explicatie).slice(0, 500) || n.explicatie, stare = valideaza ? "validata" : "modificata", schimbata = "";
  const legataAcum = facturaId && Number(facturaId) !== Number(n.factura_id || 0);
  const fa = facturaId ? await facturaCuRest(facturaId) : null;
  if (legataAcum && fa) {
    const detaliu = () => { const t = text(n.explicatie); const i = t.indexOf(": "); return i > 0 && i < 200 ? t.slice(i + 2) : t; };
    if (n.operatiune === "consum_intern" && fa.directie === "vanzare") {
      operatiune = "descarcare_vanzare";
      if (debit === n.cont_debit) debitNou = /^(345|341)/.test(credit) ? "711" : "607";
      partenerId = fa.partener_id; firmaNota = nr(fa.firma_id) || firma;
      if (explicatie === n.explicatie) explicatie = `Descărcare de gestiune la vânzare, factura ${fa.document} — ${fa.partener}: ${detaliu()}`.slice(0, 500);
      schimbata = `nu mai e consum intern, ci vânzare către ${fa.partener} (${debitNou} = ${creditNou})`;
    } else if (n.operatiune === "receptie_fara_factura" && fa.directie === "achizitie") {
      operatiune = "receptie";
      partenerId = fa.partener_id; firmaNota = nr(fa.firma_id) || firma;
      if (credit === n.cont_credit && /^408/.test(credit)) creditNou = (await (await analitice()).pentru("401", firmaNota, partenerId)) || "401";
      if (explicatie === n.explicatie) explicatie = text(n.explicatie).replace(/, factura nelegată/, `, factura ${fa.document}`).replace(/ — furnizorul n-are analitic în SmartBill Conta/, "").slice(0, 500);
      schimbata = `recepția e acum pe factura furnizorului (${debitNou} = ${creditNou})`;
    }
  }
  const dezlegataAcum = !facturaId && n.factura_id && b.factura !== undefined;
  if (dezlegataAcum && n.sursa_tip !== "manual" && ["descarcare_vanzare", "receptie"].includes(n.operatiune)) {
    stare = "propusa";
    schimbata = "legătura desfăcută: nota se întoarce la propunerea ERP-ului la următoarea actualizare";
  }
  await db
    .prepare("UPDATE note_contabile SET data = ?, firma_id = ?, operatiune = ?, partener_id = ?, cont_debit = ?, cont_credit = ?, suma = ?, explicatie = ?, stare = ?, modificat_de = ?, modificat_la = ?, factura_id = ? WHERE id = ?")
    .run(data, firmaNota, operatiune, partenerId, debitNou, creditNou, bani(valoare), explicatie, stare, (user && user.nume) || null, acum(), facturaId, n.id);
  const f = facturaId ? await facturaCuRest(facturaId) : null;
  return { ok: true, factura: f, depasit: f && f.rest < -0.005 ? bani(-f.rest) : 0, schimbata };
}

// ---- nota legată de o factură -------------------------------------------------
// Vali, 14.12.2026: „aici să poți asocia și cu factura; o factură poate fi
// asociată la mai multe astfel de note, dar se scade suma din ea."
// Fiecare notă poate ține o factură (note_contabile.factura_id). Factura are o
// valoare fără TVA; din ea se scad sumele tuturor notelor legate de ea și se
// vede cât a mai rămas de asociat. Notele făcute chiar din factură (venit, TVA,
// cost) nu intră la socoteală — ele SUNT factura.
const SQL_FACTURA = `SELECT f.id, f.directie, f.serie, f.numar, f.document_extern, SUBSTR(f.data_emiterii, 1, 10) AS data, f.partener_id, f.firma_id, p.nume AS partener,
         COALESCE((SELECT SUM(l.cantitate * l.pret_unitar) FROM facturi_linii l WHERE l.factura_id = f.id), 0) AS net,
         COALESCE((SELECT SUM(n.suma) FROM note_contabile n WHERE n.factura_id = f.id AND n.sursa_tip <> 'factura'), 0) AS asociat
    FROM facturi f JOIN parteneri p ON p.id = f.partener_id`;
const cuRest = (f) => (f ? Object.assign(f, { net: bani(f.net), asociat: bani(f.asociat), rest: bani(nr(f.net) - nr(f.asociat)), document: text(f.document_extern) || [f.serie, f.numar].filter((x) => x != null && x !== "").join("-") }) : null);

async function facturaCuRest(id) {
  return cuRest(await db.prepare(`${SQL_FACTURA} WHERE f.id = ?`).get(nr(id)).catch(() => null));
}

// Facturile dintre care se alege: ale partenerului notei întâi, apoi cele căutate după număr sau nume, apoi cele mai noi.
async function facturiDeAsociat({ partenerId, cauta, doarCautate } = {}) {
  const out = [], vazute = new Set();
  const pune = (lista) => { for (const f of lista) if (!vazute.has(Number(f.id))) { vazute.add(Number(f.id)); out.push(cuRest(f)); } };
  const baza = `${SQL_FACTURA} WHERE f.activ = 1 AND f.status NOT IN ('anulata', 'ciorna')`;
  const c = text(cauta);
  if (c.length >= 2) pune(await db.prepare(`${baza} AND (p.nume ILIKE ? OR COALESCE(f.document_extern, '') ILIKE ? OR (COALESCE(f.serie, '') || COALESCE(CAST(f.numar AS TEXT), '')) ILIKE ? OR REPLACE(REPLACE(COALESCE(f.smartbill_serie, '') || COALESCE(f.smartbill_numar, ''), '-', ''), ' ', '') ILIKE ?) ORDER BY f.data_emiterii DESC, f.id DESC LIMIT 60`).all(`%${c}%`, `%${c}%`, `%${c.replace(/[\s-]/g, "")}%`, `%${c.replace(/[\s-]/g, "")}%`).catch(() => []));
  // Căutarea de sub formular (Vali, 22.12.2026: „când caut aici nr. facturii nu mă duce nicăieri") arată doar ce s-a găsit.
  if (doarCautate) return out;
  if (nr(partenerId)) pune(await db.prepare(`${baza} AND f.partener_id = ? ORDER BY f.data_emiterii DESC, f.id DESC LIMIT 60`).all(nr(partenerId)).catch(() => []));
  if (out.length < 40) pune(await db.prepare(`${baza} AND SUBSTR(f.data_emiterii, 1, 10) >= ? ORDER BY f.data_emiterii DESC, f.id DESC LIMIT 120`).all(START).catch(() => []));
  return out;
}

// „#123 · …" (din lista de alegere) sau „123" → 123; gol → 0.
function idFactura(v) {
  const m = text(v).match(/^#?(\d+)\b/);
  return m ? Number(m[1]) : 0;
}

// Nota modificată se întoarce la propunerea ERP-ului (la următoarea generare se recalculează).
async function laPropunere(id) {
  const n = await db.prepare("SELECT id, sursa_tip FROM note_contabile WHERE id = ?").get(nr(id));
  if (!n) return { ok: false, eroare: "Nota nu există." };
  if (n.sursa_tip === "manual") return { ok: false, eroare: "Nota scrisă de mână nu are o propunere a ERP-ului." };
  await db.prepare("UPDATE note_contabile SET stare = 'propusa', modificat_de = NULL, modificat_la = NULL, factura_id = NULL WHERE id = ?").run(n.id);
  return { ok: true };
}

module.exports = { linieLeasing, CONTURI_FACTURI, conturiFacturi, schimbaContFactura, PRAG_MARE, receptiiFaraPret, eFaraPret, MAI_MULTE, peProdus, OPERATIUNI, OPERATIUNI_CU_REGULI, adaugaRegula, stergeRegula, repuneRegula, reguliSterse, REGULI, FELURI, START, fel, felMarfa, eCont, suma, rezumat, facturaCuRest, facturiDeAsociat, idFactura, reguli, schimbaRegula, propuneri, genereaza, lista, centralizator, modifica, laPropunere, firmaImplicita };
