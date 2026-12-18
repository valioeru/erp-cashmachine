"use strict";
// Comanda Sameday trimisă „spre fulfilment”: cererea către depozit, livrarea din stocul de fulfilment cu aviz,
// și marfa livrată așa socotită ieșită pe comandă, deci facturabilă (Vali, 18.12.2026; lib/ff-comenzi.js).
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
for (const m of ["depozit-livrari", "ct-park", "fulfillment"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const FC = require(path.join(RAD, "lib", "ff-comenzi.js"));
const IN = require(path.join(RAD, "lib", "indrumare-comanda.js"));
const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const ADMIN = { id: 99701, nume: "Ffc Admin", rol: "admin" };
const DEP = { id: 99702, nume: "Ffc Depozit", rol: "depozit" };
const OM = { id: 99703, nume: "Ffc Fulfilment", rol: "vanzari" };
const PCL = 99711, PA = 99721, PB = 99722, K = 99731, K2 = 99732, LA = 99741, LB = 99742, LC = 99743;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'FFC-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM ct_locuri WHERE rand_id IN (SELECT id FROM ct_randuri WHERE numar = 9971)`);
  q(`DELETE FROM ct_randuri WHERE numar = 9971`);
  q(`DELETE FROM ff_cereri_depozit WHERE produs_id IN (${PA}, ${PB})`);
  q(`DELETE FROM ff_miscari WHERE produs_id IN (${PA}, ${PB})`);
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id IN (${K}, ${K2}))`);
  q(`DELETE FROM avize WHERE comanda_id IN (${K}, ${K2})`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K}, ${K2})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${PCL}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K}, ${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K}, ${K2})`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${DEP.id},${OM.id})`);
  q(`DELETE FROM produse WHERE id IN (${PA}, ${PB})`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${DEP.id},${OM.id})`);
}
const stocFf = (p) => Number(unul(`SELECT COALESCE(SUM(cantitate), 0) FROM ff_miscari WHERE produs_id = ${p}`));

(async () => {
  curata();
  for (const u of [ADMIN, DEP, OM]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'ffc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Ffc Delivery SA', 'client', 'RO99711')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PA}, 'FFC-A', 'Ffc pungă A4', 'buc'), (${PB}, 'FFC-B', 'Ffc bandă', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, sursa, data) VALUES (${K}, 'Sameday FFC', ${PCL}, 'noua', 'sameday', '2026-12-17'), (${K2}, 'FFC normală', ${PCL}, 'noua', NULL, '2026-12-17')`);
  q(`INSERT INTO comenzi_linii (id, comanda_id, produs_id, cantitate, pret_unitar, um) VALUES (${LA}, ${K}, ${PA}, 1000, 0.2, 'buc'), (${LB}, ${K}, ${PB}, 36, 4.14, 'buc'), (${LC}, ${K2}, ${PA}, 10, 0.2, 'buc')`);
  q(`INSERT INTO ff_miscari (produs_id, cantitate, fel, data) VALUES (${PA}, 600, 'stoc_initial', '2026-12-01'), (${PB}, 100, 'stoc_initial', '2026-12-01')`);
  let r;

  console.log("\n── Socoteala, pe hârtie ────────────────────────────────────");
  egal("ce pleacă, ce lipsește și ce mai e de cerut", FC.socoteste([{ id: 1, produs_id: 5, cantitate: 100 }, { id: 2, produs_id: 6, cantitate: 10 }], { livrat: new Map([[5, 20]]), stoc: new Map([[5, 50], [6, 30]]), cerut: new Map([[1, 10]]) }).map((l) => [l.livrat, l.deLivrat, l.pleaca, l.lipsa, l.cerut, l.deCerut]), [[20, 80, 50, 30, 10, 20], [0, 10, 10, 0, 0, 0]]);
  egal("două linii cu același produs își împart stocul, în ordine", FC.socoteste([{ id: 1, produs_id: 5, cantitate: 40 }, { id: 2, produs_id: 5, cantitate: 40 }], { stoc: new Map([[5, 50]]) }).map((l) => [l.pleaca, l.lipsa]), [[40, 0], [10, 30]]);

  console.log("\n── Trimiterea spre fulfilment ──────────────────────────────");
  const cSameday = q(`SELECT * FROM comenzi WHERE id = ${K}`)[0], cNormala = q(`SELECT * FROM comenzi WHERE id = ${K2}`)[0];
  bine("butonul „spre fulfilment” e doar pe comanda Sameday", IN.formular(cSameday, ADMIN, "").includes('data-indrumeaza="fulfillment"') && !IN.formular(cNormala, ADMIN, "").includes('data-indrumeaza="fulfillment"'));
  r = await IN.seteaza(K2, "fulfillment", ADMIN, {});
  bine("comanda obișnuită nu se trimite spre fulfilment", r.ok === false && /Sameday/.test(r.eroare), JSON.stringify(r));
  r = await IN.seteaza(K, "fulfillment", OM, {});
  bine("doar administratorul hotărăște", r.ok === false);
  r = await cer("post", `/comenzi/${K}/indrumare`, ADMIN, { body: { indrumare: "fulfillment" } });
  egal("administratorul o trimite: scrisă pe comandă, fără cereri către producție, statusul neatins", [q(`SELECT indrumare, status FROM comenzi WHERE id = ${K}`).map((x) => [x.indrumare, x.status])[0], Number(unul(`SELECT COUNT(*) FROM aprovizionari WHERE comanda_id = ${K}`)), /spre%20fulfilment/.test(unde(r))], [["fulfillment", "noua"], 0, true]);
  bine("eticheta de pe comandă", IN.eticheta({ indrumare: "fulfillment" }).includes("spre fulfilment"));
  bine("comanda nu apare în lista depozitului „De livrat”", !(await IN.deLivrat()).some((x) => Number(x.comanda.id) === K));

  console.log("\n── Pagina din fulfilment și cererea către depozit ──────────");
  r = await cer("get", "/fulfillment/comenzi", OM, { query: {} });
  bine("comanda e pe pagină, cu ce lipsește și cantitatea propusă (400)", r.cod === 200 && r.corp.includes(`data-ff-comanda="${K}"`) && r.corp.includes("data-ff-lipsa") && /value="400"/.test(r.corp) && r.corp.includes(`data-ff-cere="${LA}"`) && !r.corp.includes(`data-ff-cere="${LB}"`), r.cod);
  bine("…și cu „Livrează ce e pe stoc”, fiindcă nu e tot", r.corp.includes("Livrează ce e pe stoc și fă avizul"));
  r = await cer("post", `/fulfillment/comenzi/${K}/cere`, OM, { body: { linie_id: String(LA), cantitate: "0" } });
  bine("cerere fără cantitate: refuz", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ff_cereri_depozit WHERE comanda_id = ${K}`)) === 0);
  r = await cer("post", `/fulfillment/comenzi/${K}/cere`, OM, { body: { linie_id: String(LC), cantitate: "5" } });
  bine("linia altei comenzi: refuz", /eroare=/.test(unde(r)));
  r = await cer("post", `/fulfillment/comenzi/${K}/cere`, OM, { body: { linie_id: String(LA), cantitate: "450" } });
  egal("omul scrie cât cere (450, nu cât propune ERP-ul)", q(`SELECT cantitate, status, cerut_de, produs_id FROM ff_cereri_depozit WHERE comanda_id = ${K}`).map((x) => [Number(x.cantitate), x.status, x.cerut_de, Number(x.produs_id)]), [[450, "ceruta", "Ffc Fulfilment", PA]]);
  bine("depozitul e anunțat", Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${DEP.id}`)) >= 1);
  r = await cer("get", "/fulfillment/comenzi", OM, { query: {} });
  bine("pagina arată ce e cerut și nu mai propune nimic de cerut", r.corp.includes("data-ff-cerut") && r.corp.includes("450 cerute") && !/value="400"/.test(r.corp));

  console.log("\n── Depozitul vede cererea și dă marfa ──────────────────────");
  q(`INSERT INTO ct_randuri (numar, eticheta, campuri, niveluri, locuri_pe_camp, latime_loc, adancime_loc, activ) VALUES (9971, 'FFC', 1, 1, 2, 80, 120, 1)`);
  const loc = Number(unul(`INSERT INTO ct_locuri (rand_id, nivel, camp, pozitie, adresa, blocat) VALUES ((SELECT id FROM ct_randuri WHERE numar = 9971), 1, 1, 1, 'FFC-01-1-1', 0) RETURNING id`));
  const pal = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('FFC-P1', ${PA}, 'Ffc pungă A4', 2000, 2000, 'buc', '2026-11-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um) VALUES (${pal}, ${PA}, 'Ffc pungă A4', 2000, 'buc')`);
  q(`INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (${pal}, ${loc})`);
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("„Cerut de fulfilment”: produsul, cantitatea, comanda și paletul de pe care se ia", r.cod === 200 && r.corp.includes("data-cereri-fulfilment") && r.corp.includes("Ffc pungă A4") && r.corp.includes(`/comenzi/${K}`) && r.corp.includes(`/fulfillment/intrare?palet=${pal}&cantitate=450`), r.cod);
  r = await cer("get", "/fulfillment/intrare", DEP, { query: { palet: String(pal), cantitate: "450" } });
  bine("intrarea vine cu paletul și cantitatea alese", new RegExp(`<option value="${pal}" selected>`).test(r.corp) && /name="cantitate"[^>]*value="450"/.test(r.corp), r.cod);
  r = await cer("post", "/fulfillment/intrare", DEP, { body: { palet_id: String(pal), cantitate: "200" } });
  egal("vin 200 din 450: cererea rămâne deschisă, cu 200 venite; stocul de fulfilment urcă", [q(`SELECT status, adus FROM ff_cereri_depozit WHERE comanda_id = ${K}`).map((x) => [x.status, Number(x.adus)])[0], stocFf(PA), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE palet_id = ${pal}`))], [["ceruta", 200], 800, 1800]);
  r = await cer("post", "/fulfillment/intrare", DEP, { body: { palet_id: String(pal), cantitate: "250" } });
  egal("vin și restul de 250: cererea se închide singură", [q(`SELECT status, adus, inchisa_de FROM ff_cereri_depozit WHERE comanda_id = ${K}`).map((x) => [x.status, Number(x.adus), x.inchisa_de])[0], stocFf(PA)], [["adusa", 450, "Ffc Depozit"], 1050]);
  bine("…și iese din lista depozitului", !(await FC.cereriDeschise()).some((x) => Number(x.comanda_id) === K));

  console.log("\n── Livrarea din fulfilment ─────────────────────────────────");
  let st = await IC.stare(K);
  egal("înainte de livrare nimic nu e ieșit pe comandă", st.linii.map((l) => l.iesit), [0, 0]);
  q(`UPDATE ff_miscari SET cantitate = 20 WHERE produs_id = ${PB} AND fel = 'stoc_initial'`);
  r = await cer("post", `/fulfillment/comenzi/${K}/livreaza`, OM, { body: { firma: "cm" } });
  const avz = q(`SELECT a.id, a.serie, a.firma, a.sursa, a.observatii FROM avize a WHERE a.comanda_id = ${K}`);
  bine("pleacă ce e pe stoc: 1000 pungi și doar 20 din 36 de benzi, cu un aviz", /ok=/.test(unde(r)) && avz.length === 1 && avz[0].firma === "cm" && /Restul/.test(decodeURIComponent(unde(r))), unde(r));
  egal("avizul are exact ce a plecat", q(`SELECT produs_id, cantitate FROM avize_linii WHERE aviz_id = ${avz[0].id} ORDER BY produs_id`).map((x) => [Number(x.produs_id), Number(x.cantitate)]), [[PA, 1000], [PB, 20]]);
  egal("stocul de fulfilment a scăzut", [stocFf(PA), stocFf(PB)], [50, 0]);
  egal("mișcările poartă comanda și avizul", q(`SELECT fel, comanda_id, aviz_id IS NOT NULL AS av FROM ff_miscari WHERE comanda_id = ${K} ORDER BY produs_id`).map((x) => [x.fel, Number(x.comanda_id), x.av]), [["consum_comanda", K, "t"], ["consum_comanda", K, "t"]]);
  st = await IC.stare(K);
  egal("ce a plecat e ieșit pe comandă și facturabil, nici mai mult, nici de două ori", st.linii.map((l) => [l.iesit, l.facturabil, l.deScos]), [[1000, 1000, 0], [20, 20, 16]]);
  egal("comanda rămâne deschisă cât mai are de livrat", unul(`SELECT status FROM comenzi WHERE id = ${K}`), "noua");
  r = await cer("post", `/fulfillment/comenzi/${K}/livreaza`, OM, { body: {} });
  bine("fără stoc pentru rest: refuz, nimic scris", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ff_miscari WHERE comanda_id = ${K}`)) === 2 && Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K}`)) === 1, unde(r));
  q(`INSERT INTO ff_miscari (produs_id, cantitate, fel, data) VALUES (${PB}, 30, 'corectie', '2026-12-18')`);
  r = await cer("post", `/fulfillment/comenzi/${K}/livreaza`, OM, { body: { firma: "wa" } });
  egal("vine marfa, pleacă restul de 16: al doilea aviz, pe firma aleasă, și comanda e gata de livrare", [Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K}`)), unul(`SELECT firma FROM avize WHERE comanda_id = ${K} ORDER BY id DESC LIMIT 1`), stocFf(PB), unul(`SELECT status FROM comenzi WHERE id = ${K}`)], [2, "wa", 14, "gata_livrare"]);
  st = await IC.stare(K);
  egal("toată comanda e facturabilă", [st.totScos, st.totFacturabil, st.linii.map((l) => l.facturabil)], [true, true, [1000, 36]]);
  r = await cer("post", `/fulfillment/comenzi/${K}/livreaza`, OM, { body: {} });
  bine("a treia oară nu mai pleacă nimic", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K}`)) === 2);
  r = await cer("get", "/fulfillment/comenzi", OM, { query: {} });
  bine("comanda livrată toată iese de pe pagină", !r.corp.includes(`data-ff-comanda="${K}"`) && r.corp.includes("data-ff-nimic"));

  console.log("\n── Cererea închisă de mână ─────────────────────────────────");
  q(`UPDATE comenzi SET indrumare = 'fulfillment', sursa = 'sameday' WHERE id = ${K2}`);
  r = await cer("post", `/fulfillment/comenzi/${K2}/cere`, OM, { body: { linie_id: String(LC), cantitate: "3,5" } });
  const cid = Number(unul(`SELECT id FROM ff_cereri_depozit WHERE comanda_id = ${K2}`));
  bine("cererea cu virgulă: 3,5", /ok=/.test(unde(r)) && Number(unul(`SELECT cantitate FROM ff_cereri_depozit WHERE id = ${cid}`)) === 3.5);
  r = await cer("post", `/fulfillment/cereri/${cid}/inchide`, DEP, { body: { inapoi: "depozit" } });
  bine("depozitul o închide și rămâne în lista lui", /^\/depozit\/de-livrat\?ok=/.test(unde(r)) && unul(`SELECT status FROM ff_cereri_depozit WHERE id = ${cid}`) === "anulata", unde(r));
  r = await cer("post", `/fulfillment/cereri/${cid}/inchide`, DEP, { body: {} });
  bine("a doua oară: nu mai e deschisă", /eroare=/.test(unde(r)));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
