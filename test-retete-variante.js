"use strict";
// Variante de materie primă pe rândurile rețetei. PostgreSQL real (port 5433) + Chromium.
//
// CEREREA LUI VALI, 16.12.2026: „Să ai mai multe variante de materii prime pentru
// același produs și să le alegi efectiv pe una sau alta când acesta intră în
// producție."
//
// CE APĂRĂ:
//   • VALIDAREA: varianta nu poate fi componenta de bază, produsul însuși sau
//     trecută de două ori; componenta trebuie să fie în rețetă; cantitatea, dacă
//     e scrisă, e un număr pozitiv (gol = a componentei de bază).
//   • REȚETA: variantele apar sub componentă, se adaugă și se scot din pagină,
//     lasă urmă în istoric și pleacă odată cu componenta scoasă.
//   • COMANDA DE PRODUCȚIE: rândul cu variante e o listă din care se alege, cu
//     cantitatea fiecăreia; implicit e cea folosită ultima dată, altfel cea de
//     bază; aleasă alta, se cere ea; odată cerută una din grup, grupul nu mai e
//     propus și nici „Cere tot" nu mai cere din el.
//   • LISTA DIN REȚETĂ se filtrează pe măsură ce scrii.
const path = require("path");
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
  try { out = execFileSync("psql", ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-f", "-"], { env: ENV, encoding: "utf8", input: s, maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] }); }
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
const num = (v) => (v != null && v !== "" && /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v);
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p).map((r) => { for (const k of Object.keys(r)) r[k] = num(r[k]); return r; }),
  get: async (...p) => { const r = q(sql, p)[0]; if (!r) return null; for (const k of Object.keys(r)) r[k] = num(r[k]); return r; },
  run: async (...p) => { const r = q(sql, p); return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined, changes: r.length }; },
});

const RV = require(path.join(RAD, "lib", "retete-variante.js"));
const RT = require(path.join(RAD, "lib", "retete.js"));
const NS = require(path.join(RAD, "lib", "necesar-sugerat.js"));
const FC = require(path.join(RAD, "lib", "furnizor-comanda.js"));
const SC = require(path.join(RAD, "lib", "select-cautare.js"));
const rute = { get: {}, post: {} };
const router = { get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; }, post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; }, put: () => {}, delete: () => {} };
require(path.join(RAD, "modules", "retete.js")).register(router);

function res() {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = (k, v) => { o.antet[k] = v; };
  o.end = (b) => { o.corp = b || ""; };
  return o;
}
async function cer(metoda, cale, user, params, body) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("nicio rută pentru " + metoda + " " + cale);
  const r = res();
  await h({ user, params: params || {}, query: {}, body: body || {}, res: r, req: { url: cale, method: metoda.toUpperCase(), headers: {} } });
  return r;
}

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
function contine(d, corp, bucati, interzise) {
  const lipsa = (bucati || []).filter((b) => !String(corp).includes(b));
  const gasite = (interzise || []).filter((b) => String(corp).includes(b));
  bine(d, !lipsa.length && !gasite.length, (lipsa.length ? "lipsește: " + lipsa.join(" | ") : "") + (gasite.length ? " n-ar trebui: " + gasite.join(" | ") : ""));
}

const [FINIT, BAZA, V1, V2, ALTA] = [9720001, 9720002, 9720003, 9720004, 9720005];
const PRODUSE = [FINIT, BAZA, V1, V2, ALTA];
const CP = 9720101;
const ADMIN = { id: 1, nume: "TRV Admin", rol: "admin", sectiuni: "" };
function curata() {
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
  q(`DELETE FROM retete_variante WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM produse WHERE id IN (${PRODUSE.join(",")})`);
}

(async () => {
  console.log("1. Validarea, fără bază");
  const ver = (o) => RV.verifica(Object.assign({ produsId: 1, componentaId: 2, variantaId: 3, cantitate: "", reteta: [2], existente: [] }, o));
  egal("o variantă bună trece; cantitatea goală = a bazei", [ver({}).ok, ver({ cantitate: "0,9" }).ok], [true, true]);
  bine("varianta nu poate fi componenta de bază", /chiar componenta de bază/.test(ver({ variantaId: 2 }).eroare));
  bine("…nici produsul însuși", /propria rețetă/.test(ver({ variantaId: 1 }).eroare));
  bine("…nici trecută de două ori la aceeași componentă", /deja trecută/.test(ver({ existente: [{ componenta_id: 2, varianta_id: 3 }] }).eroare));
  bine("componenta trebuie să fie în rețetă", /nu mai e în rețetă/.test(ver({ reteta: [7] }).eroare));
  bine("cantitatea scrisă trebuie să fie pozitivă", /mai mare ca zero/.test(ver({ cantitate: "abc" }).eroare) && /mai mare ca zero/.test(ver({ cantitate: "0" }).eroare));

  console.log("\n2. Rețeta, pe bază");
  curata();
  const ins = (id, den, um, cod) => q(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${id}, ${lit(cod)}, ${lit(den)}, ${lit(um)}, 1)`);
  ins(FINIT, "TRV Punga curier 300x400", "buc", "TRV-P");
  ins(BAZA, "TRV Folie virgina LDPE", "kg", "TRV-FV");
  ins(V1, "TRV Folie reciclata CM", "kg", "TRV-FR");
  ins(V2, "TRV Folie virgina alt furnizor QX9", "kg", "TRV-FA");
  ins(ALTA, "TRV Adeziv", "kg", "TRV-AD");
  await RT.pune({ produsId: FINIT, componentaId: BAZA, cantitate: 0.02, sursa: "om", user: ADMIN });
  await RT.pune({ produsId: FINIT, componentaId: ALTA, cantitate: 0.001, sursa: "om", user: ADMIN });
  let r = await cer("post", "/productie/retete/:id/varianta", ADMIN, { id: String(FINIT) }, { componenta_id: String(BAZA), varianta_id: String(V1), cantitate: "0,022" });
  bine("se adaugă din pagină o variantă cu cantitatea ei", /ok=/.test(r.antet.Location || "") && /variant/.test(decodeURIComponent(r.antet.Location || "")), r.antet.Location);
  r = await cer("post", "/productie/retete/:id/varianta", ADMIN, { id: String(FINIT) }, { componenta_id: String(BAZA), varianta_id: String(V2), cantitate: "" });
  bine("…și una fără cantitate (ia cantitatea bazei)", /ok=/.test(r.antet.Location || ""), r.antet.Location);
  r = await cer("post", "/productie/retete/:id/varianta", ADMIN, { id: String(FINIT) }, { componenta_id: String(BAZA), varianta_id: String(V1), cantitate: "" });
  bine("a doua oară aceeași variantă e refuzată, cu mesaj", /eroare=/.test(r.antet.Location || "") && /deja trecută/.test(decodeURIComponent(r.antet.Location || "")), r.antet.Location);
  const v = await RV.aleProdusului(FINIT);
  egal("variantele stau pe componenta lor, cu cantitatea (null = a bazei)", (v.get(BAZA) || []).map((x) => [x.produs_id, x.cantitate]), [[V1, 0.022], [V2, null]]);
  egal("…istoricul le are pe amândouă", Number(unul(`SELECT COUNT(*) FROM retete_istoric WHERE produs_id = ${FINIT} AND fel = 'varianta_adaugata'`)), 2);

  const pg = await cer("get", "/productie/retete/:id", ADMIN, { id: String(FINIT) });
  contine("pagina rețetei arată variantele sub componentă și formularul de adăugat", pg.corp, ["sau <a href=\"/produse/" + V1 + "\">TRV Folie reciclata CM</a>", "aceeași cantitate", 'action="/productie/retete/' + FINIT + '/varianta"', "Adaugă o variantă de materie primă", 'name="varianta_id" required data-cautabil', "adăugată ca variantă"]);
  contine("…și lista de componente e cu căutare (codul în față)", pg.corp, ['name="componenta_id" required data-cautabil', "TRV-FR - TRV Folie reciclata CM", "select-cauta"]);

  console.log("\n3. Comanda de producție: alegerea variantei");
  q(`INSERT INTO comenzi_productie (id, numar, produs_id, cantitate, status) VALUES (${CP}, 'TRV-CP1', ${FINIT}, '10.000 buc', 'noua')`);
  const cp = q(`SELECT * FROM comenzi_productie WHERE id = ${CP}`)[0];
  let p = await NS.pentru(cp);
  const grup = p.find((x) => x.grup);
  egal("rândul folie are trei variante: baza și cele două, fiecare cu cantitatea ei (+10%)", grup && grup.variante.map((x) => [x.produs_id, x.cantitate, x.de_baza]), [[BAZA, "220 kg", true], [V1, "242 kg", false], [V2, "220 kg", false]]);
  egal("…implicit e cea de bază (fără istoric)", grup && grup.produs_id, BAZA);
  egal("adezivul n-are variante: rând simplu", p.filter((x) => !x.grup).map((x) => x.produs_id), [ALTA]);
  let caseta = await FC.casetaProductie(cp, { poateScrie: true, inapoi: `/productie/${CP}` });
  contine("pe comandă: lista de variante, cu cea de bază aleasă și cantitatea ei", caseta, ["Variante pentru <strong>TRV Folie virgina LDPE</strong>", `<option value="${BAZA}" data-cantitate="220 kg"`, `" selected>TRV Folie virgina LDPE · TRV-FV (de bază)`, `<option value="${V1}" data-cantitate="242 kg"`, "TRV Folie reciclata CM · TRV-FR"]);
  bine("…„Cere tot” spune ce face cu variantele", /„Cere tot” ia varianta folosită ultima dată/.test(caseta));

  // Se alege varianta reciclată și se cere de pe rând.
  await FC.adaugaMaterie(CP, { produs_id: V1, nume: "TRV Folie reciclata CM", text: "" }, ADMIN, "242 kg");
  const cp2 = q(`SELECT * FROM comenzi_productie WHERE id = ${CP}`)[0];
  caseta = await FC.casetaProductie(cp2, { poateScrie: true, inapoi: `/productie/${CP}` });
  bine("cerută varianta reciclată, grupul nu mai e propus", !caseta.includes("Variante pentru") && caseta.includes("TRV Folie reciclata CM"), caseta.slice(0, 300));
  const t = await NS.cereTot(CP, ADMIN);
  egal("…iar „Cere tot” cere doar adezivul, nu și folia de bază", [t.adaugate, (await FC.materiileComenzii(cp2)).map((m) => Number(m.produs_id)).sort()], [1, [V1, ALTA].sort()]);

  console.log("\n4. Scoaterea");
  const id2 = (await RV.aleProdusului(FINIT)).get(BAZA).find((x) => x.produs_id === V2).id;
  r = await cer("post", "/productie/retete/:id/varianta/:vid/scoate", ADMIN, { id: String(FINIT), vid: String(id2) });
  egal("varianta se scoate din pagină", (await RV.aleProdusului(FINIT)).get(BAZA).map((x) => x.produs_id), [V1]);
  await RT.scoate({ produsId: FINIT, componentaId: BAZA, sursa: "om", user: ADMIN });
  egal("scoasă componenta, variantele ei pleacă odată cu ea", Number(unul(`SELECT COUNT(*) FROM retete_variante WHERE produs_id = ${FINIT}`)), 0);

  console.log("\n5. În browser: lista în care se scrie");
  const { chromium } = require("playwright");
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
  const pag = await b.newPage();
  const erori = [];
  pag.on("pageerror", (e) => erori.push(e.message));
  const opt = ["TRV-FV - TRV Folie virgina LDPE", "TRV-FR - TRV Folie reciclata CM", "CB_004 - Cutie carton Americană 390 mm 590 mm QE1FBN A3", "Cutie QE1FBN A3"];
  await pag.setContent(`<form onsubmit="window.trimis=new FormData(this).get('c');return false"><select name="c" required data-cautabil>${opt.map((x, i) => `<option value="${i + 1}">${x}</option>`).join("")}</select><button>ok</button></form>${SC.script()}`);
  const vazute = () => pag.$$eval("select option", (o) => o.filter((x) => !x.hidden).map((x) => x.value));
  await pag.fill(".select-cauta", "qe1fbn");
  egal("scrii o bucată din mijlocul denumirii: rămân doar cele potrivite, prima aleasă", [await vazute(), await pag.$eval("select", (s) => s.value)], [["3", "4"], "3"]);
  await pag.fill(".select-cauta", "americana a3");
  egal("…toate cuvintele, fără diacritice", await vazute(), ["3"]);
  await pag.fill(".select-cauta", "folie");
  await pag.keyboard.press("ArrowDown");
  await pag.keyboard.press("Enter");
  egal("săgeată + Enter alege, lista se strânge la loc", [await pag.$eval("select", (s) => s.value), await pag.inputValue(".select-cauta"), (await vazute()).length], ["2", "TRV-FR - TRV Folie reciclata CM", 4]);
  await pag.click("button");
  egal("formularul trimite ce s-a ales", await pag.evaluate(() => window.trimis), "2");
  egal("nicio eroare de JavaScript", erori, []);
  await b.close();

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri` : "\nToate verificările trec.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
