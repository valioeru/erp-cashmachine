"use strict";
// Indexul de încărcare SPV pe facturile emise: scris de mână, adus din SmartBill, dus în coada pentru Conta (Vali, 21.12.2026).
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
require(path.join(RAD, "modules", "facturi.js")).register(router);
async function cer(cale, user, body, params) {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = () => {};
  o.end = (b) => { o.corp = b || ""; };
  await rute.post[cale]({ user, params: params || {}, query: {}, body: body || {}, res: o, req: { url: cale, headers: {} } });
  return o;
}
let esecuri = 0;
const bine = (t, c, d) => { console.log(`  ${c ? "ok    " : "ESEC  "} ${t}${c ? "" : "  -> " + JSON.stringify(d)}`); if (!c) esecuri++; };
const ADMIN = { id: 1, nume: "TIS Admin", rol: "admin" };
const AGENT = { id: 2, nume: "TIS Agent", rol: "vanzari" };
function curata() {
  q("DELETE FROM facturi WHERE serie IN ('TISA', 'TISB')");
  q("DELETE FROM parteneri WHERE nume = 'TIS Client'");
  q("DELETE FROM firme WHERE nume IN ('TIS Firma Unu', 'TIS Firma Doi')");
}
const idx = (id) => unul(`SELECT index_spv FROM facturi WHERE id = ${id}`);
(async () => {
  curata();
  const F1 = Number(unul("INSERT INTO firme (nume) VALUES ('TIS Firma Unu') RETURNING id"));
  const F2 = Number(unul("INSERT INTO firme (nume) VALUES ('TIS Firma Doi') RETURNING id"));
  const C = Number(unul("INSERT INTO parteneri (nume, tip) VALUES ('TIS Client', 'client') RETURNING id"));
  const fa = (serie, numar, firma, status, directie) => Number(unul(`INSERT INTO facturi (serie, numar, partener_id, directie, status, firma_id) VALUES ('${serie}', ${numar}, ${C}, '${directie || "vanzare"}', '${status || "emisa"}', ${firma}) RETURNING id`));
  const A1 = fa("TISA", 101, F1), A2 = fa("TISA", 102, F1), A3 = fa("TISA", 103, F1, "ciorna"), B1 = fa("TISB", 101, F2), X = fa("TISA", 104, F1, "emisa", "achizitie");

  console.log("\n1. Mai multe odată, din SmartBill");
  let r = await cer("/facturi/index-spv", AGENT, { firma: "TIS Firma Unu", randuri: [{ document: "TISA101", index: "7000000001" }] });
  bine("un agent nu poate", r.cod === 403 && idx(A1) === null, r.cod);
  r = await cer("/facturi/index-spv", ADMIN, { firma: "TIS Firma Unu", randuri: [{ document: "TISA101", index: "7000000001" }, { document: "tisa 102", index: " 7000000002 " }, { document: "TISA103", index: "7000000003" }, { document: "TISA104", index: "7000000004" }, { document: "TISB101", index: "7000000005" }, { document: "TISA999", index: "7000000006" }, { document: "TISA101", index: "abc" }] });
  const z = JSON.parse(r.corp);
  bine("două scrise, cu spații și litere mici cu tot", z.scrise === 2 && idx(A1) === "7000000001" && idx(A2) === "7000000002", z);
  bine("ciorna, factura de furnizor, factura altei firme și cea inexistentă nu se ating", z.negasite.length === 4 && idx(A3) === null && idx(X) === null && idx(B1) === null, z);
  bine("un index care nu e număr e refuzat", z.rele.length === 1, z);
  bine("se ține minte când și de unde", /^\d{4}-\d{2}-\d{2} /.test(unul(`SELECT index_spv_la FROM facturi WHERE id = ${A1}`)) && /SmartBill/.test(unul(`SELECT index_spv_de FROM facturi WHERE id = ${A1}`)));
  r = await cer("/facturi/index-spv", ADMIN, { firma: "TIS Firma Unu", randuri: JSON.stringify([{ document: "TISA101", index: "7000000001" }, { document: "TISA102", index: "7999999999" }]) });
  const z2 = JSON.parse(r.corp);
  bine("a doua oară: același index nu se rescrie, altul nu-l înlocuiește pe cel scris", z2.scrise === 0 && z2.la_fel === 1 && z2.diferite.length === 1 && idx(A2) === "7000000002", z2);
  r = await cer("/facturi/index-spv", ADMIN, { randuri: [{ document: "TISB101", index: "7000000005" }] });
  bine("fără firmă: se caută doar după document", JSON.parse(r.corp).scrise === 1 && idx(B1) === "7000000005", r.corp);

  console.log("\n2. De mână, pe factură");
  r = await cer("/facturi/:id/index-spv", AGENT, { index_spv: "7111111111" }, { id: String(A3) });
  bine("un agent nu poate", idx(A3) === null && /mesaj=/.test(r.antet.Location));
  r = await cer("/facturi/:id/index-spv", ADMIN, { index_spv: "12ab" }, { id: String(A2) });
  bine("ce nu e număr e refuzat", idx(A2) === "7000000002");
  r = await cer("/facturi/:id/index-spv", ADMIN, { index_spv: "7 222 222 222" }, { id: String(A2) });
  bine("administratorul îl poate corecta", idx(A2) === "7222222222" && unul(`SELECT index_spv_de FROM facturi WHERE id = ${A2}`) === "TIS Admin");
  r = await cer("/facturi/:id/index-spv", ADMIN, { index_spv: "7333333333" }, { id: String(X) });
  bine("pe factura de furnizor nu se scrie", idx(X) === null);
  r = await cer("/facturi/:id/index-spv", ADMIN, { index_spv: "" }, { id: String(A2) });
  bine("gol: se scoate", idx(A2) === null);

  console.log("\n3. Coada pentru Conta");
  const cod = fs.readFileSync(path.join(RAD, "lib", "conta-trimitere.js"), "utf8");
  bine("indexul se pune la citirea cozii, doar pe facturile emise, în explicație", /f\.index_spv/.test(cod) && /d\.directie === "vanzare"[\s\S]{0,200}n\.index_spv = /.test(cod) && /index SPV \$\{n\.index_spv\}/.test(cod));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
