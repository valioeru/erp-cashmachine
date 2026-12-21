"use strict";
// Costul pe randul receptiei din productie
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

// ---- recepția din producție își primește costul pe rând ----
const RCP = require(path.join(RAD, "lib", "receptie-cost-productie.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const PA = 97641, PB = 97642, PC_ = 97643, PD = 97644;
const R1 = 97651, R2 = 97652, R3 = 97653;

function curata() {
  for (const s of [
    "DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'TSTRCP%')",
    "DELETE FROM ct_paleti WHERE cod LIKE 'TSTRCP%'",
    "DELETE FROM receptii_linii WHERE receptie_id BETWEEN 97651 AND 97659",
    "DELETE FROM receptii WHERE id BETWEEN 97651 AND 97659",
    "DELETE FROM produse WHERE id BETWEEN 97641 AND 97649",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
const linie = (rec, produs) => q("SELECT pret_unitar, pret_nota FROM receptii_linii WHERE receptie_id = ? AND produs_id = ?", [rec, produs]).map((l) => [l.pret_unitar == null ? null : Number(l.pret_unitar), l.pret_nota])[0];

(async () => {
  curata();

  console.log("\nCostul unui rând, fără bază de date:");
  const reper = new Map();
  const L = { produs_id: PA, um: "rola", um_produs: "rola", cost_reteta: 14, cost_reteta_lipsa: 0, pret_vanzare: 20 };
  const real = (o) => Object.assign({ unitar: 14.72, cost: 1766.4, cantitate: 120, faraPret: 0, loturi: [{}], gata: true, cp: { id: 5, numar: "CP-5", um: "rola", produs_id: PA } }, o || {});
  let c = RCP.costulRandului(L, real(), reper);
  bine("costul real al comenzii, cu sursa spusă", c.pret === 14.72 && /^calculat: costul real al comenzii de producție CP-5/.test(c.sursa), JSON.stringify(c));
  c = RCP.costulRandului(L, real({ gata: false }), reper);
  bine("comanda neîncheiată: se ia rețeta, nu costul umflat", c.pret === 14 && c.sursa === "calculat: costul din rețetă", JSON.stringify(c));
  // „Prețul de ce nu îl iei din rețetă" (Vali, 21.12.2026): rola și bucata sunt aceeași unitate; iar când rețeta nu se ia, se spune cu cifre de ce.
  c = RCP.costulRandului(Object.assign({}, L, { um: "buc" }), null, reper);
  bine("rețeta pe rolă, rândul pe bucăți: se ia costul din rețetă", c.pret === 14 && c.sursa === "calculat: costul din rețetă", JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { pret_vanzare: 0 }), null, reper, { propunere: true });
  bine("fără preț de vânzare: pe pagina recepției costul din rețetă vine ca propunere, cu „verifică-l”", c.pret === 14 && /^calculat: costul din rețetă \(produsul n-are încă preț de vânzare/.test(c.sursa), JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { um: "kg" }), null, reper);
  bine("rețeta pe rolă, rândul pe kg: rămâne altă unitate", !c.pret && /rețeta e pe rola, rândul pe kg/.test(c.motiv), JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { cost_reteta: 348.51, pret_vanzare: 0.42 }), null, reper);
  bine("rețeta pe lot: motivul spune costul din rețetă și prețul de vânzare", !c.pret && /rețeta dă 348,51 lei pe rola, iar produsul se vinde cu 0,42 lei \(rețetă scrisă pe lot\)/.test(c.motiv), JSON.stringify(c));
  c = RCP.costulRandului(L, real({ faraPret: 2 }), reper);
  egal("materia cu loturi fără preț: rețeta", c.pret, 14);
  c = RCP.costulRandului(L, real({ cp: { id: 5, numar: "CP-5", um: "kg", produs_id: PA } }), reper);
  egal("costul comenzii pe altă unitate: rețeta", c.sursa, "calculat: costul din rețetă");
  c = RCP.costulRandului(L, real({ unitar: 90 }), reper);
  egal("cost real de peste trei ori prețul de vânzare: rețeta", c.sursa, "calculat: costul din rețetă");
  c = RCP.costulRandului(L, null, reper);
  egal("fără comandă de producție: rețeta", [c.pret, c.sursa], [14, "calculat: costul din rețetă"]);
  c = RCP.costulRandului(Object.assign({}, L, { cost_reteta_lipsa: 1 }), null, reper);
  bine("rețetă cu componente fără preț: rămâne fără", !c.pret && /componente fără preț/.test(c.motiv), JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { cost_reteta: 5000 }), null, reper);
  bine("rețetă scrisă pe lot: rămâne fără", !c.pret && /nu stă în picioare/.test(c.motiv), JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { pret_vanzare: 0 }), null, reper);
  bine("rețetă fără preț de vânzare cu care s-o comparăm: rămâne fără", !c.pret, JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { pret_vanzare: 0 }), real(), reper);
  egal("costul real nu cere preț de vânzare", c.pret, 14.72);
  c = RCP.costulRandului(Object.assign({}, L, { um_produs: "kg" }), null, reper);
  bine("rețetă pe altă unitate: rămâne fără", !c.pret && /rețeta e pe kg/.test(c.motiv), JSON.stringify(c));
  c = RCP.costulRandului(Object.assign({}, L, { cost_reteta: 0 }), null, reper);
  bine("fără rețetă: rămâne fără, cu motiv", !c.pret && /n-are rețetă/.test(c.motiv), JSON.stringify(c));

  console.log("\nÎn bază:");
  ex(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ, cost_reteta, cost_reteta_lipsa, pret_vanzare) VALUES
      (${PA}, 'TSTRCPA', 'TSTRCP Folie stretch', 'rola', 1, 14, 0, 20),
      (${PB}, 'TSTRCPB', 'TSTRCP Fără rețetă', 'buc', 1, NULL, NULL, 5),
      (${PC_}, 'TSTRCPC', 'TSTRCP Preț de om', 'buc', 1, 2, 0, 4),
      (${PD}, 'TSTRCPD', 'TSTRCP Rețetă pe lot', 'buc', 1, 900, 0, 1)`);
  ex(`INSERT INTO receptii (id, numar, sursa, stare, partiala, data, finalizata_la) VALUES
      (${R1}, 'REC-RCP-1', 'productie', 'finalizata', 0, '2098-08-05', '2098-08-05 10:00:00'),
      (${R2}, 'REC-RCP-2', 'furnizor', 'finalizata', 0, '2098-08-05', '2098-08-05 10:00:00'),
      (${R3}, 'REC-RCP-3', 'productie', 'in_lucru', 0, '2098-08-05', NULL)`);
  ex(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, pret_unitar, pret_nota, stare) VALUES
      (${R1}, ${PA}, 120, 120, 'rola', NULL, NULL, 'primita'),
      (${R1}, ${PB}, 10, 10, 'buc', NULL, NULL, 'primita'),
      (${R1}, ${PC_}, 10, 10, 'buc', 3.3, NULL, 'primita'),
      (${R1}, ${PD}, 10, 10, 'buc', NULL, NULL, 'primita'),
      (${R2}, ${PA}, 5, 5, 'rola', NULL, NULL, 'primita'),
      (${R3}, ${PA}, 5, 5, 'rola', NULL, NULL, 'primita')`);
  ex(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, pret_sursa, receptie_id) VALUES
      ('TSTRCP-1', ${PA}, 'TSTRCP Folie stretch', 60, 60, 'rola', '2098-08-05', 'L1', 9.99, 'estimat: rata de cost a firmei', ${R1}),
      ('TSTRCP-2', ${PA}, 'TSTRCP Folie stretch', 60, 60, 'rola', '2098-08-05', 'L2', 11, 'scris de mână la intrare', ${R1}),
      ('TSTRCP-3', ${PB}, 'TSTRCP Fără rețetă', 10, 10, 'buc', '2098-08-05', 'L3', 3.6, 'estimat: rata de cost a firmei', ${R1})`);

  let r = await RCP.completeaza(R1);
  egal("două rânduri rămân fără, unul primește costul", [r.scrise, r.ramase.length], [1, 2]);
  egal("rândul cu rețetă bună are costul din rețetă", linie(R1, PA), [14, "calculat: costul din rețetă"]);
  egal("rândul fără rețetă rămâne fără preț, cu motivul scris", linie(R1, PB), [null, "fără cost: produsul n-are rețetă cu cost"]);
  bine("rândul cu rețetă pe lot rămâne fără preț, cu motivul scris", linie(R1, PD)[0] === null && /^fără cost: costul din rețetă nu stă în picioare/.test(linie(R1, PD)[1]), JSON.stringify(linie(R1, PD)));
  egal("prețul scris de om nu se atinge", linie(R1, PC_), [3.3, null]);
  egal("paletul cu estimare ia costul; cel scris de mână și cel al altui produs rămân", q("SELECT cod, pret_unitar, pret_sursa FROM ct_paleti WHERE cod LIKE 'TSTRCP%' ORDER BY cod").map((p) => [p.cod, Number(p.pret_unitar), p.pret_sursa]), [["TSTRCP-1", 14, "calculat: costul din rețetă"], ["TSTRCP-2", 11, "scris de mână la intrare"], ["TSTRCP-3", 3.6, "estimat: rata de cost a firmei"]]);
  r = await RCP.completeaza(R1);
  egal("a doua oară nu mai scrie nimic", r.scrise, 0);
  egal("recepția de la furnizor nu se atinge", [(await RCP.completeaza(R2)).scrise, linie(R2, PA)], [0, [null, null]]);
  egal("nici cea nefinalizată", [(await RCP.completeaza(R3)).scrise, linie(R3, PA)], [0, [null, null]]);
  // Propunerea de pe pagina recepției nefinalizate (Vali, 21.12.2026): se calculează, nu se scrie.
  ex(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, pret_unitar, pret_nota, stare) VALUES (${R3}, ${PD}, 5, NULL, 'buc', NULL, NULL, 'asteptata')`);
  const pr = await RCP.propune(R3);
  const idA = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${R3} AND produs_id = ${PA}`));
  const idD = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${R3} AND produs_id = ${PD}`));
  egal("recepția nefinalizată: rândul cu rețetă bună are costul propus", [pr.get(idA).pret, pr.get(idA).sursa], [14, "calculat: costul din rețetă"]);
  bine("…rândul încă neprimit, cu rețetă pe lot, are motivul", !pr.get(idD).pret && /nu stă în picioare/.test(pr.get(idD).motiv), JSON.stringify(pr.get(idD)));
  egal("…și nimic nu s-a scris pe rânduri", [linie(R3, PA), linie(R3, PD)], [[null, null], [null, null]]);
  egal("recepția finalizată și cea de la furnizor n-au propuneri", [(await RCP.propune(R1)).size, (await RCP.propune(R2)).size], [0, 0]);
  // Rețeta se schimbă după intrare: costul de pe rând rămâne cel de la intrare.
  ex(`UPDATE produse SET cost_reteta = 15 WHERE id = ${PA}`);
  const t = await RCP.completeazaToate("2098-08-01");
  egal("costul din rețetă nu se plimbă după rețeta de azi", [t.scrise, linie(R1, PA)[0]], [0, 14]);
  // Apare rețetă pentru produsul care n-avea: rândul lui se completează la trecerea în lot.
  ex(`UPDATE produse SET cost_reteta = 3, cost_reteta_lipsa = 0 WHERE id = ${PB}`);
  const t2 = await RCP.completeazaToate("2098-08-01");
  egal("rândul rămas fără preț se completează când apare rețeta", [t2.scrise, linie(R1, PB)], [1, [3, "calculat: costul din rețetă"]]);
  egal("și paletul lui, care avea doar o estimare", Number(unul("SELECT pret_unitar FROM ct_paleti WHERE cod = 'TSTRCP-3'")), 3);

  curata();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
