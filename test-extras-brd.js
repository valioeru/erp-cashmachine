"use strict";
// Extrasul de cont BRD urcat ca PDF: citirea textului, tranzactiile, verificarea la ban si importul in Banca.
const path = require("path");
const fs = require("fs");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, { PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp" });
const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
function csv(t) {
  const R = []; let c = "", r = [], q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { r.push(c); c = ""; }
    else if (ch === "\n") { r.push(c); R.push(r); r = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c !== "" || r.length) { r.push(c); R.push(r); }
  return R;
}
function q(sql, p) {
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 400) + "\n-> " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const unul = (sql, p) => { const r = q(sql, p); return r[0] ? Object.values(r[0])[0] : null; };

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  if (/(^|\/)mail$/.test(req)) return { configUtilizator: () => null, trimite: async () => { throw new Error("test: fără email"); } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => {
    const s = String(sql);
    if (/^\s*(UPDATE|DELETE)/i.test(s) && !/RETURNING/i.test(s)) {
      let i = 0;
      const t = s.replace(/\?/g, () => lit(p[i++]));
      const out = execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-c", t], { env: ENV, encoding: "utf8" });
      const m = out.match(/(?:UPDATE|DELETE) (\d+)/);
      return { changes: m ? Number(m[1]) : 0 };
    }
    const r = q(sql, p);
    return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined, changes: r.length };
  },
});



const rute = { get: {}, post: {} };
const router = { get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; }, post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; }, put: () => {}, delete: () => {} };
for (const m of ["banca"]) require(path.join(RAD, "modules", m + ".js")).register(router);

function res() {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = (k, v) => { o.antet[k] = v; };
  o.end = (b) => { o.corp = b || ""; };
  return o;
}
async function cer(metoda, cale, user, { body, query } = {}) {
  let h = rute[metoda][cale];
  let par = {};
  if (!h) {
    for (const [tipar, fn] of Object.entries(rute[metoda])) {
      const re = new RegExp("^" + tipar.replace(/:[^/]+/g, "([^/]+)") + "$");
      const m = re.exec(cale);
      if (m) {
        const nume = (tipar.match(/:[^/]+/g) || []).map((x) => x.slice(1));
        par = Object.fromEntries(nume.map((n, i) => [n, m[i + 1]]));
        h = fn;
        break;
      }
    }
  }
  if (!h) throw new Error("nicio rută pentru " + metoda + " " + cale);
  const r = res();
  await h({ user, params: par, query: query || {}, body: body || {}, res: r, req: { url: cale, method: metoda.toUpperCase(), headers: {} } });
  return r;
}
const unde = (r) => String((r.antet && r.antet.Location) || "");

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));

// ---- corpul testului: extrasul de cont BRD din PDF ----
const zlib = require("zlib");
const PDF = require("./lib/pdf-text");
const EB = require("./lib/extras-brd");
const EI = require("./lib/extrase-istoric");
const EBC = require("./lib/extras-bcr");
const F = 98751;
const FIN = { id: 98752, nume: "Eb Stefania", rol: "financiar" };
const FISIER = "eb-extras-test.pdf";
const IBAN = "RO49AAAA1B31007593840000"; // IBAN-ul de exemplu din standard, nu un cont adevărat
const MOALE = "­"; // „cratima moale" cu care BRD scrie minusul

function curata() {
  q(`DELETE FROM tranzactii_banca WHERE fisier IN ('${FISIER}', 'eb-stricat.pdf', 'eb-altceva.pdf')`);
  q(`DELETE FROM extrase_banca WHERE cont = '${IBAN}' OR fisier LIKE 'eb-%'`);
  q(`DELETE FROM utilizatori WHERE id = ${FIN.id}`);
  q(`DELETE FROM firme WHERE id = ${F}`);
}

// Un PDF mic, făcut ca cele din BRD@ffice (PDFlib): conținut comprimat, lungimea fluxului scrisă ca trimitere,
// iar pagina trimite la o listă de fluxuri, nu direct la flux.
function pdfDin(pagini) {
  const ob = [];
  const pune = (corp) => { ob.push(corp); return ob.length; };
  const esc = (t) => Buffer.from(String(t), "latin1").toString("latin1").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const catalog = pune(null), radacina = pune(null);
  const font = pune("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>");
  const resurse = pune(`<</Font<</F0 ${font} 0 R\n>>\n>>`);
  const copii = [];
  for (const bucati of pagini) {
    const text = "BT\n/F0 7 Tf\n" + bucati.map((b) => `1 0 0 1 ${b.x} ${b.y} Tm\n(${esc(b.s)})Tj`).join("\n") + "\nET\n";
    const comprimat = zlib.deflateSync(Buffer.from(text, "latin1"));
    const flux = pune(null);
    const lungime = pune(String(comprimat.length));
    ob[flux - 1] = { dict: `<</Length ${lungime} 0 R\n/Filter/FlateDecode\n>>`, flux: comprimat };
    const lista = pune(`[ ${flux} 0 R]`);
    copii.push(pune(`<</Type/Page\n/Parent ${radacina} 0 R\n/Contents ${lista} 0 R\n/Resources ${resurse} 0 R\n/MediaBox[0 0 595 842]\n>>`));
  }
  ob[catalog - 1] = `<</Type/Catalog\n/Pages ${radacina} 0 R\n>>`;
  ob[radacina - 1] = `<</Type/Pages\n/Count ${copii.length}\n/Kids[${copii.map((c) => c + " 0 R").join(" ")}]\n>>`;
  const parti = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  ob.forEach((o, i) => {
    if (o && o.flux) parti.push(Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, "latin1"), o.flux, Buffer.from("\nendstream\nendobj\n", "latin1"));
    else parti.push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1"));
  });
  parti.push(Buffer.from(`trailer\n<</Size ${ob.length + 1}/Root ${catalog} 0 R>>\n%%EOF\n`, "latin1"));
  return Buffer.concat(parti);
}

// Paginile unui extras BRD, cu bucățile așezate pe coloanele lui: 59 Nr. · 87 date · 147 detalii · 285 partener · 427 referințe · ~535 sumă.
function extrasul({ sumaA = "1.139,82", soldFinal = "5.739,31", titlu = "Extras de cont" } = {}) {
  const subsol = (y, pagina) => [{ x: 388, y, s: "Acest extras de cont este valabil fara semnatura" }, { x: 388, y: y - 10, s: "Tiparit in data de  15.12.2031 la ora 06:25:03," }, { x: 388, y: y - 20, s: "Pagina " + pagina }];
  const cap = (y) => [
    { x: 59, y, s: "Nr." }, { x: 87, y, s: "Data inregistrarii" }, { x: 147, y, s: "Detalii" }, { x: 286, y, s: "Beneficiar / Platitor" }, { x: 427, y, s: "Referinta client" }, { x: 512, y, s: "Suma" },
    { x: 87, y: y - 10, s: "Data valutei" }, { x: 286, y: y - 10, s: "CUI / CNP" }, { x: 427, y: y - 10, s: "Referinta banca" }, { x: 286, y: y - 21, s: "IBAN" },
  ];
  const p1 = [
    ...subsol(743, 1),
    { x: 59, y: 699, s: titlu },
    { x: 61, y: 676, s: "De la data de" }, { x: 234, y: 676, s: "01.12.2031" },
    { x: 61, y: 666, s: "Pana la data de" }, { x: 234, y: 666, s: "15.12.2031" },
    { x: 59, y: 653, s: "Detinator cont" }, { x: 356, y: 653, s: "Numar cont" }, { x: 544, y: 653, s: "Valuta" },
    { x: 59, y: 642, s: "EB FIRMA SRL" }, { x: 356, y: 642, s: IBAN }, { x: 549, y: 642, s: "RON" },
    { x: 59, y: 624, s: "Sold initial" }, { x: 232, y: 624, s: "50.000,00" }, { x: 356, y: 624, s: "Suma debite" }, { x: 528, y: 624, s: MOALE + "45.500,51" },
    { x: 59, y: 613, s: "Sold final" }, { x: 246, y: 613, s: soldFinal }, { x: 356, y: 613, s: "Suma credite" }, { x: 530, y: 613, s: "1.239,82" },
    ...cap(577),
    // 1. încasare, cu CUI
    { x: 59, y: 542, s: "1." }, { x: 87, y: 542, s: "14.12.2031" }, { x: 147, y: 542, s: "TransCr" + MOALE + "IncIntra" }, { x: 285, y: 542, s: "EB CLIENT SA" }, { x: 427, y: 542, s: "OPH2031121400000" }, { x: 538, y: 542, s: sumaA },
    { x: 147, y: 535, s: "FF.3405/13.11.31 Multix" },
    { x: 87, y: 531, s: "14.12.2031" }, { x: 285, y: 531, s: "CUI/CNP363367" }, { x: 427, y: 531, s: "003" },
    { x: 285, y: 520, s: IBAN },
    // 2. plată, minus scris cu cratimă moale, partener fără CUI
    { x: 59, y: 506, s: "2." }, { x: 87, y: 506, s: "14.12.2031" }, { x: 147, y: 506, s: "Pl Inst Paymnt" }, { x: 285, y: 506, s: "EB FURNIZOR" }, { x: 427, y: 506, s: "OPH2031121421203" }, { x: 530, y: 506, s: MOALE + "45.500,00" },
    { x: 147, y: 499, s: "FACT BRD Office" },
    { x: 87, y: 495, s: "14.12.2031" }, { x: 285, y: 495, s: "/" }, { x: 427, y: 495, s: "069" },
    { x: 285, y: 485, s: IBAN },
    // 3. comision, fără partener; detaliile rupte pe două rânduri, primul mai scurt de 27 de caractere
    { x: 59, y: 470, s: "3." }, { x: 87, y: 470, s: "13.12.2031" }, { x: 147, y: 470, s: "Comision" }, { x: 427, y: 470, s: "OPH2031121421203" }, { x: 548, y: 470, s: MOALE + "0,51" },
    { x: 147, y: 463, s: "2I" + MOALE + "Comision Tx.Instant BRD" },
    { x: 87, y: 460, s: "12.12.2031" }, { x: 427, y: 460, s: "069" },
    { x: 147, y: 456, s: "Office" },
  ];
  const p2 = [
    ...subsol(743, 2),
    ...cap(700),
    // 4. pe pagina a doua: detalii rupte în mijlocul cuvântului (rând plin, de 27 de caractere) și un CNP de persoană fizică
    { x: 59, y: 660, s: "4." }, { x: 87, y: 660, s: "12.12.2031" }, { x: 147, y: 660, s: "TransCr" + MOALE + "IncInter" }, { x: 285, y: 660, s: "EB PERSOANA FIZICA" }, { x: 427, y: 660, s: "OPH2634507032440" }, { x: 544, y: 660, s: "100,00" },
    { x: 147, y: 653, s: "/ROC/F.CSHMUPA0098/07.12.20" },
    { x: 87, y: 649, s: "12.12.2031" }, { x: 285, y: 649, s: "CUI/CNP1" + "850101" + "123456" }, { x: 427, y: 649, s: "000" },
    { x: 147, y: 646, s: "26/RFB/2450 Automat" },
    { x: 285, y: 639, s: IBAN },
  ];
  return [p1, p2];
}

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F}, 'Eb Firma SRL', 'RO98751', 0, 1)`);
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${FIN.id}, '${FIN.nume}', 'eb${FIN.id}@test.ro', 'x', 'y', '${FIN.rol}', 1)`);
  let r;
  const bun = pdfDin(extrasul());

  console.log("\n── Textul din PDF, cu poziția lui ──────────────────────────");
  const pg = PDF.pagini(bun);
  egal("două pagini, cu bucățile lor de text", [pg.length, pg[0].bucati.length > 40, pg[1].bucati.length > 10], [2, true, true]);
  const titlu = pg[0].bucati.find((b) => b.s === "Extras de cont");
  egal("fiecare bucată își știe locul pe pagină", titlu && [titlu.x, titlu.y], [59, 699]);
  const rand1 = PDF.randuri(pg[0]).find((x) => x.celule[0] && x.celule[0].s === "1.");
  egal("bucățile de pe aceeași înălțime fac un rând, de la stânga la dreapta", rand1.celule.map((c) => c.s.replace(MOALE, "-")), ["1.", "14.12.2031", "TransCr-IncIntra", "EB CLIENT SA", "OPH2031121400000", "1.139,82"]);
  let err = "";
  try { PDF.pagini(Buffer.from("nu sunt un pdf")); } catch (e) { err = e.message; }
  bine("un fișier care nu e PDF e refuzat cu vorbe, nu cu o excepție oarbă", /nu e un PDF/.test(err), err);

  console.log("\n── Extrasul BRD ────────────────────────────────────────────");
  const x = EB.citeste(bun);
  egal("antetul: titular, cont, valută, perioadă, solduri și totaluri", [x.titular, x.cont, x.valuta, x.de, x.la, x.sold_initial, x.sold_final, x.suma_debite, x.suma_credite], ["EB FIRMA SRL", IBAN, "RON", "2031-12-01", "2031-12-15", 50000, 5739.31, -45500.51, 1239.82]);
  egal("patru tranzacții, în ordinea din extras, și pe pagina a doua", x.tranzactii.map((t) => [t.nr, t.data, t.suma]), [[1, "2031-12-14", 1139.82], [2, "2031-12-14", -45500], [3, "2031-12-13", -0.51], [4, "2031-12-12", 100]]);
  egal("încasarea: tipul, detaliile, partenerul, CUI-ul, contul lui și referințele", [x.tranzactii[0].tip, x.tranzactii[0].detalii, x.tranzactii[0].partener, x.tranzactii[0].cui, x.tranzactii[0].iban, x.tranzactii[0].ref_client, x.tranzactii[0].ref_banca], ["TransCr-IncIntra", "FF.3405/13.11.31 Multix", "EB CLIENT SA", "363367", IBAN, "OPH2031121400000", "003"]);
  egal("plata: minusul scris cu cratimă moale e citit ca minus; partenerul fără CUI rămâne fără", [x.tranzactii[1].suma, x.tranzactii[1].partener, x.tranzactii[1].cui], [-45500, "EB FURNIZOR", ""]);
  egal("comisionul: fără partener, cu data valutei a lui și detaliile lipite cu spațiu", [x.tranzactii[2].partener, x.tranzactii[2].data_valuta, x.tranzactii[2].detalii], ["", "2031-12-12", "2I-Comision Tx.Instant BRD Office"]);
  egal("detaliile rupte în mijlocul cuvântului (rând plin) se lipesc fără spațiu", x.tranzactii[3].detalii, "/ROC/F.CSHMUPA0098/07.12.2026/RFB/2450 Automat");
  bine("CNP-ul unei persoane fizice nu se păstrează nicăieri", x.tranzactii[3].cui === "" && !JSON.stringify(x).includes("1" + "850101" + "123456") && !JSON.stringify(EB.caRanduri(x)).includes("850101"), JSON.stringify(x.tranzactii[3]));
  egal("forma pentru import: dată, descriere cu partener și referință, sumă cu semn", EB.caRanduri(x).slice(0, 3), [["Data", "Descriere", "Suma", "Referinta"], ["2031-12-14", "TransCr-IncIntra FF.3405/13.11.31 Multix — EB CLIENT SA (CUI 363367) [OPH2031121400000/003]", "1139.82", "OPH2031121400000/003"], ["2031-12-14", "Pl Inst Paymnt FACT BRD Office — EB FURNIZOR [OPH2031121421203/069]", "-45500.00", "OPH2031121421203/069"]]);

  console.log("\n── Nu se ghicește ──────────────────────────────────────────");
  err = "";
  try { EB.citeste(pdfDin(extrasul({ sumaA: "1.139,83" }))); } catch (e) { err = e.message; }
  bine("o sumă care nu se potrivește cu totalul din extras oprește tot importul și spune diferența", /nu se verifică la ban/.test(err) && /1239\.83/.test(err) && /1239\.82/.test(err), err);
  err = "";
  try { EB.citeste(pdfDin(extrasul({ soldFinal: "5.739,30" }))); } catch (e) { err = e.message; }
  bine("la fel și un sold final care nu iese", /sold final 5739\.3/.test(err), err);
  err = "";
  try { EB.citeste(pdfDin(extrasul({ titlu: "Extras cont factoring" }))); } catch (e) { err = e.message; }
  bine("alt raport BRD (factoring) nu e luat drept extras de cont", /nu e un extras de cont BRD/.test(err), err);
  egal("sumele: mii cu punct, zecimale cu virgulă, minus cu cratimă moale; altceva nu e sumă", [EB.suma("1.139,82"), EB.suma(MOALE + "634.402,49"), EB.suma("-0,51"), EB.suma("464,52"), EB.suma("14.12.2031"), EB.suma("003")], [1139.82, -634402.49, -0.51, 464.52, null, null]);

  console.log("\n── Importul în Bancă ───────────────────────────────────────");
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: FISIER, data: bun }] } } });
  bine("PDF-ul urcat intră: patru tranzacții noi, iar mesajul spune că extrasul e verificat", r.cod === 302 && /importate=4/.test(unde(r)) && /sarite=0/.test(unde(r)) && /verificat/.test(decodeURIComponent(unde(r))), r.cod + " " + unde(r).slice(0, 160));
  const tr = q(`SELECT data, suma, descriere, referinta, cont, firma_id, tip, data_valuta, partener_nume, partener_cui FROM tranzactii_banca WHERE fisier = '${FISIER}' ORDER BY data DESC, suma DESC`);
  egal("fiecare tranzacție are data și suma ei", tr.map((t) => [t.data, Number(t.suma)]), [["2031-12-14", 1139.82], ["2031-12-14", -45500], ["2031-12-13", -0.51], ["2031-12-12", 100]]);
  egal("…și contul, firma (după titular), tipul operațiunii și partenerul din extras", [tr[0].cont, Number(tr[0].firma_id), tr[0].tip, tr[0].partener_nume, tr[0].partener_cui, tr[2].tip, tr[2].data_valuta], [IBAN, F, "TransCr-IncIntra", "EB CLIENT SA", "363367", "Comision", "2031-12-12"]);
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: FISIER, data: bun }] } } });
  bine("același extras urcat a doua oară nu dublează nimic", /importate=0/.test(unde(r)) && /sarite=4/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM tranzactii_banca WHERE fisier = '${FISIER}'`)) === 4, unde(r).slice(0, 120));
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-stricat.pdf", data: pdfDin(extrasul({ sumaA: "9.999,99" })) }] } } });
  bine("un extras care nu se verifică nu lasă nimic în urmă și spune de ce", r.cod === 200 && /nu se verifică la ban/.test(r.corp) && Number(unul("SELECT COUNT(*) FROM tranzactii_banca WHERE fisier = 'eb-stricat.pdf'")) === 0, r.cod);
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-altceva.pdf", data: Buffer.from("%PDF-1.4\nnimic\n%%EOF") }] } } });
  bine("un PDF fără pagini citibile e refuzat cu un mesaj", r.cod === 200 && /PDF/.test(r.corp) && Number(unul("SELECT COUNT(*) FROM tranzactii_banca WHERE fisier = 'eb-altceva.pdf'")) === 0, r.cod + " " + String(r.corp).replace(/<[^>]+>/g, " ").slice(-200));
  r = await cer("get", "/banca", FIN, { query: { importate: "4", propuse: "1", sarite: "2", extras: "Extras BRD EB FIRMA SRL" } });
  bine("pagina Bancă primește PDF, spune cum și arată rezultatul importului", r.cod === 200 && r.corp.includes('accept=".csv,.xls,.xlsx,.pdf,.zip"') && r.corp.includes("data-pdf-brd") && r.corp.includes("data-mesaj-import") && r.corp.includes("Extras BRD EB FIRMA SRL"), r.cod);

  console.log("\n── Istoricul extraselor și Drive ───────────────────────────");
  const ist = q(`SELECT * FROM extrase_banca WHERE cont = '${IBAN}'`);
  egal("extrasul urcat de două ori rămâne un singur rând în istoric, cu perioada, soldurile și firma lui", ist.map((e) => [e.de_la, e.pana_la, Number(e.sold_initial), Number(e.sold_final), Number(e.tranzactii), Number(e.firma_id), e.banca]), [["2031-12-01", "2031-12-15", 50000, 5739.31, 4, F, "BRD"]]);
  bine("fără Drive legat, importul rămâne făcut și rândul ține minte de ce fișierul nu e sus", ist[0] && !ist[0].drive_link && /GOOGLE_DRIVE_FOLDER/.test(ist[0].drive_motiv || ""), JSON.stringify(ist[0] && ist[0].drive_motiv));
  egal("extrasul stricat nu ajunge în istoric", Number(unul("SELECT COUNT(*) FROM extrase_banca WHERE fisier IN ('eb-stricat.pdf', 'eb-altceva.pdf')")), 0);
  const urcari = [];
  const driveFals = { cale: async (b) => { urcari.push(["cale", b]); return "dosar1"; }, urca: async (o) => { urcari.push(["urca", o.nume, o.mime, o.parinte, o.continut.length]); return { id: "fis1", link: "https://drive.test/fis1" }; } };
  const vechiDosar = process.env.GOOGLE_DRIVE_FOLDER;
  process.env.GOOGLE_DRIVE_FOLDER = "radacina";
  const dr = await EI.inDrive(ist[0].id, { nume: FISIER, mime: "application/pdf", continut: bun }, driveFals);
  if (vechiDosar === undefined) delete process.env.GOOGLE_DRIVE_FOLDER; else process.env.GOOGLE_DRIVE_FOLDER = vechiDosar;
  egal("în Drive fișierul merge în Extrase bancă / firmă / cont / an, cu perioada în nume", [dr.inDrive, urcari[0][1], urcari[1].slice(1, 4)], [true, ["Extrase bancă", "Eb Firma SRL", `BRD ${IBAN} RON`, "2031"], ["Extras BRD RON 2031-12-01 - 2031-12-15.pdf", "application/pdf", "dosar1"]]);
  egal("…și legătura rămâne pe rând, fără motivul vechi", q(`SELECT drive_link, drive_motiv FROM extrase_banca WHERE id = ${ist[0].id}`).map((e) => [e.drive_link, e.drive_motiv]), [["https://drive.test/fis1", null]]);
  egal("golurile: zilele dintre început și ieri care nu sunt în niciun extras", EI.goluri([{ de_la: "2026-12-01", pana_la: "2026-12-05" }, { de_la: "2026-12-04", pana_la: "2026-12-08" }, { de_la: "2026-12-11", pana_la: "2026-12-12" }], "2026-12-01", "2026-12-14"), [{ de_la: "2026-12-09", pana_la: "2026-12-10" }, { de_la: "2026-12-13", pana_la: "2026-12-14" }]);
  egal("un cont acoperit până ieri n-are nimic de urcat; unul fără extrase are toată perioada", [EI.goluri([{ de_la: "2026-11-20", pana_la: "2026-12-14" }], "2026-12-01", "2026-12-14"), EI.goluri([], "2026-12-01", "2026-12-03")], [[], [{ de_la: "2026-12-01", pana_la: "2026-12-03" }]]);
  egal("soldurile care nu se leagă între două extrase consecutive sunt semnalate", EI.rupturi([{ de_la: "2026-12-01", pana_la: "2026-12-05", sold_initial: 10, sold_final: 20 }, { de_la: "2026-12-06", pana_la: "2026-12-08", sold_initial: 20, sold_final: 5 }, { de_la: "2026-12-09", pana_la: "2026-12-10", sold_initial: 7, sold_final: 9 }]), [{ dupa: "2026-12-08", inainte: "2026-12-09", sold_final: 5, sold_initial: 7 }]);
  r = await cer("get", "/banca", FIN, { query: { importate: "4", propuse: "0", sarite: "0", drive: "1" } });
  const bucata = r.corp.slice(r.corp.indexOf("data-extrase-istoric"));
  bine("pagina arată istoricul pe conturi: perioada, legătura spre Drive și ce mai e de urcat", r.cod === 200 && bucata.includes("data-extrase-cont") && bucata.includes("01.12.2031 – 15.12.2031") && bucata.includes("https://drive.test/fis1") && bucata.includes("data-extrase-lipsa") && r.corp.includes("Fișierul e salvat în Drive"), r.cod);
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-extras.csv", data: Buffer.from("Data,Descriere,Suma\n2031-12-02,Eb proba unu,10.00\n2031-12-04,Eb proba doi,-3.50\n") }] } } });
  egal("și un extras CSV rămâne în istoric, cu zilele lui", [/importate=2/.test(unde(r)), q("SELECT de_la, pana_la, tranzactii, cont FROM extrase_banca WHERE fisier = 'eb-extras.csv'").map((e) => [e.de_la, e.pana_la, Number(e.tranzactii), e.cont])], [true, [["2031-12-02", "2031-12-04", 2, null]]]);
  q("DELETE FROM tranzactii_banca WHERE fisier = 'eb-extras.csv'");

  console.log("\n── Extrasul BCR, din CSV ───────────────────────────────────");
  const CAP = "Issuing date of the statement,Issuing time of the statement,Starting date,End date,Currency ,BNR exchange rate,Statement issued for account ,Product type,Account owner,First opening accounting balance,Transaction completion date,Transaction completion hour,Transaction's details,Operation's reference,Debit (amount),Credit (amount),Total debit (amount),Total credit (amount),Final accounting balance,Blocked amounts,Available balance,Credit lines available limit";
  const inc = (zi, desch, det, ref, d, c, fin) => `15.12.2031,06:56,01.12.2031,15.12.2031,RON,,${IBAN},Cont curent,EB FIRMA SRL,"${desch}",${zi},13:12,"${det}",${ref},"${d}","${c}",0.00,0.00,"${fin}",0.00,0.00,0.00`;
  const bcr = (final) => Buffer.from([CAP,
    inc("01.12.2031", "1,000.00", `Canal George Business Referinta 1, data valutei 01-12-2031, Plata Instant -Platitor: EB FIRMA SRL; ${IBAN}; CODFISC 98751; BCR-Beneficiar: Eb Furnizor Bcr srl; ${IBAN}-Detalii: Fact 77`, "20311201001 Ordin de plata", "1,200.50", "0.00", "0.00"),
    inc("01.12.2031", "0.00", "Comision Transfer credit interbancar instant pentru tranzactia cu voucherul 20311201001", "20311201001 Ordin de plata", "6.00", "0.00", "0.00"),
    inc("02.12.2031", "0.00", `Referinta 2, data valutei 02-12-2031, Plata Instant -Platitor: EB CLIENT BCR SA; ${IBAN}; CODFISC 363367-Beneficiar: EB FIRMA SRL; ${IBAN}-Detalii: FACT 12`, "20311202002 Ordin de plata", "0.00", "5,000.00", final),
    inc("02.12.2031", "0.00", "M4M, Tranzactie comerciant - Tranz: Nr card 1234XXXX, Ref 9, Suma platita 50 RON. Comision: 0 RON. Locatie: 064362ER RO Eb Magazin Bucuresti. Data_Ora: 02-12-2031 18:31:18", "20311202003 Nota contabila", "50.00", "0.00", "0.00"),
    inc("02.12.2031", "0.00", `Referinta 3 -Platitor: EB FIRMA SRL; ${IBAN}-Beneficiar: Eb Persoana; ${IBAN}; CODFISC 1850101123456-Detalii: Avans`, "20311202004 Ordin de plata", "10.00", "0.00", "0.00"),
    ",,,,,,,,,,15.12.2031,,,,,,,,,,4733.50,", ""].join("\n"));
  const xb = EBC.citeste(bcr("4,733.50"));
  egal("antetul BCR: titular, cont, valută, perioadă, solduri", [xb.banca, xb.titular, xb.cont, xb.valuta, xb.de, xb.la, xb.sold_initial, xb.sold_final], ["BCR", "EB FIRMA SRL", IBAN, "RON", "2031-12-01", "2031-12-15", 1000, 4733.5]);
  egal("fiecare mișcare are semnul, felul și partenerul ei: la plată beneficiarul, la încasare plătitorul, la card comerciantul", xb.tranzactii.map((t) => [t.data, t.suma, t.tip, t.partener, t.cui]), [["2031-12-01", -1200.5, "Plata", "Eb Furnizor Bcr srl", ""], ["2031-12-01", -6, "Comision", "", ""], ["2031-12-02", 5000, "Incasare", "EB CLIENT BCR SA", "363367"], ["2031-12-02", -50, "Card", "Eb Magazin Bucuresti", ""], ["2031-12-02", -10, "Plata", "Eb Persoana", ""]]);
  bine("codul fiscal de 13 cifre al unei persoane nu se păstrează", !JSON.stringify(xb).includes("1850101123456") && !JSON.stringify(EBC.caRanduri(xb)).includes("1850101123456") && !JSON.stringify(EBC.citeste(Buffer.from(bcr("4,733.50").toString().replace("-Detalii: Avans", "")))).includes("1850101123456"), "");
  err = "";
  try { EBC.citeste(bcr("4,733.51")); } catch (e) { err = e.message; }
  bine("un extras BCR care nu iese la sold nu se importă și spune socoteala", /nu se verifică la ban/.test(err) && /4733\.5\b/.test(err) && /4733\.51/.test(err), err);
  egal("un extras fără mișcări e recunoscut ca gol", EBC.citeste(Buffer.from(CAP + "\n,,,,,,,,,,15.12.2031,,,,,,,,,,9.46,\n")).gol, true);
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-bcr.csv", data: bcr("4,733.50") }] } } });
  bine("CSV-ul BCR urcat intră cu toate mișcările și e verificat", r.cod === 302 && /importate=5/.test(unde(r)) && /Extras BCR/.test(decodeURIComponent(unde(r))), r.cod + " " + unde(r).slice(0, 200));
  egal("tranzacțiile BCR își țin partenerul și codul fiscal, iar extrasul apare în istoric", [q("SELECT partener_nume, partener_cui, tip FROM tranzactii_banca WHERE fisier = 'eb-bcr.csv' AND suma = 5000").map((t) => [t.partener_nume, t.partener_cui, t.tip]), q("SELECT banca, de_la, pana_la, tranzactii FROM extrase_banca WHERE fisier = 'eb-bcr.csv'").map((e) => [e.banca, e.de_la, e.pana_la, Number(e.tranzactii)])], [[["EB CLIENT BCR SA", "363367", "Incasare"]], [["BCR", "2031-12-01", "2031-12-15", 5]]]);
  r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-bcr-gol.csv", data: Buffer.from(CAP + "\n,,,,,,,,,,15.12.2031,,,,,,,,,,9.46,\n") }] } } });
  bine("extrasul BCR fără mișcări spune că nu e nimic de importat", r.cod === 200 && r.corp.includes("data-extras-gol"), r.cod);
  q("DELETE FROM tranzactii_banca WHERE fisier = 'eb-bcr.csv'");

  console.log("\n── Extrasul BRD tipărit în engleză (Vali, 23.12.2026) ──────");
  {
    const EN = { "Extras de cont": "Statement", "De la data de": "Date from", "Pana la data de": "Date to", "Detinator cont": "Account Holder", "Numar cont": "Account Number", "Valuta": "Currency", "Sold initial": "Opening Balance", "Sold final": "Closing Balance", "Suma debite": "Total Debit", "Suma credite": "Total Credit", "Nr.": "No.", "Data inregistrarii": "Booking Date", "Data valutei": "Value Date", "Detalii": "Details", "Beneficiar / Platitor": "Beneficiary / Ordering Party", "Referinta client": "Customer Reference", "Referinta banca": "Bank Reference", "Suma": "Amount" };
    const enPag = extrasul().map((pag) => pag.map((b) => {
      if (b.s === "Valuta") return { x: 534, y: b.y, s: "Currency" }; // în engleză eticheta stă cu 15 puncte mai la stânga decât valoarea
      if (/^Acest extras/.test(b.s)) return Object.assign({}, b, { s: "This statement is valid without signature" });
      if (/^Tiparit in data/.test(b.s)) return Object.assign({}, b, { s: "Printed on 15.12.2031 at 06:25:03," });
      if (/^Pagina /.test(b.s)) return Object.assign({}, b, { s: b.s.replace("Pagina", "Page") });
      return EN[b.s] ? Object.assign({}, b, { s: EN[b.s] }) : b;
    }));
    const ro = EB.citeste(bun), en = EB.citeste(pdfDin(enPag));
    egal("extrasul în engleză se citește la fel ca cel în română", [en.limba, en.titular, en.valuta, en.cont, en.de, en.la, en.sold_initial, en.sold_final, en.debite, en.credite, JSON.stringify(en.tranzactii)], ["en", ro.titular, "RON", ro.cont, ro.de, ro.la, ro.sold_initial, ro.sold_final, ro.debite, ro.credite, JSON.stringify(ro.tranzactii)]);
    egal("cel în română rămâne recunoscut ca atare", ro.limba, "ro");
    let e2 = "";
    try { EB.citeste(pdfDin(enPag.map((pag) => pag.map((b) => (b.s === "1.139,82" ? Object.assign({}, b, { s: "1.139,81" }) : b))))); } catch (e) { e2 = e.message; }
    bine("și în engleză, un extras care nu iese la ban nu se importă", /nu se verifică la ban/.test(e2), e2);
  }

  console.log("\n── Antetul repetat pe pagini și dublurile (23.12.2026) ─────");
  {
    // Pagina a doua își repetă antetul, ca în extrasul adevărat: perioada și contul nu au ce căuta în tranzacția 3.
    const pag = extrasul();
    const antet2 = [{ x: 59, y: 740, s: "Extras de cont" }, { x: 61, y: 730, s: "De la data de" }, { x: 234, y: 730, s: "01.12.2031" }, { x: 61, y: 722, s: "Pana la data de" }, { x: 234, y: 722, s: "15.12.2031" }, { x: 59, y: 714, s: "Detinator cont" }, { x: 356, y: 714, s: "Numar cont" }, { x: 544, y: 714, s: "Valuta" }, { x: 59, y: 707, s: "EB FIRMA SRL" }, { x: 356, y: 707, s: IBAN }, { x: 549, y: 707, s: "RON" }];
    const cuAntet = EB.citeste(pdfDin([pag[0], pag[1].concat(antet2)]));
    const t3 = cuAntet.tranzactii.find((x) => x.nr === 3);
    egal("antetul paginii următoare nu intră în ultima tranzacție a paginii", [t3.detalii, t3.partener, t3.iban], ["2I-Comision Tx.Instant BRD Office", "", ""]);

    // O tranzacție urcată mai demult cu descrierea stricată și dublura ei curată: după o nouă urcare rămâne una singură, cu textul bun.
    q("DELETE FROM tranzactii_banca WHERE cont = '" + IBAN + "'");
    r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-dub.pdf", data: bun }] } } });
    const inainte = q("SELECT id, descriere, amprenta FROM tranzactii_banca WHERE cont = '" + IBAN + "' ORDER BY id");
    const com = inainte.find((x) => /Comision/.test(x.descriere));
    q("UPDATE tranzactii_banca SET descriere = descriere || ' 01.12.2031 15.12.2031 — Numar cont', amprenta = 'stricata' WHERE id = " + com.id);
    q("INSERT INTO tranzactii_banca (data, suma, descriere, referinta, status, fisier, amprenta, cont) SELECT data, suma, '" + com.descriere.replace(/'/g, "''") + "', referinta, 'nepotrivita', 'eb-dub2.pdf', '" + com.amprenta + "', cont FROM tranzactii_banca WHERE id = " + com.id);
    egal("înainte: tranzacția e de două ori", inainte.length + 1, q("SELECT id FROM tranzactii_banca WHERE cont = '" + IBAN + "'").length);
    r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-dub3.pdf", data: bun }] } } });
    const dupa = q("SELECT id, descriere FROM tranzactii_banca WHERE cont = '" + IBAN + "' ORDER BY id");
    bine("după o nouă urcare: nimic nou, dublura scoasă, descrierea îndreptată pe rândul vechi", /importate=0/.test(unde(r)) && dupa.length === inainte.length && dupa.some((x) => x.id === com.id && x.descriere === com.descriere) && /dubluri scoase/.test(decodeURIComponent(unde(r))) && /îndreptate/.test(decodeURIComponent(unde(r))), unde(r).slice(0, 300) + " " + dupa.length);
    // Rândul pe care a lucrat cineva rămâne, oricare ar fi mai vechi.
    q("INSERT INTO tranzactii_banca (data, suma, descriere, referinta, status, fisier, amprenta, cont) SELECT data, suma, descriere || ' x', referinta, 'ignorata', 'eb-dub4.pdf', 'alta', cont FROM tranzactii_banca WHERE id = " + com.id);
    r = await cer("post", "/banca/import", FIN, { body: { __files: { fisier: [{ filename: "eb-dub5.pdf", data: bun }] } } });
    const ram = q("SELECT id, status, descriere FROM tranzactii_banca WHERE cont = '" + IBAN + "' AND descriere LIKE '%Comision%'");
    egal("din două rânduri la fel rămâne cel lucrat de om, cu textul bun", ram.map((x) => [x.status, x.descriere === com.descriere, x.id !== com.id]), [["ignorata", true, true]]);
    q("DELETE FROM tranzactii_banca WHERE cont = '" + IBAN + "'");
  }

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
