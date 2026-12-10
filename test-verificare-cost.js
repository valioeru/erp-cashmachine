"use strict";
// Procurement: verificare cost de achiziție (Vali, 10.12.2026; lib/verificare-cost.js).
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
for (const m of ["verificare-cost"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const VC = require(path.join(RAD, "lib", "verificare-cost.js"));
const ADMIN = { id: 99501, nume: "Vc Admin", rol: "admin" };
const FURN = 99511, ALTF = 99512, P1 = 99521, P2 = 99522, P3 = 99523, CF1 = 99531, CF2 = 99532, R1 = 99541, F1 = 99551, F2 = 99552, F3 = 99553;
const zi = (k) => new Date(Date.now() - k * 86400000).toISOString().slice(0, 10);
function curata() {
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'VCT-%'`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM facturi WHERE id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM receptii_linii WHERE receptie_id = ${R1}`);
  q(`DELETE FROM receptii WHERE id = ${R1}`);
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (${CF1},${CF2})`);
  q(`DELETE FROM comenzi_furnizor WHERE id IN (${CF1},${CF2})`);
  q(`DELETE FROM produse WHERE id IN (${P1},${P2},${P3})`);
  q(`DELETE FROM parteneri WHERE id IN (${FURN},${ALTF})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}

(async () => {
  console.log("\n── Socoteala ───────────────────────────────────────────────");
  egal("media ponderată cu cantitatea", VC.medie([{ pret: 10, cantitate: 100 }, { pret: 12, cantitate: 300 }, { pret: 0, cantitate: 50 }]), 11.5);
  egal("fără niciun preț: nimic", VC.medie([{ pret: null, cantitate: 5 }]), null);
  egal("diferența: +5% e roșu, +0,5% nu, fără preț găsit nu se compară", [VC.diferenta(10, 10.5).rosu, VC.diferenta(10, 10.05).rosu, VC.diferenta(10, null), VC.diferenta(10, 9).pct], [true, false, null, -10]);
  const L = { id: 1, furnizor_id: 7, produs_id: 3, data: "2026-10-01", moneda: "RON", curs: 1, cantitate: 1000, pret_unitar: 10 };
  const FA = [
    { factura_id: 1, partener_id: 7, produs_id: 3, data_emiterii: "2026-10-20", cantitate: 1000, pret: 10.8, moneda: "RON" },
    { factura_id: 2, partener_id: 7, produs_id: 3, data_emiterii: "2026-09-20", cantitate: 1000, pret: 99, moneda: "RON" },
    { factura_id: 3, partener_id: 8, produs_id: 3, data_emiterii: "2026-10-20", cantitate: 1000, pret: 99, moneda: "RON" },
    { factura_id: 4, partener_id: 7, produs_id: 3, data_emiterii: "2027-06-01", cantitate: 1000, pret: 99, moneda: "RON" },
  ];
  egal("factura potrivită: același furnizor și produs, după comandă, în 120 de zile", VC.facturilePotrivite(L, FA).map((f) => f.factura_id), [1]);
  let r = VC.rand(L, [{ comanda_furnizor_linie_id: 1, receptie_id: 5, cantitate: 1000, pret: 10 }], [{ comanda_furnizor_linie_id: 1, cantitate: 1000, pret: 10 }], FA);
  egal("recepția la fel, factura cu 8% mai scumpă: roșu, 800 lei în plus", [r.stare, r.dRec.rosu, r.dFac.rosu, r.dFac.pct, r.valoareDiferenta], ["diferenta", false, true, 8, 800]);
  r = VC.rand(L, [], [], []);
  egal("fără recepție și fără factură: nimic de comparat", [r.stare, r.verificat], ["neverificat", false]);
  r = VC.rand(Object.assign({}, L, { moneda: "EUR", curs: 5, pret_unitar: 2 }), [{ comanda_furnizor_linie_id: 1, cantitate: 1000, pret: 10 }], [], [{ factura_id: 9, partener_id: 7, produs_id: 3, data_emiterii: "2026-10-05", cantitate: 1000, pret: 2.2, moneda: "EUR" }]);
  egal("comandă și factură în euro: se compară în euro; diferența în lei la cursul comenzii", [r.comandatLei, r.dRec.rosu, r.facturaMoneda, r.dFac.pct, r.valoareDiferenta], [10, false, "EUR", 10, 1000]);
  r = VC.rand(Object.assign({}, L, { moneda: "EUR", curs: null }), [{ comanda_furnizor_linie_id: 1, cantitate: 1, pret: 50 }], [], []);
  egal("comandă în valută fără curs: nu se compară în lei", r.stare, "fara_curs");

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'vc@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${FURN}, 'Vc Furnizor SRL', 'furnizor', 'RO99511'), (${ALTF}, 'Vc Alt Furnizor SRL', 'furnizor', 'RO99512')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${P1}, 'VC-1', 'Vc granulă', 'kg'), (${P2}, 'VC-2', 'Vc carton', 'buc'), (${P3}, 'VC-3', 'Vc bandă', 'buc')`);
  q(`INSERT INTO comenzi_furnizor (id, numar, furnizor_id, data, status, moneda) VALUES (${CF1}, 'CF-VC-1', ${FURN}, '${zi(30)}', 'trimisa', 'RON'), (${CF2}, 'CF-VC-2', ${FURN}, '${zi(400)}', 'trimisa', 'RON')`);
  q(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar) VALUES (${CF1}, ${P1}, 'Vc granulă', 1000, 'kg', 5), (${CF1}, ${P2}, 'Vc carton', 200, 'buc', 3), (${CF1}, ${P3}, 'Vc bandă', 50, 'buc', 8), (${CF2}, ${P1}, 'Vc granulă veche', 10, 'kg', 4)`);
  const [LA, LB, LC] = q(`SELECT id FROM comenzi_furnizor_linii WHERE comanda_id = ${CF1} ORDER BY id`).map((x) => Number(x.id));
  q(`INSERT INTO receptii (id, numar, sursa, stare, data, partener_id, comanda_furnizor_id) VALUES (${R1}, 'REC-VC-1', 'furnizor', 'finalizata', '${zi(20)}', ${FURN}, ${CF1})`);
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, cantitate_primita, um, pret_unitar, stare, comanda_furnizor_linie_id) VALUES (${R1}, ${P1}, 'Vc granulă', 1000, 1000, 'kg', 5, 'primita', ${LA}), (${R1}, ${P2}, 'Vc carton', 200, 200, 'buc', 3, 'primita', ${LB})`);
  const RLA = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${R1} AND produs_id = ${P1}`));
  q(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, pret_unitar, receptie_id, receptie_linie_id) VALUES ('VCT-1', ${P1}, 'Vc granulă', 1000, 1000, 'kg', '${zi(20)}', 5, ${R1}, ${RLA})`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status) VALUES (${F1}, 'VCF', 991, ${FURN}, 'achizitie', '${zi(18)}', 'emisa'), (${F2}, 'VCF', 992, ${FURN}, 'achizitie', '${zi(18)}', 'emisa'), (${F3}, 'VCF', 993, ${ALTF}, 'achizitie', '${zi(18)}', 'emisa')`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar) VALUES (${F1}, ${P1}, 'Vc granulă', 1000, 5.6), (${F2}, ${P2}, 'Vc carton', 200, 3), (${F3}, ${P3}, 'Vc bandă', 50, 20)`);
  const MVC = require(path.join(RAD, "modules", "verificare-cost.js"));
  const toate = (await MVC.citeste({ deLa: zi(183), cauta: "Vc " })).filter((x) => Number(x.linie.comanda_id) === CF1);
  egal("granula: factură cu 12% peste comandă → diferență, +600 lei; cartonul la fel; banda fără nimic (factura e a altui furnizor)", toate.map((x) => [x.linie.denumire, x.stare, x.valoareDiferenta]), [["Vc granulă", "diferenta", 600], ["Vc carton", "ok", 0], ["Vc bandă", "neverificat", 0]]);
  bine("comanda mai veche de perioada aleasă nu intră", !(await MVC.citeste({ deLa: zi(183), cauta: "Vc " })).some((x) => Number(x.linie.comanda_id) === CF2));
  let p = await cer("get", "/procurement/verificare-cost", ADMIN, { query: { q: "Vc " } });
  bine("pagina, implicit doar diferențele: granula cu roșu, fără carton", p.cod === 200 && p.corp.includes("Vc granulă") && !p.corp.includes("Vc carton") && p.corp.includes('data-vc-stare="diferenta"') && p.corp.includes("+600,00 lei") && /data-vc-diferente>1</.test(p.corp), p.cod);
  p = await cer("get", "/procurement/verificare-cost", ADMIN, { query: { q: "Vc ", arata: "toate" } });
  bine("„toate liniile”: și cartonul („la fel”), și banda („nimic de comparat”), cu linkuri la recepție și factură", p.corp.includes("Vc carton") && p.corp.includes("la fel") && p.corp.includes("nimic de comparat") && p.corp.includes(`/depozit/receptie/${R1}`) && p.corp.includes(`/facturi/${F1}`), p.cod);
  p = await cer("get", "/procurement/verificare-cost", ADMIN, { query: { q: "zzz-nimic" } });
  bine("fără rezultate: mesaj, nu eroare", p.cod === 200 && p.corp.includes("data-vc-nimic"));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
