"use strict";
// Loturi și cost pe loturi, FIFO (Vali, 10.12.2026; lib/loturi.js, lib/cost-loturi.js).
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
for (const m of ["ct-park", "comenzi", "productie"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const LOT = require(path.join(RAD, "lib", "loturi.js"));
const CL = require(path.join(RAD, "lib", "cost-loturi.js"));
const ADMIN = { id: 99601, nume: "Cl Admin", rol: "admin" };
const PROD = { id: 99602, nume: "Cl Productie", rol: "productie" };
const PCL = 99611, MP = 99621, PF = 99622, K1 = 99631, CP1 = 99641, REC = 99651;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'CLT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id = ${K1})`);
  q(`DELETE FROM avize WHERE comanda_id = ${K1}`);
  q(`DELETE FROM receptii_linii WHERE receptie_id = ${REC}`);
  q(`DELETE FROM receptii WHERE id = ${REC}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP1}`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${PCL}`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${PROD.id})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K1}`);
  q(`DELETE FROM comenzi WHERE id = ${K1}`);
  q(`DELETE FROM produse WHERE id IN (${MP},${PF})`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${PROD.id})`);
}
const pal = (cod, pr, c, pret, lot, zi, extra) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar${extra ? ", receptie_id" : ""}) VALUES ('${cod}', ${pr}, 'x', ${c}, ${c}, 'kg', '${zi}', ${lot ? "'" + lot + "'" : "NULL"}, ${pret === null ? "NULL" : pret}${extra ? ", " + extra : ""}) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${pr}, 'x', ${c}, 'kg', ${lot ? "'" + lot + "'" : "NULL"}, ${pret === null ? "NULL" : pret})`);
  return id;
};

(async () => {
  curata();
  for (const u of [ADMIN, PROD]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'cl${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Cl Client SRL', 'client', 'RO99611')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${MP}, 'CL-MP', 'Cl granulă', 'kg'), (${PF}, 'CL-PF', 'Cl pungă', 'kg')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status) VALUES (${K1}, ${PCL}, 'CL-K1', 'in_stoc_depozit')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${PF}, 100, 10)`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, comanda_id, status, produs_id) VALUES (${CP1}, 'CL-CP1', 'Cl pungă', '500', 'kg', ${PCL}, ${K1}, 'in_productie', ${PF})`);
  const A = pal("CLT-A", MP, 300, 4, "FURN-77", "2026-10-01");
  const B = pal("CLT-B", MP, 400, 5, null, "2026-11-01");
  let r;

  console.log("\n── Lot pe fiecare intrare ──────────────────────────────────");
  const lotB = await LOT.asigura(B);
  egal("paletul fără lot primește unul, din data intrării și id; liniile îl iau și ele", [lotB, unul(`SELECT lot FROM ct_palet_linii WHERE palet_id = ${B}`)], [`L261101-${B}`, `L261101-${B}`]);
  egal("lotul scris de om rămâne", await LOT.asigura(A), "FURN-77");
  const C = pal("CLT-C", MP, 10, 1, null, "2026-12-01");
  await LOT.asiguraToate();
  bine("la pornire primesc lot toți cei rămași fără", /^L261201-/.test(unul(`SELECT lot FROM ct_paleti WHERE id = ${C}`)));

  console.log("\n── Ieșirea spre producție ține comanda de producție ────────");
  r = await cer("post", "/stocuri/ct-park/iesire", ADMIN, { body: { paleti: [String(A)], destinatie: "productie", comanda_productie_id: String(CP1) } });
  egal("paletul A, întreg, legat de comanda de producție", Number(unul(`SELECT comanda_productie_id FROM ct_iesiri WHERE palet_id = ${A}`)), CP1);
  const linB = Number(unul(`SELECT id FROM ct_palet_linii WHERE palet_id = ${B}`));
  r = await cer("post", `/stocuri/ct-park/palet/${B}/scoate-partial`, ADMIN, { body: { destinatie: "productie", comanda_productie_id: String(CP1), ["pleaca_" + linB]: "100", ["ramane_" + linB]: "300" } });
  egal("100 kg din paletul B, parțial, legate și ele", [Number(unul(`SELECT comanda_productie_id FROM ct_iesiri WHERE palet_id = ${B}`)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE id = ${linB}`))], [CP1, 300]);

  console.log("\n── Costul lotului rezultat ─────────────────────────────────");
  let p = await CL.productie(CP1);
  egal("materia: 300 kg × 4 + 100 kg × 5 = 1.700 lei, din două loturi", [p.cost, p.loturi.map((l) => [l.lot, l.cantitate, l.pret, l.cost])], [1700, [["FURN-77", 300, 4, 1200], [lotB, 100, 5, 500]]]);
  egal("fără marfă intrată încă în depozit: cantitatea comenzii, 3,4 lei/kg", [p.cantitate, p.dinCe, p.unitar], [500, "cantitatea comenzii", 3.4]);
  // Produsul finit intră în depozit: 400 kg, pe o recepție din producție.
  q(`INSERT INTO receptii (id, numar, sursa, stare, data, comanda_productie_id) VALUES (${REC}, 'REC-CL-1', 'productie', 'finalizata', '2026-12-09', ${CP1})`);
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, cantitate_primita, um, stare) VALUES (${REC}, ${PF}, 'Cl pungă', 400, 400, 'kg', 'primita')`);
  const F1 = pal("CLT-F1", PF, 250, null, "LOT-PF", "2026-12-09", REC);
  const F2 = pal("CLT-F2", PF, 150, 9.99, "LOT-PF", "2026-12-09", REC);
  q(`UPDATE ct_paleti SET pret_sursa = 'scris de mână' WHERE id = ${F2}`);
  p = await CL.scrieProductie(CP1);
  egal("cu 400 kg intrate: 1.700 ÷ 400 = 4,25 lei/kg, scris pe comanda de producție", [p.cantitate, p.unitar, Number(unul(`SELECT cost_loturi_unitar FROM comenzi_productie WHERE id = ${CP1}`)), Number(unul(`SELECT cost_loturi FROM comenzi_productie WHERE id = ${CP1}`))], [400, 4.25, 4.25, 1700]);
  egal("paletul de produs finit fără preț ia costul din loturi; cel cu preț scris de om rămâne", [Number(unul(`SELECT pret_unitar FROM ct_paleti WHERE id = ${F1}`)), /cost din loturi \(FIFO\), comanda CL-CP1/.test(unul(`SELECT pret_sursa FROM ct_paleti WHERE id = ${F1}`)), Number(unul(`SELECT pret_unitar FROM ct_paleti WHERE id = ${F2}`))], [4.25, true, 9.99]);
  // 20 kg din ieșirea parțială se întorc neconforme: costul scade.
  const iesB = Number(unul(`SELECT id FROM ct_iesiri WHERE palet_id = ${B}`));
  q(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, neconform, neconform_din_iesire) VALUES ('CLT-NC', ${MP}, 'x', 20, 20, 'kg', '2026-12-09', '${lotB}', 5, 1, ${iesB})`);
  p = await CL.scrieProductie(CP1);
  egal("după 20 kg întoarse neconforme: 1.600 lei, 4 lei/kg, iar paletul de produs finit urmează", [p.cost, p.unitar, Number(unul(`SELECT pret_unitar FROM ct_paleti WHERE id = ${F1}`))], [1600, 4, 4]);
  r = await cer("get", `/productie/${CP1}`, ADMIN);
  bine("pagina comenzii de producție: costul pe unitate și loturile", r.cod === 200 && r.corp.includes("data-cost-loturi") && r.corp.includes("data-cost-unitar") && r.corp.includes("FURN-77") && r.corp.includes(lotB), r.cod);
  r = await cer("get", `/productie/${CP1}`, PROD);
  bine("producția vede loturile, fără prețuri", r.cod === 200 && r.corp.includes("FURN-77") && !r.corp.includes("data-cost-unitar") && !r.corp.includes("Preț lot"), r.cod);

  console.log("\n── Comanda de client ───────────────────────────────────────");
  r = await cer("post", "/stocuri/ct-park/iesire", ADMIN, { body: { paleti: [String(F1)], destinatie: "comanda", comanda_id: String(K1) } });
  const c = await CL.comanda(K1);
  egal("livrat lotul rezultat: 250 kg × 4 = 1.000 lei cost, 2.500 vânzare, marjă reală 60%", [c.loturi.map((l) => [l.lot, l.cantitate, l.pret]), c.cost, c.vanzare, c.marja], [[["LOT-PF", 250, 4]], 1000, 2500, 60]);
  r = await cer("get", `/comenzi/${K1}`, ADMIN);
  bine("pe pagina comenzii, administratorul vede loturile livrate și marja reală", r.cod === 200 && r.corp.includes("data-cost-loturi-comanda") && r.corp.includes("data-marja-reala>60%"), r.cod);
  r = await cer("get", `/comenzi/${K1}`, { id: 99603, nume: "Cl Agent", rol: "vanzari" });
  bine("agentul nu vede costul", r.cod === 200 && !r.corp.includes("data-cost-loturi-comanda"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
