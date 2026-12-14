"use strict";
// Pe comanda clientului: ce lipsește e deja comandat la furnizor? (Vali, 14.12.2026)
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
for (const m of ["comenzi", "proforme"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const CF = require(path.join(RAD, "lib", "comandat-furnizor.js"));
const ADMIN = { id: 98901, nume: "Cfz Admin", rol: "admin" };
const PCL = 98911, FZ = 98912, FINIT = 98921, MATERIE = 98922, MARFA = 98923, K = 98931, CF1 = 98941, CF2 = 98942, CF3 = 98943;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'CFZ-%'`).map((x) => Number(x.id));
  if (ids.length) { q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${ids.join(",")})`); q(`DELETE FROM ct_paleti WHERE id IN (${ids.join(",")})`); }
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (${CF1},${CF2},${CF3})`);
  q(`DELETE FROM comenzi_furnizor WHERE id IN (${CF1},${CF2},${CF3})`);
  q(`DELETE FROM retete_componente WHERE produs_id = ${FINIT}`);
  q(`DELETE FROM comenzi_productie WHERE id IN (98950, 98951)`);
  q(`DELETE FROM aprovizionari WHERE comanda_id = ${K}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K}`);
  q(`DELETE FROM comenzi WHERE id = ${K}`);
  q(`DELETE FROM produse WHERE id IN (${FINIT},${MATERIE},${MARFA})`);
  q(`DELETE FROM parteneri WHERE id IN (${PCL},${FZ})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const AZI = new Date().toISOString().slice(0, 10);
const peste = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const ro = (z) => z.split("-").reverse().join(".");

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'cfz@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Cfz Client SRL', 'client', 'RO98911'), (${FZ}, 'Cfz Furnizor SA', 'furnizor', 'RO98912')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${FINIT}, 'CFZ-FIN', 'Cfz folie finită', 'kg'), (${MATERIE}, 'CFZ-MP', 'Cfz jumbo', 'kg'), (${MARFA}, 'CFZ-MF', 'Cfz marfă', 'buc')`);
  q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${FINIT}, ${MATERIE}, 1.05)`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id) VALUES (${K}, ${PCL}, 'CFZ-K', 'confirmata', ${ADMIN.id})`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K}, ${FINIT}, 1000, 12), (${K}, ${MARFA}, 50, 3)`);
  let x, r;

  console.log("\n── Rețeta nu se folosește ──────────────────────────────────");
  q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${FINIT}, ${MARFA}, 3)`);
  x = await CF.pentru([FINIT], { comandaId: K });
  bine("produsul cu rețetă (și cu de toate în ea), fără materie aleasă în producție: doar „necomandat”, nicio materie", /data-necomandat/.test(CF.celula(x.get(FINIT), { azi: AZI })) && x.get(FINIT).materii.length === 0 && !CF.celula(x.get(FINIT), { azi: AZI }).includes("CFZ-M"), CF.celula(x.get(FINIT), { azi: AZI }));
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, status, comanda_id, produs_id, materie_produs_id) VALUES (98950, 'CFZ-CP0', 'Cfz folie finită', '1000', 'kg', ${PCL}, 'in_productie', ${K}, ${FINIT}, ${MATERIE})`);
  x = await CF.pentru([FINIT], { comandaId: K });
  egal("cu materia aleasă de om pe comanda de producție apare doar ea, nu și restul rețetei", x.get(FINIT).materii.map((m) => m.cod), ["CFZ-MP"]);

  console.log("\n── Nimic comandat ──────────────────────────────────────────");
  x = await CF.pentru([FINIT, MARFA], { comandaId: K });
  bine("materia aleasă în producție, nici comandată, nici pe stoc", /data-materie-necomandata/.test(CF.celula(x.get(FINIT), { azi: AZI })) && CF.celula(x.get(FINIT), { azi: AZI }).includes("CFZ-MP"));
  bine("marfă fără rețetă și fără comandă: „necomandat”", /data-necomandat/.test(CF.celula(x.get(MARFA), { azi: AZI })));

  console.log("\n── Materia primă comandată ─────────────────────────────────");
  const D1 = peste(6);
  q(`INSERT INTO comenzi_furnizor (id, numar, furnizor_id, data, data_solicitata, status, moneda) VALUES (${CF1}, 'CFZ-CF1', ${FZ}, '${AZI}', '${D1}', 'trimisa', 'RON')`);
  q(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar, cantitate_primita) VALUES (${CF1}, ${MATERIE}, 'Cfz jumbo', 3000, 'kg', 7, 1000)`);
  x = await CF.pentru([FINIT, MARFA], { comandaId: K });
  let c = CF.celula(x.get(FINIT), { azi: AZI, cuLegatura: true });
  bine("scrie cât a rămas de primit (2.000 kg), furnizorul, comanda cu legătură și data", /data-comandat-materie/.test(c) && c.includes("2.000 kg") && c.includes("Cfz Furnizor SA") && c.includes(`href="/procurement/comenzi/${CF1}"`) && c.includes(`așteptat <b>${ro(D1)}</b>`), c);
  bine("fără drept pe procurement, numărul comenzii apare fără legătură", !CF.celula(x.get(FINIT), { azi: AZI }).includes("href="));

  console.log("\n── Produsul însuși comandat; întârzieri, ciorne, anulate ───");
  const D0 = peste(-3);
  q(`INSERT INTO comenzi_furnizor (id, numar, furnizor_id, data, data_solicitata, status, moneda) VALUES (${CF2}, 'CFZ-CF2', ${FZ}, '${AZI}', '${D0}', 'confirmata', 'RON'), (${CF3}, 'CFZ-CF3', ${FZ}, '${AZI}', NULL, 'anulata', 'RON')`);
  q(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar) VALUES (${CF2}, ${MARFA}, 'Cfz marfă', 80, 'buc', 2), (${CF3}, ${MARFA}, 'Cfz marfă', 500, 'buc', 2)`);
  x = await CF.pentru([MARFA]);
  c = CF.celula(x.get(MARFA), { azi: AZI });
  bine("comanda cu data trecută se vede ca întârziată; cea anulată nu apare", /data-comandat-produs/.test(c) && c.includes(`era așteptat ${ro(D0)}`) && !c.includes("CFZ-CF3") && c.includes("80 buc"), c);
  q(`UPDATE comenzi_furnizor SET status = 'ciorna', data_solicitata = NULL WHERE id = ${CF2}`);
  c = CF.celula((await CF.pentru([MARFA])).get(MARFA), { azi: AZI });
  bine("ciorna netrimisă e spusă ca atare, fără dată inventată", c.includes("ciornă, netrimisă") && c.includes("fără dată"));
  q(`UPDATE comenzi_furnizor_linii SET cantitate_primita = 80 WHERE comanda_id = ${CF2}`);
  bine("linia primită integral nu mai e „comandat”", /data-necomandat/.test(CF.celula((await CF.pentru([MARFA])).get(MARFA), { azi: AZI })));

  console.log("\n── Materia pe stoc ─────────────────────────────────────────");
  q(`UPDATE comenzi_furnizor SET status = 'anulata' WHERE id = ${CF1}`);
  const pid = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('CFZ-P1', ${MATERIE}, 'Cfz jumbo', 640, 640, 'kg', '${AZI}') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um) VALUES (${pid}, ${MATERIE}, 'Cfz jumbo', 640, 'kg')`);
  c = CF.celula((await CF.pentru([FINIT], { comandaId: K })).get(FINIT), { azi: AZI });
  bine("materia necomandată, dar pe raft: scrie stocul, nu „necomandată”", /data-materie-pe-stoc/.test(c) && c.includes("pe stoc 640 kg") && !/necomandat/.test(c), c);

  const pid2 = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('CFZ-P2', ${MATERIE}, 'Cfz jumbo', 12, 12, 'rola', '${AZI}') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um) VALUES (${pid2}, ${MATERIE}, 'Cfz jumbo', 12, 'rola')`);
  c = CF.celula((await CF.pentru([FINIT], { comandaId: K })).get(FINIT), { azi: AZI });
  bine("paleți în unități diferite nu se adună: „640 kg + 12 rola”, nu 652", c.includes("pe stoc 640 kg + 12 rola") && !c.includes("652"), c);
  q(`DELETE FROM ct_palet_linii WHERE palet_id = ${pid2}`); q(`DELETE FROM ct_paleti WHERE id = ${pid2}`);

  console.log("\n── Fără rețetă, dar cu materie aleasă în producție ─────────");
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, status, comanda_id, produs_id, materie_produs_id) VALUES (98951, 'CFZ-CP', 'Cfz marfă', '50', 'buc', ${PCL}, 'in_productie', ${K}, ${MARFA}, ${MATERIE})`);
  c = CF.celula((await CF.pentru([MARFA], { comandaId: K })).get(MARFA), { azi: AZI });
  bine("materia aleasă pe comanda de producție a comenzii e socotită materia produsului", /data-materie-pe-stoc/.test(c) && c.includes("CFZ-MP"), c);
  bine("fără comanda clientului, produsul rămâne „necomandat”", /data-necomandat/.test(CF.celula((await CF.pentru([MARFA])).get(MARFA), { azi: AZI })));

  console.log("\n── Pagina comenzii ─────────────────────────────────────────");
  q(`UPDATE comenzi_furnizor SET status = 'trimisa' WHERE id = ${CF1}`);
  r = await cer("get", `/comenzi/${K}`, ADMIN, { query: {} });
  bine("coloana „Comandat la furnizor” apare, cu materia comandată la produsul care lipsește", r.cod === 200 && r.corp.includes("Comandat la furnizor") && /data-comandat-furnizor="\d+"/.test(r.corp) && r.corp.includes("CFZ-CF1") && r.corp.includes("Cfz Furnizor SA"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
