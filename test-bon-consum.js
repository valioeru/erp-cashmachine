"use strict";
// Bonul de consum intern de pe comandă (Vali, 10.12.2026; lib/bon-consum.js).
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
for (const m of ["comenzi", "bon-consum"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const BC = require(path.join(RAD, "lib", "bon-consum.js"));
const ADMIN = { id: 99401, nume: "Bc Admin", rol: "admin" };
const AGENT = { id: 99402, nume: "Bc Agent", rol: "vanzari" };
const ALT = { id: 99403, nume: "Bc Alt", rol: "vanzari" };
const PCL = 99411, P1 = 99421, P2 = 99422, K1 = 99431, K2 = 99432;
function curata() {
  q(`DELETE FROM bonuri_consum_linii WHERE bon_id IN (SELECT id FROM bonuri_consum WHERE comanda_id IN (${K1},${K2}))`);
  q(`DELETE FROM bonuri_consum WHERE comanda_id IN (${K1},${K2})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${PCL}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1},${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2})`);
  q(`DELETE FROM produse WHERE id IN (${P1},${P2})`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
}

(async () => {
  curata();
  for (const u of [ADMIN, AGENT, ALT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'bc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Bc Client SRL', 'client', 'RO99411')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${P1}, 'BC-P1', 'Bc pungă mare', 'buc'), (${P2}, NULL, 'Bc folie', 'kg')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id) VALUES (${K1}, ${PCL}, 'BC-K1', 'noua', ${AGENT.id}), (${K2}, ${PCL}, 'BC-K2', 'anulata', ${AGENT.id})`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${P1}, 100, 2), (${K1}, ${P2}, 12.5, 9), (${K2}, ${P1}, 5, 2)`);
  const [L1, L2] = q(`SELECT id FROM comenzi_linii WHERE comanda_id = ${K1} ORDER BY id`).map((x) => Number(x.id));
  let r;

  console.log("\n── Pe pagina comenzii ──────────────────────────────────────");
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("jos e secțiunea „Bon de consum intern”, cu produsele comenzii", r.cod === 200 && r.corp.includes("data-bon-consum") && r.corp.includes(`name="cant_${L1}"`) && r.corp.includes(`name="cant_${L2}"`) && r.corp.indexOf("data-bon-consum") > r.corp.indexOf("data-comanda-mostre") && r.corp.indexOf("data-bon-consum") > r.corp.indexOf("<h1"), r.cod + " " + r.corp.indexOf("data-bon-consum") + "/" + r.corp.length);
  r = await cer("get", `/comenzi/${K2}`, AGENT);
  bine("comanda anulată n-are secțiunea", r.cod === 200 && !r.corp.includes("data-bon-consum"), r.cod);

  console.log("\n── Emiterea ────────────────────────────────────────────────");
  r = await cer("post", `/comenzi/${K1}/bon-consum`, AGENT, { body: { [`cant_${L1}`]: "10", motiv: "" } });
  bine("fără „pentru ce”: refuz", /bon_eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM bonuri_consum WHERE comanda_id = ${K1}`)) === 0, unde(r));
  r = await cer("post", `/comenzi/${K1}/bon-consum`, AGENT, { body: { [`cant_${L1}`]: "0", [`cant_${L2}`]: "", motiv: "probe la client" } });
  bine("fără nicio cantitate: refuz", /bon_eroare=/.test(unde(r)), unde(r));
  r = await cer("post", `/comenzi/${K2}/bon-consum`, AGENT, { body: { motiv: "probe la client" } });
  bine("pe comanda anulată: refuz", /bon_eroare=/.test(unde(r)));
  r = await cer("post", `/comenzi/${K1}/bon-consum`, AGENT, { body: { [`cant_${L1}`]: "10", [`cant_${L2}`]: "2,5", motiv: "probe la client", solicitant: "Ion de la producție" } });
  const bon = q(`SELECT * FROM bonuri_consum WHERE comanda_id = ${K1}`)[0];
  bine("bonul e emis, cu număr BC-zi-001, și se deschide pagina de tipărit", bon && /^BC-\d{8}-\d{3}$/.test(bon.numar) && unde(r) === `/comenzi/${K1}/bon-consum/${bon.id}` && bon.solicitant === "Ion de la producție" && bon.emis_de === "Bc Agent" && bon.client === "Bc Client SRL", unde(r) + JSON.stringify(bon || null));
  egal("liniile bonului", q(`SELECT produs_id, cantitate, um FROM bonuri_consum_linii WHERE bon_id = ${bon.id} ORDER BY id`).map((x) => [Number(x.produs_id), Number(x.cantitate), x.um]), [[P1, 10, "buc"], [P2, 2.5, "kg"]]);
  egal("stocul nu se mișcă la emitere: nicio ieșire scrisă", Number(unul(`SELECT COUNT(*) FROM ct_iesiri WHERE comanda_id = ${K1}`)), 0);

  console.log("\n── Tipărirea ───────────────────────────────────────────────");
  r = await cer("get", `/comenzi/${K1}/bon-consum/${bon.id}`, AGENT);
  bine("pagina: titlu, număr, comanda, motivul, produsele și coduri de bare (comanda + câte unul pe produs)", r.cod === 200 && r.corp.includes("BON DE CONSUM") && r.corp.includes(bon.numar) && r.corp.includes("BC-K1") && r.corp.includes("probe la client") && r.corp.includes("Bc pungă mare") && (r.corp.match(/<svg/g) || []).length === 3 && r.corp.includes(`CMD-${K1}`) && r.corp.includes("BC-P1") && r.corp.includes(`P-${P2}`), r.cod + " svg " + (r.corp.match(/<svg/g) || []).length);
  r = await cer("get", `/comenzi/${K2}/bon-consum/${bon.id}`, AGENT);
  egal("bonul nu se deschide sub altă comandă", r.cod, 404);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("bonul apare în lista de pe comandă, de retipărit", r.corp.includes(bon.numar) && r.corp.includes(`data-bon-tipar="${bon.id}"`));

  console.log("\n── Anularea ────────────────────────────────────────────────");
  await cer("post", `/comenzi/${K1}/bon-consum/${bon.id}/anuleaza`, ALT);
  egal("alt agent nu-l poate anula", unul(`SELECT anulat_la FROM bonuri_consum WHERE id = ${bon.id}`), null);
  await cer("post", `/comenzi/${K1}/bon-consum/${bon.id}/anuleaza`, AGENT);
  bine("cine l-a emis îl anulează; rămâne în listă, fără buton de tipărit", Boolean(unul(`SELECT anulat_la FROM bonuri_consum WHERE id = ${bon.id}`)) && !(await cer("get", `/comenzi/${K1}`, AGENT)).corp.includes(`data-bon-tipar="${bon.id}"`));
  r = await cer("post", `/comenzi/${K1}/bon-consum`, ADMIN, { body: { [`cant_${L1}`]: "1", motiv: "al doilea" } });
  bine("al doilea bon din zi ia numărul următor", /-002$/.test(unul(`SELECT numar FROM bonuri_consum WHERE comanda_id = ${K1} ORDER BY id DESC LIMIT 1`)));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
