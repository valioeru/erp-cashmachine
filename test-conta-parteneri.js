"use strict";
// Analiticul partenerului pe notele de pe 4111 / 401 / 408 și lista partenerilor de adăugat în SmartBill Conta (Vali, 15.12.2026).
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

// ---- analiticul partenerului pe notele de pe 4111 / 401 / 408 ----
const CP = require(path.join(RAD, "lib", "conta-parteneri.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const PA = 97931, PB = 97932, PC = 97933, PD = 97934, PE = 97935;
const CIF_F = "97900001";
let F = 0;

function curata() {
  for (const s of [
    "DELETE FROM note_contabile WHERE document LIKE 'TSTCP%'",
    "DELETE FROM conta_conturi WHERE firma_cif IN ('97900001', '97900002')",
    "DELETE FROM parteneri WHERE id BETWEEN 97931 AND 97939",
    "DELETE FROM firme WHERE cui IN ('97900001', '97900002')",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
const nota = (doc) => q("SELECT cont_debit, cont_credit, stare, explicatie FROM note_contabile WHERE document = ?", [doc]).map((n) => [n.cont_debit, n.cont_credit, n.stare])[0];

(async () => {
  curata();
  ex(`INSERT INTO firme (nume, cui, in_grup, implicita) VALUES ('Firma CP Test SRL', '${CIF_F}', 1, 0), ('Alta Firmă CP Test SRL', '97900002', 1, 0)`);
  F = Number(unul("SELECT id FROM firme WHERE cui = ?", [CIF_F]));
  const F2 = Number(unul("SELECT id FROM firme WHERE cui = '97900002'"));
  ex(`INSERT INTO parteneri (id, nume, cui, tip) VALUES
      (${PA}, 'ITALFOOD TEST SRL', 'RO97931', 'client'),
      (${PB}, 'Humanitas Test S.R.L.', NULL, 'furnizor'),
      (${PC}, 'PARTENER NOU TEST SRL', 'RO97933', 'client'),
      (${PD}, 'FĂRĂ CUI TEST', NULL, 'furnizor'),
      (${PE}, 'DUBLU TEST SRL', NULL, 'furnizor')`);
  ex(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif) VALUES
      ('${CIF_F}', '4111', 'Clienti', 1, NULL), ('${CIF_F}', '401', 'Furnizori', 1, NULL),
      ('${CIF_F}', '4111.07001', 'ITALFOOD TEST SRL', 0, '97931'),
      ('${CIF_F}', '401.07001', 'ITALFOOD TEST SRL', 0, '97931'),
      ('${CIF_F}', '401.07002', 'HUMANITAS TEST SRL', 0, NULL),
      ('${CIF_F}', '408.07002', 'HUMANITAS TEST SRL', 0, NULL),
      ('${CIF_F}', '401.07003', 'DUBLU TEST SRL', 0, NULL),
      ('${CIF_F}', '401.07004', 'Dublu Test S.R.L.', 0, NULL),
      ('97900002', '4111.09999', 'ITALFOOD TEST SRL', 0, '97931')`);
  const n = (doc, firma, partener, d, c, stare) => `(${firma}, '2026-12-10', 'factura_emisa', 'manual', 0, 'm', '${doc}', '${d}', '${c}', 100, 'x — furnizorul n-are analitic în SmartBill Conta', ${partener}, '${stare}')`;
  ex(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare) VALUES
      ${n("TSTCP-1", F, PA, "4111", "7015", "propusa")},
      ${n("TSTCP-2", F, PA, "5121.X", "4111", "validata")},
      ${n("TSTCP-3", F, PB, "473", "401", "validata")},
      ${n("TSTCP-4", F, PB, "371", "408", "modificata")},
      ${n("TSTCP-5", F, PC, "4111", "7015", "propusa")},
      ${n("TSTCP-6", F, PD, "473", "401", "propusa")},
      ${n("TSTCP-7", F, PE, "473", "401", "propusa")},
      ${n("TSTCP-8", F2, PA, "4111", "7015", "propusa")},
      ${n("TSTCP-9", F, PA, "4111.07001", "7015", "validata")}`);
  ex(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare) VALUES (${F}, '2026-11-20', 'factura_emisa', 'manual', 0, 'm', 'TSTCP-VECHE', '4111', '7015', 100, 'x', ${PA}, 'propusa')`);

  console.log("\nAnaliticul pe note:");
  const r = await CP.completeazaAnalitice(F);
  egal("câte note și-au luat analiticul", r.completate, 4);
  egal("după CUI, pe debit", nota("TSTCP-1"), ["4111.07001", "7015", "propusa"]);
  egal("după CUI, pe credit, și pe nota validată (starea rămâne)", nota("TSTCP-2"), ["5121.X", "4111.07001", "validata"]);
  egal("fără CUI pe fișă: după numele întreg (S.R.L. = SRL)", nota("TSTCP-3"), ["473", "401.07002", "validata"]);
  egal("și pe 408", nota("TSTCP-4"), ["371", "408.07002", "modificata"]);
  egal("partenerul fără analitic rămâne pe sintetic", nota("TSTCP-5"), ["4111", "7015", "propusa"]);
  egal("același nume pe două analitice: nu se ghicește", nota("TSTCP-7"), ["473", "401", "propusa"]);
  egal("analiticul altei firme nu se ia", [nota("TSTCP-8"), (await CP.completeazaAnalitice(F2)).completate, nota("TSTCP-8")], [["4111", "7015", "propusa"], 1, ["4111.09999", "7015", "propusa"]]);
  egal("nota dinainte de decembrie 2026 nu se atinge", nota("TSTCP-VECHE"), ["4111", "7015", "propusa"]);
  egal("explicația nu mai spune că furnizorul n-are analitic", unul("SELECT explicatie FROM note_contabile WHERE document = 'TSTCP-3'"), "x");
  egal("a doua oară nu mai e nimic de făcut", (await CP.completeazaAnalitice(F)).completate, 0);

  console.log("\nParteneri de adăugat în Conta:");
  const lista = await CP.faraAnalitic(F);
  egal("cei cu note pe sintetic și fără analitic, cu CUI-ul lor", lista.map((p) => [p.partener_id, p.nume, p.cu_cui, p.conturi, p.note]).sort((a, b) => a[0] - b[0]), [[PC, "PARTENER NOU TEST SRL", true, ["4111"], 1], [PD, "FĂRĂ CUI TEST", false, ["401"], 1], [PE, "DUBLU TEST SRL", false, ["401"], 1]]);
  // Partenerul a fost adăugat în Conta: planul vine cu analiticul lui.
  ex(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif) VALUES ('${CIF_F}', '4111.07005', 'PARTENER NOU TEST SRL', 0, '97933')`);
  egal("după adăugare, nota își ia analiticul și partenerul iese din listă", [(await CP.completeazaAnalitice(F)).completate, nota("TSTCP-5"), (await CP.faraAnalitic(F)).map((p) => p.partener_id).sort()], [1, ["4111.07005", "7015", "propusa"], [PD, PE]]);

  curata();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
