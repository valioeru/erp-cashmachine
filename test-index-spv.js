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

  console.log("\n4. Puntea din SmartBill");
  {
    const codP = fs.readFileSync(path.join(RAD, "punte", "sincronizare.js"), "utf8");
    const mem = {};
    const cereri = [];
    const zi = (n) => { const d = new Date(Date.now() - n * 86400000); return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`; };
    const rand = (id, doc, n, anulata) => { const r = new Array(36).fill(""); r[0] = `<input class="id_check" id="check_${id}">`; r[2] = doc; r[3] = "Client"; r[4] = zi(n); r[5] = zi(n); r[11] = "{}"; r[13] = anulata ? "True" : "False"; r[14] = "False"; r[30] = { id, einvoicingStatus: `<a href="/raport/factura/${id}/">x</a>` }; return r; };
    const pagini = { 11: "<p>Total</p> <span>Index incarcare SPV 7000000001, din data de 17/12/2026.</span>", 12: "<p>fara nimic</p>", 13: "Index incarcare SPV 7000000003", 15: "Index incarcare SPV 7000000009" };
    const raspunsErp = { ok: true, scrise: 1, la_fel: 0, negasite: ["TISA 103"], diferite: [] };
    const fetchFals = async (u, o) => {
      cereri.push([String(u), o && o.body ? JSON.parse(o.body) : null]);
      const m = String(u).match(/\/documente\/factura\/(\d+)\/$/);
      if (m) return { text: async () => pagini[m[1]] || "" };
      return { text: async () => JSON.stringify(raspunsErp) };
    };
    const fereastra = { location: { href: "https://cloud.smartbill.ro/raport/facturi/" }, localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } } };
    new Function("window", "document", "console", "fetch", codP)(fereastra, { querySelector: () => null, body: { innerText: "" } }, { log() {} }, fetchFals);
    const S = fereastra.__sync;
    bine("indexul se scoate din textul documentului", S.indexDin(pagini[11]) === "7000000001" && S.indexDin("<b>Index</b> incarcare SPV: 7123456789") === "7123456789" && S.indexDin(pagini[12]) === "");
    bine("id-ul facturii se ia din rândul raportului", S.idFactura(rand(319548596, "X1", 1)) === "319548596" && S.idFactura(["<input id=\"check_77\">"]) === "77" && S.idFactura(["nimic"]) === "");
    const brute = [rand(11, "TISA101", 2), rand(12, "TISA102", 3), rand(13, "TISA 103", 1), rand(14, "TISA104", 90), rand(15, "TISA105", 2, true)];
    let n = await S.indexSpv(brute, "TIS FIRMA UNU SRL");
    const citite = cereri.filter((c) => /\/documente\/factura\//.test(c[0])).map((c) => c[0].match(/(\d+)\/$/)[1]).sort();
    bine("se deschid doar facturile emise din ultimele 30 de zile", JSON.stringify(citite) === '["11","12","13"]', citite);
    const trimis = cereri.find((c) => /\/api\/ingest$/.test(c[0]));
    bine("în ERP pleacă doar cele cu index, cu firma", n === 2 && trimis && trimis[1].tip === "index_spv" && trimis[1].firma === "TIS FIRMA UNU SRL" && trimis[1].randuri.map((x) => x.document + "=" + x.index).sort().join() === "TISA 103=7000000003,TISA101=7000000001", trimis && trimis[1]);
    cereri.length = 0;
    n = await S.indexSpv(brute, "TIS FIRMA UNU SRL");
    const aDoua = cereri.filter((c) => /\/documente\/factura\//.test(c[0])).map((c) => c[0].match(/(\d+)\/$/)[1]);
    bine("a doua oară: cea scrisă nu se mai deschide, cea fără index nici ea (azi); cea negăsită în ERP se reia", JSON.stringify(aDoua) === '["13"]', aDoua);
    // Și capătul din ERP: ce trimite puntea chiar se scrie.
    q(`UPDATE facturi SET index_spv = NULL WHERE serie IN ('TISA', 'TISB')`);
    const IS = require(path.join(RAD, "lib", "index-spv.js"));
    const rz = await IS.scrie([{ document: "TISA101", index: "7000000001" }, { document: "TISB101", index: "7000000005" }], "TIS FIRMA UNU SRL", "SmartBill (punte)");
    bine("numele firmei din SmartBill („… SRL”) se potrivește cu firma din ERP; factura altei firme rămâne", rz.scrise === 1 && rz.negasite.join() === "TISB101" && idx(A1) === "7000000001" && idx(B1) === null, rz);
    bine("o firmă necunoscută nu scrie nimic", (await IS.scrie([{ document: "TISA102", index: "7000000002" }], "ALTA FIRMA SRL", "x")).scrise === 0 && idx(A2) === null);
  }

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
