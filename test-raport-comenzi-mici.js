"use strict";
// Raportul „Comenzi mici pe clienti”: sub 500 si sub 1.000 lei, pe luni si pe clienti, cu Excel (Vali, 14.12.2026).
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
for (const m of ["rapoarte"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const RCM = require(path.join(RAD, "lib", "raport-comenzi-mici.js"));
const ADMIN = { id: 98901, nume: "Cm Admin", rol: "admin" };
const C1 = 98911, C2 = 98912, FI = 98921;
const IDS = [98931, 98932, 98933, 98934, 98935, 98936, 98937, 98938, 98939];
function curata() {
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${IDS.join(",")})`);
  q(`DELETE FROM facturi WHERE id IN (${IDS.join(",")})`);
  q(`DELETE FROM parteneri WHERE id IN (${C1},${C2})`);
  q(`DELETE FROM firme WHERE id = ${FI}`);
}
const fact = (id, client, data, net, extra) => {
  const e = Object.assign({ status: "emisa", intercompany: 0, directie: "vanzare" }, extra || {});
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, firma_id, intercompany, activ, document_extern) VALUES (${id}, 'CMT', ${id}, ${client}, '${e.directie}', '${data}', '${e.status}', ${FI}, ${e.intercompany}, 1, 'CMT ${id}')`);
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, 'Cm marfă', 1, ${net}, 21)`);
};

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${FI}, 'Cm Firma SRL', 'RO98921', 0, 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${C1}, 'Cm Client Mic SRL', 'client', 'RO98911'), (${C2}, 'Cm Client Mare SA', 'client', 'RO98912')`);
  fact(IDS[0], C1, "2031-01-10", 300);   // sub 500
  fact(IDS[1], C1, "2031-01-20", 800);   // 500–1.000
  fact(IDS[2], C1, "2031-03-05", 499.99); // sub 500
  fact(IDS[3], C1, "2031-03-06", 1000);  // exact 1.000: NU e sub 1.000
  fact(IDS[4], C2, "2031-03-07", 25000);
  fact(IDS[5], C2, "2031-03-08", 200, { status: "anulata" });
  fact(IDS[6], C2, "2031-03-09", 200, { intercompany: 1 });
  fact(IDS[7], C2, "2031-03-10", -150);  // stornare
  fact(IDS[8], C2, "2032-01-02", 100);   // alt an
  let r;

  console.log("\n── Ce numără ───────────────────────────────────────────────");
  r = await RCM.raport({ an: 2031, firma: "Cm Firma SRL" });
  egal("totalul anului: 5 comenzi; sub 500 sunt 2, sub 1.000 sunt 3 (exact 1.000 nu e sub 1.000)", [r.total.nr, r.total.val, r.total.s500nr, r.total.s500val, r.total.s1000nr, r.total.s1000val, r.total.clienti, r.total.clientiCuMici], [5, 27599.99, 2, 799.99, 3, 1599.99, 2, 1]);
  egal("anulata, cea dintre firmele grupului și cea din alt an nu intră; stornarea e numărată la „scoase”", [r.mici.map((f) => f.document), r.scoase >= 1], [["CMT 98931", "CMT 98932", "CMT 98933"], true]);
  const c1 = r.clienti.find((c) => c.partener_id === C1), c2 = r.clienti.find((c) => c.partener_id === C2);
  egal("pe client: comenzi, sub 500, 500–1.000, sub 1.000, procentul, și câte mici în fiecare lună", [c1.nr, c1.s500nr, c1.s5001000nr, c1.s1000nr, c1.s1000val, c1.procent, c1.peLuna[0].s1000, c1.peLuna[2].s1000, c1.peLuna[1].s1000], [4, 2, 1, 3, 1599.99, 75, 2, 1, 0]);
  egal("clientul fără comenzi mici apare cu zero", [c2.nr, c2.s1000nr, c2.val], [1, 0, 25000]);
  egal("pe luni: ianuarie și martie", [[r.luni[0].nr, r.luni[0].s500nr, r.luni[0].s1000nr, r.luni[0].clienti], [r.luni[2].nr, r.luni[2].s500nr, r.luni[2].s1000nr, r.luni[2].val], r.luni[1].nr], [[2, 1, 2, 1], [3, 1, 1, 26499.99], 0]);
  egal("client pe luni", r.clientLuna.filter((x) => x.partener_id === C1).map((x) => [x.luna, x.nr, x.s1000nr]), [[1, 2, 2], [3, 2, 1]]);
  egal("pragul scris pe fiecare comandă mică", r.mici.map((f) => f.prag), ["sub 500", "500–1.000", "sub 500"]);
  egal("căutarea după client, fără diacritice", (await RCM.raport({ an: 2031, firma: "Cm Firma SRL", q: "client MIC" })).total.nr, 4);
  egal("anul din oficiu e cel curent; unul aiurea cade pe cel curent", [RCM.anul({}, "2031-06-01"), RCM.anul({ an: "1999" }, "2031-06-01"), RCM.anul({ an: "2030" }, "2031-06-01")], [2031, 2031, 2030]);

  console.log("\n── Filtrul pe luni ─────────────────────────────────────────");
  let m = await RCM.raport({ an: 2031, firma: "Cm Firma SRL", lunaDe: 3, lunaLa: 3 });
  egal("doar martie: 3 comenzi, una sub 500, niciuna între 500 și 1.000; tabelul pe luni are doar martie", [m.total.nr, m.total.s500nr, m.total.s1000nr, m.luni.map((l) => l.nume), m.mici.map((f) => f.document)], [3, 1, 1, ["martie"], ["CMT 98933"]]);
  m = await RCM.raport({ an: 2031, firma: "Cm Firma SRL", lunaDe: 1, lunaLa: 2 });
  egal("ianuarie–februarie: 2 comenzi, amândouă sub 1.000", [m.total.nr, m.total.s1000nr, m.luni.length, m.clienti.length], [2, 2, 2, 1]);
  egal("lunile din adresă: goale = tot anul; inversate se îndreaptă; aiurea = tot anul", [RCM.lunile({}), RCM.lunile({ luna_de: "9", luna_la: "4" }), RCM.lunile({ luna_de: "13", luna_la: "x" })], [{ de: 1, la: 12, toate: true }, { de: 4, la: 9, toate: false }, { de: 1, la: 12, toate: true }]);
  const foiM = RCM.foi(await RCM.raport({ an: 2031, firma: "Cm Firma SRL", lunaDe: 3, lunaLa: 3 }), {});
  egal("în Excel: doar coloana lunii alese, iar foaia „Filtru” spune luna", [foiM[0].coloane.length, foiM[1].randuri.length, foiM[4].randuri.find((x) => x.ce === "Lunile").val], [13, 2, "martie"]);
  let pl = await cer("get", "/rapoarte/comenzi-mici", ADMIN, { query: { an: "2031", firma: "Cm Firma SRL", luna_de: "3", luna_la: "3" } });
  bine("pagina are cele două liste de luni, titlul cu luna și Excelul cu același filtru", pl.cod === 200 && pl.corp.includes("data-luna-de") && pl.corp.includes("data-luna-la") && pl.corp.includes("martie 2031") && /comenzi-mici\.xlsx\?an=2031&luna_de=3&luna_la=3/.test(pl.corp), pl.cod);
  pl = await cer("get", "/rapoarte/comenzi-mici.xlsx", ADMIN, { query: { an: "2031", luna_de: "3", luna_la: "3" } });
  bine("fișierul poartă luna în nume", /comenzi-mici-pe-clienti-2031-03/.test(JSON.stringify(pl.antet)), JSON.stringify(pl.antet).slice(0, 200));

  console.log("\n── Excel și pagină ─────────────────────────────────────────");
  const foi = RCM.foi(r, { firma: "Cm Firma SRL", cine: "Cm Admin" });
  egal("cartea are cele cinci foi", foi.map((f) => f.nume), ["Pe clienti", "Pe luni", "Client pe luni", "Comenzile sub 1000", "Filtru"]);
  egal("foaia pe clienți are coloanele pe luni, cu numărul de comenzi mici", [foi[0].randuri[0].client, foi[0].randuri[0].l1, foi[0].randuri[0].l3, foi[0].coloane.length], ["Cm Client Mic SRL", 2, 1, 24]);
  egal("foaia pe luni se închide cu totalul", [foi[1].randuri.length, foi[1].randuri[12].nr, foi[1].randuri[12].s1000nr], [13, 5, 3]);
  let p = await cer("get", "/rapoarte/comenzi-mici.xlsx", ADMIN, { query: { an: "2031", firma: "Cm Firma SRL" } });
  bine("exportul e un .xlsx adevărat, cu nume de fișier pe an", p.cod === 200 && Buffer.isBuffer(p.corp) && p.corp.slice(0, 2).toString() === "PK" && /comenzi-mici-pe-clienti-2031/.test(JSON.stringify(p.antet)), p.cod);
  p = await cer("get", "/rapoarte/comenzi-mici", ADMIN, { query: { an: "2031", firma: "Cm Firma SRL" } });
  bine("pagina are filtrul, totalurile, tabelul pe luni, clienții cu comenzi mici și butonul de Excel", p.cod === 200 && p.corp.includes("data-filtru-comenzi-mici") && p.corp.includes("data-total-comenzi-mici") && p.corp.includes("data-export-comenzi-mici") && p.corp.includes("Cm Client Mic SRL") && !p.corp.includes("Cm Client Mare SA</a>"), p.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
