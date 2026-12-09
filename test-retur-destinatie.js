"use strict";
// Retur la recepție: depozit sau fulfillment (Vali, 09.12.2026; modules/receptie.js).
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
for (const m of ["receptie"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const REC = require(path.join(RAD, "modules", "receptie.js"));
const GP = require(path.join(RAD, "lib", "gata-productie.js"));
const ADMIN = { id: 99201, nume: "Rd Admin", rol: "admin" };
const PR = 99221, R1 = 99231, R2 = 99232, R3 = 99233;
function curata() {
  q(`DELETE FROM ff_miscari WHERE produs_id = ${PR}`);
  q(`DELETE FROM miscari_stoc WHERE produs_id = ${PR}`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (${R1},${R2},${R3})`);
  q(`DELETE FROM receptii WHERE id IN (${R1},${R2},${R3})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const ff = () => q(`SELECT cantitate, fel, referinta FROM ff_miscari WHERE produs_id = ${PR} ORDER BY id`).map((x) => [Number(x.cantitate), x.fel, x.referinta]);
const ms = () => Number(unul(`SELECT COALESCE(SUM(cantitate), 0) FROM miscari_stoc WHERE produs_id = ${PR}`));
const deAlocat = async () => (await GP.receptiiFurnizori()).filter((l) => [R1, R2, R3].includes(Number(l.receptie_id))).map((l) => Number(l.receptie_id));

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'rd@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'RD-1', 'Rd pungă', 'buc')`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, data) VALUES (${R1}, 'REC-RD-1', 'retur_tert', 'in_lucru', '2026-12-09'), (${R2}, 'REC-RD-2', 'retur_tert', 'in_lucru', '2026-12-09'), (${R3}, 'REC-RD-3', 'furnizor', 'in_lucru', '2026-12-09')`);
  for (const r of [R1, R2]) q(`INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, cantitate_primita, um, conditie, stare, motiv) VALUES (${r}, ${PR}, 'Rd pungă', 50, 50, 'buc', 'bun', 'primita', NULL), (${r}, ${PR}, 'Rd pungă', 5, 5, 'buc', 'deteriorat', 'primita', 'strivite')`);
  let r;

  console.log("\n── Alegerea ────────────────────────────────────────────────");
  r = await cer("get", `/depozit/receptie/${R1}`, ADMIN);
  bine("pe recepția de retur e alegerea „unde intră marfa bună”, cu depozitul bifat", r.cod === 200 && r.corp.includes("data-retur-destinatie") && /value="depozit" checked/.test(r.corp), r.cod);
  r = await cer("get", `/depozit/receptie/${R3}`, ADMIN);
  bine("pe recepția de la furnizor nu e", r.cod === 200 && !r.corp.includes("data-retur-destinatie"), r.cod);
  await cer("post", `/depozit/receptie/${R1}/destinatie`, ADMIN, { body: { destinatie_stoc: "fulfillment" } });
  egal("returul 1 merge în fulfillment", unul(`SELECT destinatie_stoc FROM receptii WHERE id = ${R1}`), "fulfillment");
  await cer("post", `/depozit/receptie/${R3}/destinatie`, ADMIN, { body: { destinatie_stoc: "fulfillment" } });
  egal("recepția de la furnizor nu poate fi trimisă în fulfillment", unul(`SELECT destinatie_stoc FROM receptii WHERE id = ${R3}`), null);

  console.log("\n── Finalizarea ─────────────────────────────────────────────");
  r = await REC.finalizeaza(R1, ADMIN);
  bine("returul spre fulfillment se finalizează", !r.eroare, JSON.stringify(r));
  egal("marfa bună a intrat în stocul de fulfillment ca retur; cea deteriorată nu", ff(), [[50, "retur", "REC-RD-1"]]);
  egal("nu s-a scris în stocul depozitului", ms(), 0);
  r = await REC.finalizeaza(R2, ADMIN);
  bine("returul spre depozit se finalizează", !r.eroare, JSON.stringify(r));
  egal("fulfillmentul a rămas cum era", ff().length, 1);
  egal("la „De alocat pe raft” apare doar returul trimis în depozit", await deAlocat(), [R2]);
  r = await cer("get", `/depozit/receptie/${R1}`, ADMIN);
  bine("recepția închisă spune unde a intrat marfa", r.corp.includes("data-retur-destinatie-scrisa") && r.corp.includes("stocul de fulfillment"));
  await cer("post", `/depozit/receptie/${R1}/destinatie`, ADMIN, { body: { destinatie_stoc: "depozit" } });
  egal("după finalizare alegerea nu se mai schimbă", unul(`SELECT destinatie_stoc FROM receptii WHERE id = ${R1}`), "fulfillment");

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
