"use strict";
// Pretul de intrare al produsului: stoc, apoi comanda la furnizor, apoi ultima intrare, apoi fisa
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
for (const m of ["anunturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- prețul de intrare al produsului: stoc → comanda la furnizor → ultima intrare ----
const COST = require(path.join(RAD, "lib", "cost.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const PA = 97901, PB = 97902, FZ = 97911, CF = 97921, CF2 = 97922;
function curata() {
  ex(`DELETE FROM ct_palet_linii WHERE produs_id IN (${PA}, ${PB})`);
  ex(`DELETE FROM ct_paleti WHERE cod LIKE 'TSTPC-%'`);
  ex(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (${CF}, ${CF2})`);
  ex(`DELETE FROM comenzi_furnizor WHERE id IN (${CF}, ${CF2})`);
  ex(`DELETE FROM produse WHERE id IN (${PA}, ${PB})`);
  ex(`DELETE FROM parteneri WHERE id = ${FZ}`);
}
const pret = (id) => { const x = q("SELECT pret_intrare, pret_intrare_sursa FROM produse WHERE id = ?", [id])[0]; return [x.pret_intrare == null ? null : Math.round(Number(x.pret_intrare) * 100) / 100, x.pret_intrare_sursa]; };
function palet(cod, prod, cant, p, iesit) {
  ex(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, data_intrare, data_iesire, pret_unitar) VALUES ('${cod}', ${prod}, ${cant}, 'kg', '2098-03-01', ${iesit ? "'2098-03-05'" : "NULL"}, ${p})`);
  ex(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, pret_unitar, pret_sursa) SELECT id, ${prod}, ${cant}, 'kg', ${p}, 'prețul din recepție' FROM ct_paleti WHERE cod = '${cod}'`);
}

(async () => {
  curata();
  ex(`INSERT INTO parteneri (id, nume, tip) VALUES (${FZ}, 'FURNIZOR PC TEST SRL', 'furnizor')`);
  ex(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${PA}, 'TSTPCA', 'TSTPC Jumbo', 'kg', 1), (${PB}, 'TSTPCB', 'TSTPC Tub', 'buc', 1)`);
  ex(`INSERT INTO comenzi_furnizor (id, numar, furnizor_id, data, status, moneda, curs) VALUES (${CF}, 'TSTPC-CF-1', ${FZ}, '2098-04-01', 'trimisa', 'EUR', 5), (${CF2}, 'TSTPC-CF-2', ${FZ}, '2098-04-02', 'ciorna', 'RON', NULL)`);
  ex(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar, cantitate_primita) VALUES (${CF}, ${PA}, 'TSTPC Jumbo', 1000, 'kg', 2, 0), (${CF2}, ${PB}, 'TSTPC Tub', 500, 'buc', 0.9, 0)`);

  console.log("\nPrețul de intrare al produsului:");
  await COST.recalculeazaIntrari();
  egal("fără stoc și fără intrări, dar comandat: prețul comenzii, în lei la cursul ei", pret(PA), [10, "comanda la furnizor TSTPC-CF-1, 01.04.2098 (marfa nu e pe stoc)"]);
  egal("și comanda ciornă dă prețul, cu mențiunea că e ciornă", pret(PB), [0.9, "comanda la furnizor TSTPC-CF-2, 02.04.2098, ciornă (marfa nu e pe stoc)"]);
  // Comanda plecată are întâietate față de ciornă, chiar dacă ciorna e mai nouă.
  ex(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar, cantitate_primita) VALUES (${CF2}, ${PA}, 'TSTPC Jumbo', 10, 'kg', 99, 0)`);
  await COST.recalculeazaIntrari();
  egal("comanda trimisă bate ciorna", pret(PA)[0], 10);
  ex(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id = ${CF2} AND produs_id = ${PA}`);
  // Fără stoc, comandă sau intrare: prețul de achiziție de pe fișă.
  ex(`UPDATE comenzi_furnizor_linii SET cantitate_primita = cantitate WHERE comanda_id = ${CF2}`);
  ex(`UPDATE produse SET pret_achizitie = 1.1 WHERE id = ${PB}`);
  await COST.recalculeazaIntrari();
  egal("nimic altceva: prețul de achiziție de pe fișa produsului", pret(PB), [1.1, "prețul de achiziție de pe fișa produsului (fără stoc, comandă sau intrare)"]);
  ex(`UPDATE produse SET pret_achizitie = NULL WHERE id = ${PB}`);
  ex(`UPDATE comenzi_furnizor_linii SET cantitate_primita = 0 WHERE comanda_id = ${CF2}`);
  await COST.recalculeazaIntrari();
  palet("TSTPC-1", PA, 400, 7, true);
  await COST.recalculeazaIntrari();
  egal("palet plecat, marfă comandată: tot prețul comenzii", pret(PA)[0], 10);
  palet("TSTPC-2", PA, 300, 8, false);
  await COST.recalculeazaIntrari();
  egal("cu marfă pe stoc: FIFO, lotul care urmează din depozit", pret(PA), [8, "FIFO: lotul care urmează din depozit — paletul TSTPC-2, intrat 01.03.2098"]);
  ex(`UPDATE ct_paleti SET data_iesire = '2098-03-09' WHERE cod = 'TSTPC-2'`);
  ex(`UPDATE comenzi_furnizor_linii SET cantitate_primita = 1000 WHERE comanda_id = ${CF}`);
  await COST.recalculeazaIntrari();
  bine("fără stoc și fără nimic de venit: ultima intrare", pret(PA)[0] !== 10 && /^ultima intrare în depozit: paletul TSTPC-/.test(pret(PA)[1]), JSON.stringify(pret(PA)));
  ex(`UPDATE comenzi_furnizor SET status = 'confirmata' WHERE id = ${CF2}`);
  await COST.recalculeazaIntrari();
  egal("comanda confirmată dă prețul produsului fără nicio intrare", pret(PB), [0.9, "comanda la furnizor TSTPC-CF-2, 02.04.2098 (marfa nu e pe stoc)"]);

  curata();
  await COST.recalculeazaIntrari();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
