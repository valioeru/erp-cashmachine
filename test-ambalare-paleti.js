"use strict";
// Ambalarea pe comandă și etichetele de palet (Vali, 09.12.2026; lib/ambalare-paleti.js).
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
for (const m of ["ambalare-paleti", "etape-lucru", "depozit-livrari"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const AP = require(path.join(RAD, "lib", "ambalare-paleti.js"));
const ADMIN = { id: 99001, nume: "Amb Admin", rol: "admin" };
const PCL = 99011, PR = 99021, K1 = 99031, CP1 = 99041;
function curata() {
  q(`DELETE FROM ambalari_paleti WHERE comanda_id = ${K1} OR comanda_productie_id = ${CP1}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP1}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K1}`);
  q(`DELETE FROM comenzi WHERE id = ${K1}`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'amb@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Amb Client SRL', 'client', 'RO11223366')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'AMB-1', 'Amb folie stretch', 'rola')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status) VALUES (${K1}, ${PCL}, 'AMB-K1', 'in_productie')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${PR}, 200, 5)`);
  const LINIE = Number(unul(`SELECT id FROM comenzi_linii WHERE comanda_id = ${K1}`));
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, comanda_id, status) VALUES (${CP1}, 'AMB-CP1', 'Amb folie stretch 23 mic', 120, 'rola', ${PCL}, ${K1}, 'in_lucru')`);
  let r;

  console.log("\n── Socoteala ───────────────────────────────────────────────");
  let s = AP.socoteste({ cantitate: 120, buc_pe_cutie: 6, cutii_pe_palet: 8 });
  egal("120 role, 6 pe cutie, 8 cutii pe palet: 20 de cutii, 3 paleți", [s.cutii, s.paleti], [20, 3]);
  egal("paleții: 8 + 8 + 4 cutii, 48 + 48 + 24 role", s.pePaleti.map((p) => [p.nr, p.din, p.cutii, p.bucati]), [[1, 3, 8, 48], [2, 3, 8, 48], [3, 3, 4, 24]]);
  s = AP.socoteste({ cantitate: 100, buc_pe_cutie: 6, cutii_pe_palet: 10 });
  egal("100 role, 6 pe cutie: 17 cutii (ultima neplină), 2 paleți; ultimul palet 7 cutii, 40 role", [s.cutii, s.paleti, s.pePaleti[1].cutii, s.pePaleti[1].bucati], [17, 2, 7, 40]);
  s = AP.socoteste({ cantitate: 120, buc_pe_cutie: 6, cutii_pe_palet: 8, paleti: 4 });
  egal("numărul de paleți scris de mână are întâietate; totalul rămâne 20 cutii, 120 role", [s.paleti, s.pePaleti.map((p) => p.cutii), s.pePaleti.reduce((t, p) => t + p.bucati, 0)], [4, [5, 5, 5, 5], 120]);
  s = AP.socoteste({ cantitate: 500, paleti: 2 });
  egal("fără cutii, doar paleți: marfa se împarte egal", s.pePaleti.map((p) => p.bucati), [250, 250]);
  egal("fără nimic scris nu iese niciun palet", AP.socoteste({ cantitate: 100 }).paleti, 0);

  console.log("\n── Producție ───────────────────────────────────────────────");
  r = await cer("post", `/productie/ambalare/${CP1}`, ADMIN, { body: { inapoi: `/productie/etape/${CP1}/1`, mod_ambalare: "cutii pe palet" } });
  bine("fără cutii și paleți: refuz, cu explicația", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ambalari_paleti WHERE comanda_productie_id = ${CP1}`)) === 0, unde(r));
  r = await cer("post", `/productie/ambalare/${CP1}`, ADMIN, { body: { inapoi: `/productie/etape/${CP1}/1`, mod_ambalare: "cutii pe palet", buc_pe_cutie: "6", cutii_pe_palet: "8" } });
  let a = q(`SELECT * FROM ambalari_paleti WHERE comanda_productie_id = ${CP1}`)[0];
  bine("salvată: înapoi pe etapă, cu 20 de cutii și 3 paleți, legată și de comanda de vânzare", unde(r).startsWith(`/productie/etape/${CP1}/1?ok=`) && a && AP.socoteste(a).cutii === 20 && AP.socoteste(a).paleti === 3 && a.paleti === null && Number(a.comanda_id) === K1 && a.client === "Amb Client SRL", unde(r) + JSON.stringify(a || null));
  r = await cer("post", `/productie/ambalare/${CP1}`, ADMIN, { body: { inapoi: "https://rau.ro", buc_pe_cutie: "6", cutii_pe_palet: "10" } });
  egal("a doua salvare o schimbă pe aceeași, nu face alta; adresa de întoarcere străină e ignorată", [Number(unul(`SELECT COUNT(*) FROM ambalari_paleti WHERE comanda_productie_id = ${CP1}`)), AP.socoteste(q(`SELECT * FROM ambalari_paleti WHERE comanda_productie_id = ${CP1}`)[0]).paleti, unde(r).startsWith(`/productie/${CP1}?ok=`)], [1, 2, true]);
  r = await cer("get", `/productie/ambalare/${a.id}/etichete`, ADMIN, { query: {} });
  bine("etichetele: câte una pe palet, cu „PALET 1 din 2”, clientul, comanda și format 100 × 150 mm", r.cod === 200 && (r.corp.match(/<section class="et"/g) || []).length === 2 && r.corp.includes("Amb Client SRL") && r.corp.includes("AMB-K1") && r.corp.includes("100mm 150mm") && /<b>1<\/b><span>din<\/span><b>2<\/b>/.test(r.corp), r.cod);
  r = await cer("get", `/productie/ambalare/${a.id}/etichete`, ADMIN, { query: { palet: "2" } });
  bine("retipărire: doar paletul ales", (r.corp.match(/<section class="et"/g) || []).length === 1 && /<b>2<\/b><span>din<\/span><b>2<\/b>/.test(r.corp));
  egal("tipăririle se numără", Number(unul(`SELECT tipariri FROM ambalari_paleti WHERE id = ${a.id}`)), 2);

  console.log("\n── Depozit ─────────────────────────────────────────────────");
  r = await cer("get", `/depozit/ambalare/comanda/${K1}`, ADMIN, { query: {} });
  bine("pagina comenzii: ambalarea din producție, de retipărit, și linia din stoc, de scris", r.cod === 200 && r.corp.includes(`data-ambalare-productie="${CP1}"`) && r.corp.includes(`/depozit/ambalare/${a.id}/etichete`) && r.corp.includes(`data-ambalare-linie="${LINIE}"`), r.cod);
  r = await cer("post", `/depozit/ambalare/linie/${LINIE}`, ADMIN, { body: { cantitate: "80", buc_pe_cutie: "4", cutii_pe_palet: "10" } });
  const al = q(`SELECT * FROM ambalari_paleti WHERE comanda_linie_id = ${LINIE}`)[0];
  bine("marfa din stoc: 80 din cele 200, 20 de cutii, 2 paleți", unde(r).startsWith(`/depozit/ambalare/comanda/${K1}?ok=`) && al && Number(al.cantitate) === 80 && AP.socoteste(al).cutii === 20 && AP.socoteste(al).paleti === 2, unde(r) + JSON.stringify(al || null));
  egal("comanda are acum două ambalări", (await AP.aleComenzii(K1)).length, 2);
  r = await cer("get", `/depozit/ambalare/${al.id}/etichete`, ADMIN, { query: { palet: ["1", "2"] } });
  bine("etichetele din depozit, pe paleții bifați", r.cod === 200 && (r.corp.match(/<section class="et"/g) || []).length === 2);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
