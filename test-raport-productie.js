"use strict";
// Raportul „Ce am produs”: pe zile si pe produse, cu cantitati si cost de productie (Vali, 14.12.2026).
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
const RP = require(path.join(RAD, "lib", "raport-productie.js"));
const ADMIN = { id: 98801, nume: "Rp Admin", rol: "admin" };
const P1 = 98811, P2 = 98812, R1 = 98821, R2 = 98822, R3 = 98823, R4 = 98824;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'RPT-%'`).map((x) => Number(x.id));
  if (ids.length) { q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${ids.join(",")})`); q(`DELETE FROM ct_paleti WHERE id IN (${ids.join(",")})`); }
  q(`DELETE FROM receptii WHERE id IN (${R1},${R2},${R3},${R4})`);
  q(`DELETE FROM produse WHERE id IN (${P1},${P2})`);
}
let n = 0;
const pal = (rec, produs, cant, umP, pret, categorie) => q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, categorie, data_intrare, pret_unitar, receptie_id) VALUES ('RPT-${++n}', ${produs}, ${cant}, ${cant}, '${umP}', '${categorie}', '2031-05-01', ${pret == null ? "NULL" : pret}, ${rec})`);

(async () => {
  curata();
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${P1}, 'RPT-FOL', 'Rp Folie stretch manuală', 'rola'), (${P2}, 'RPT-JMB', 'Rp Jumbo intermediar', 'kg')`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, data, finalizata_la) VALUES (${R1}, 'RPT-R1', 'productie', 'finalizata', '2031-05-04', '2031-05-05 09:00:00'), (${R2}, 'RPT-R2', 'productie', 'finalizata', '2031-05-06', '2031-05-06 14:00:00'), (${R3}, 'RPT-R3', 'furnizor', 'finalizata', '2031-05-06', '2031-05-06 15:00:00'), (${R4}, 'RPT-R4', 'productie', 'in_lucru', '2031-05-07', NULL)`);
  pal(R1, P1, 100, "rola", 10, "produse finite"); pal(R1, P1, 50, "role", 12, "produse finite"); pal(R1, P2, 400, "kg", 5, "produse intermediare");
  pal(R2, P1, 30, "rola", null, "produse finite"); pal(R2, P2, 100, "kg", 6, "produse intermediare");
  pal(R3, P2, 999, "kg", 1, "materie primă"); pal(R4, P1, 777, "rola", 1, "produse finite");
  let r, p;

  console.log("\n── Perioada din oficiu ─────────────────────────────────────");
  egal("fără nimic ales: luna în curs, întreagă", [RP.perioada({}, "2031-05-17"), RP.perioada({}, "2031-02-03").la], [{ de: "2031-05-01", la: "2031-05-31", implicit: true }, "2031-02-28"]);
  egal("perioada scrisă de om rămâne; inversată, se îndreaptă", RP.perioada({ de: "2031-06-10", la: "2031-06-01" }, "2031-05-17"), { de: "2031-06-01", la: "2031-06-10", implicit: false });

  console.log("\n── Ce numără ───────────────────────────────────────────────");
  r = await RP.raport({ de: "2031-05-01", la: "2031-05-31" });
  egal("doar recepțiile din producție finalizate, în ziua finalizării; produs finit și semifabricat laolaltă", r.detaliu.map((x) => [x.zi, x.produs, x.um, x.cantitate, x.valoare, x.paleti]), [["2031-05-06", "Rp Folie stretch manuală", "rola", 30, 0, 1], ["2031-05-06", "Rp Jumbo intermediar", "kg", 100, 600, 1], ["2031-05-05", "Rp Folie stretch manuală", "rola", 150, 1600, 2], ["2031-05-05", "Rp Jumbo intermediar", "kg", 400, 2000, 1]]);
  egal("costul pe unitate e media pe ce are cost; rândul fără preț e spus ca atare", r.detaliu.map((x) => x.cost_unitar), [null, 6, 10.6667, 5]);
  egal("pe produse: totalul perioadei, cu costul mediu doar din ce are cost", r.produse.map((x) => [x.produs, x.cantitate, x.um, x.valoare, x.cost_unitar, x.fara_cost, x.zile]), [["Rp Jumbo intermediar", 500, "kg", 2600, 5.2, 0, 2], ["Rp Folie stretch manuală", 180, "rola", 1600, 10.6667, 30, 2]]);
  egal("pe zile: câte produse, cât pe fiecare unitate, valoarea", r.zile.map((z) => [z.zi, z.produse, z.cantitati.map((c) => c.cantitate + " " + c.um).join(" + "), z.valoare, z.fara_cost]), [["2031-05-06", 2, "100 kg + 30 rola", 600, true], ["2031-05-05", 2, "400 kg + 150 rola", 3600, false]]);
  egal("totalul filtrului: valoare, cantități pe unitate (nu adunate între ele), produse, zile, paleți", [r.total.valoare, r.total.cantitati, r.total.produse, r.total.zile, r.total.paleti, r.total.randuriFaraCost], [4200, [{ um: "kg", cantitate: 500 }, { um: "rola", cantitate: 180 }], 2, 2, 5, 1]);
  p = await RP.raport({ de: "2031-05-01", la: "2031-05-31", categorie: "produse intermediare" });
  egal("filtrul de categorie: doar semifabricatele", [p.total.valoare, p.produse.length, p.categorii], [2600, 1, ["produse finite", "produse intermediare"]]);
  p = await RP.raport({ de: "2031-05-01", la: "2031-05-31", q: "FOLIE manuala" });
  egal("căutarea pe produs: toate cuvintele, fără diacritice; merge și după cod", [p.produse.map((x) => x.produs), (await RP.raport({ de: "2031-05-01", la: "2031-05-31", q: "rpt-jmb" })).total.valoare], [["Rp Folie stretch manuală"], 2600]);
  egal("în afara perioadei nu e nimic", (await RP.raport({ de: "2031-06-01", la: "2031-06-30" })).detaliu.length, 0);

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  r = await cer("get", "/rapoarte/productie", ADMIN, { query: { de: "2031-05-01", la: "2031-05-31" } });
  bine("raportul are filtrul, totalul, tabelul pe produse, pe zile și zi cu zi", r.cod === 200 && r.corp.includes("data-filtru-productie") && r.corp.includes("data-total-productie") && r.corp.includes("Pe produse — totalul perioadei") && r.corp.includes("Pe zile") && r.corp.includes("Zi cu zi, pe produse") && r.corp.includes("Rp Jumbo intermediar") && r.corp.includes("4.200,00"), r.cod);
  bine("e în lista de rapoarte, la „Producție și profitabilitate”", (await cer("get", "/rapoarte", ADMIN, { query: {} })).corp.includes("Producție și profitabilitate"));
  r = await cer("get", "/rapoarte/productie", ADMIN, { query: { de: "2031-07-01", la: "2031-07-31" } });
  bine("o perioadă fără producție o spune, fără tabele goale", r.cod === 200 && r.corp.includes("data-nimic-produs"));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
