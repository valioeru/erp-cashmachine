"use strict";
// Rândurile pe produse ale facturilor de la furnizori, citite din pagina documentului din SmartBill (Vali, 15.12.2026).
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

// ---- rândurile pe produse ale facturilor de la furnizori ----
const FL = require(path.join(RAD, "lib", "facturi-furnizori-linii.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const FZ = 97731, FZ2 = 97732;
const ANTET = ["Furnizor", "CIF", "Document", "Data", "Scadenta", "Valoare fara TVA", "TVA", "Total", "Moneda", "Total RON", "Status"];
let FIRMA = 0;

function curata() {
  for (const s of [
    "DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (97731, 97732))",
    "DELETE FROM facturi WHERE partener_id IN (97731, 97732)",
    "DELETE FROM parteneri WHERE id IN (97731, 97732)",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
function factura(doc, partener, net, cota, denumire) {
  ex(`INSERT INTO facturi (serie, numar, partener_id, directie, status, data_emiterii, firma_id, sursa_import, document_extern) VALUES ('', NULL, ${partener}, 'achizitie', 'emisa', '2098-09-11', ${FIRMA}, 'smartbill', '${doc}')`);
  const id = Number(unul("SELECT MAX(id) FROM facturi WHERE partener_id = ? AND document_extern = ?", [partener, doc]));
  ex(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, '${denumire || `Conform document ${doc} (import SmartBill, fără detaliu pe produse)`}', 1, ${net}, ${cota})`);
  return id;
}
const rand = (furnizor, cif, doc, linii) => ({ antet: ANTET, celule: [furnizor, cif, doc, "11/09/2098", "", "", "", "", "RON", "", ""], firma: "x", linii });
const liniiF = (id) => q("SELECT denumire, cantitate, pret_unitar, cota_tva FROM facturi_linii WHERE factura_id = ? ORDER BY id", [id]).map((l) => [l.denumire, Number(l.cantitate), Number(l.pret_unitar), Number(l.cota_tva)]);

(async () => {
  curata();
  console.log("\nPregătirea rândurilor, fără bază de date:");
  let p = FL.pregateste([{ denumire: "Tariful pentru servicii de transport", cantitate: "1.0000", net: "58.60", tva: "12.31" }]);
  egal("cota se rotunjește la 21 când TVA-ul rămâne la ban", p.map((l) => [l.cantitate, l.pret_unitar, l.cota_tva]), [[1, 58.6, 21]]);
  p = FL.pregateste([{ denumire: "Marfă", cantitate: "3", net: "100.00", tva: "20.50" }]);
  egal("cotă neobișnuită: rămâne TVA / net, ca TVA-ul să fie cel din SmartBill", p[0].cota_tva, 20.5);
  p = FL.pregateste([{ denumire: "Folie", cantitate: "250", net: "1000", tva: "210" }, { denumire: "Discount", cantitate: "1", net: "-50", tva: "-10.5" }, { denumire: "", cantitate: 1, net: 5, tva: 1 }, { denumire: "Gol", cantitate: 1, net: 0, tva: 0 }]);
  egal("discountul rămâne cu minus; rândurile fără nume sau fără valoare cad", p.map((l) => [l.denumire, l.cantitate, l.pret_unitar, l.cota_tva]), [["Folie", 250, 4, 21], ["Discount", 1, -50, 21]]);
  egal("cantitate lipsă: 1", FL.pregateste([{ denumire: "Serviciu", net: 10, tva: 0 }])[0].cantitate, 1);
  bine("rândul generic e recunoscut, pe ambele drumuri de import", FL.GENERIC.test("Conform document Fact X1 (import SmartBill, fără detaliu pe produse)") && FL.GENERIC.test("Conform document WHA1114 (punte SmartBill, fără detaliu pe produse)") && !FL.GENERIC.test("Roata tracțiune"));

  console.log("\nÎn bază:");
  FIRMA = Number(unul("SELECT id FROM firme ORDER BY id LIMIT 1"));
  ex(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${FZ}, 'COPATRANS TEST SRL', 'RO97731', 'furnizor'), (${FZ2}, 'ALT FURNIZOR TEST SRL', 'RO97732', 'furnizor')`);
  const f1 = factura("Fact TSTFZL-03-2098-0001", FZ, 58.6, 21.0068);
  const f2 = factura("Fact TSTFZL-2", FZ, 1000, 21);
  const f3 = factura("Fact TSTFZL-3", FZ, 300, 21, "Roată scrisă de om");
  const f4 = factura("Fact TSTFZL-4", FZ, 500, 21);
  const f5 = factura("Fact TSTFZL-5", FZ2, 80, 21);
  const r = await FL.aplica([
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-03-2098-0001", [{ denumire: "Tariful pentru servicii de transport", cantitate: "1.0000", net: "58.60", tva: "12.31" }]),
    rand("COPATRANS TEST SRL", "97731", "Fact TSTFZL-2", [{ denumire: "Folie stretch", cantitate: "250", net: "750", tva: "157.5" }, { denumire: "Paleți", cantitate: "10", net: "250", tva: "52.5" }]),
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-3", [{ denumire: "Roată", cantitate: "1", net: "300", tva: "63" }]),
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-4", [{ denumire: "În valută", cantitate: "1", net: "100", tva: "21" }]),
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-5", [{ denumire: "Al altui furnizor", cantitate: "1", net: "80", tva: "16.8" }]),
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-99", [{ denumire: "Nu e în ERP", cantitate: "1", net: "10", tva: "2.1" }]),
    rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-2", undefined),
  ], FIRMA);
  egal("rezumatul lotului", [r.documente_cu_linii, r.facturi_completate, r.linii_scrise, r.aveau_deja_detaliu, r.alta_suma, r.negasite], [6, 2, 3, 1, 1, 2]);
  egal("un rând: denumirea din document, cota curată", liniiF(f1), [["Tariful pentru servicii de transport", 1, 58.6, 21]]);
  egal("două rânduri în locul celui generic", liniiF(f2), [["Folie stretch", 250, 3, 21], ["Paleți", 10, 25, 21]]);
  egal("factura cu rând scris de om nu se atinge", liniiF(f3), [["Roată scrisă de om", 1, 300, 21]]);
  bine("altă sumă: rămâne rândul generic și se spune", liniiF(f4).length === 1 && FL.GENERIC.test(liniiF(f4)[0][0]) && r.de_vazut.some((x) => /TSTFZL-4/.test(x)), JSON.stringify(r.de_vazut));
  bine("factura altui furnizor cu același număr nu se atinge", FL.GENERIC.test(liniiF(f5)[0][0]));
  const r2 = await FL.aplica([rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-2", [{ denumire: "Altceva", cantitate: "1", net: "1000", tva: "210" }])], FIRMA);
  egal("a doua sincronizare nu mai schimbă nimic", [r2.facturi_completate, r2.aveau_deja_detaliu, liniiF(f2).length], [0, 1, 2]);
  const alta = await FL.aplica([rand("COPATRANS TEST SRL", "RO97731", "Fact TSTFZL-4", [{ denumire: "X", cantitate: "1", net: "500", tva: "105" }])], FIRMA + 9999);
  egal("pe altă firmă nu se găsește nimic", [alta.facturi_completate, alta.negasite], [0, 1]);

  curata();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
