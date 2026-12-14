"use strict";
// Fișa de lot se completează singură din ce e ales pe comandă (Vali, 14.12.2026).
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
for (const m of ["productie", "ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const FLC = require(path.join(RAD, "lib", "fisa-lot-completari.js"));
const DEP = { id: 99852, nume: "Fl Depozit", rol: "depozit" };
const PCL = 99861, FZ = 99862, MP = 99871, CP = 99881, REC = 99891;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'FLT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM ambalari_paleti WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM receptii WHERE id = ${REC}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
  q(`DELETE FROM produse WHERE id = ${MP}`);
  q(`DELETE FROM parteneri WHERE id IN (${PCL}, ${FZ})`);
  q(`DELETE FROM utilizatori WHERE id = ${DEP.id}`);
}
const pal = (cod, c, zi, lot, rec) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, furnizor_id, receptie_id) VALUES ('${cod}', ${MP}, 'Fl jumbo', ${c}, ${c}, 'kg', '${zi}', ${lot ? "'" + lot + "'" : "NULL"}, 4, ${FZ}, ${rec || "NULL"}) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${MP}, 'Fl jumbo', ${c}, 'kg', ${lot ? "'" + lot + "'" : "NULL"}, 4)`);
  return id;
};

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${DEP.id}, '${DEP.nume}', 'fl${DEP.id}@test.ro', 'x', 'y', 'depozit', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Fl Client SRL', 'client', 'RO99861'), (${FZ}, 'Fl Furnizor SRL', 'furnizor', 'RO99862')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${MP}, 'FL-MP', 'Fl jumbo', 'kg')`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, partiala, partener_id, document_extern) VALUES (${REC}, 'REC-FL-1', 'furnizor', 'finalizata', 0, ${FZ}, 'AVZ 7781')`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, status, data_initiere, trimisa_productie_la, materie_produs_id, materie_cantitate) VALUES (${CP}, 'FL-CP', 'Fl folie', '60', 'rola', ${PCL}, 'in_productie', '2026-12-14', '2026-12-14 08:00:00', ${MP}, '700 kg')`);
  const A = pal("FLT-A", 500, "2026-10-01", "LOT-A", REC);
  pal("FLT-B", 300, "2026-11-01", "LOT-B", REC);
  pal("FLT-C", 300, "2026-12-01", "LOT-C", null);
  const cp = () => q(`SELECT c.*, p.nume AS partener_nume FROM comenzi_productie c LEFT JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ${CP}`)[0];
  const materii = () => require(path.join(RAD, "lib", "furnizor-comanda.js")).materiileComenzii(cp());
  const val = (r, n) => (r.completari.find((x) => x.denumire === n) || {}).valoare;

  console.log("\n── Cantitatea scrisă ───────────────────────────────────────");
  egal("„700 kg”, „1.200,5”, „120” sunt cantități; „70%” și textul nu", [FLC.cantitateNumar("700 kg"), FLC.cantitateNumar("1.200,5"), FLC.cantitateNumar("120"), FLC.cantitateNumar("70%"), FLC.cantitateNumar("cât trebuie")], [700, 1200.5, 120, 0, 0]);

  console.log("\n── Înainte de ieșirea din depozit: propunere pe FIFO ───────");
  let r = await FLC.completari(cp(), await materii());
  egal("700 kg cerute: cele două loturi mai vechi, marcate FIFO; al treilea nu", [val(r, "Supplier material lot"), r.sursa], ["LOT-A, LOT-B (FIFO)", "fifo"]);
  egal("documentul de intrare al paleților, destinatarul, furnizorul", [val(r, "Delivery note / invoice"), val(r, "Consignee"), r.furnizor], ["AVZ 7781", "Fl Client SRL", "Fl Furnizor SRL"]);
  bine("fără ambalare scrisă, rubricile de ambalare rămân goale", val(r, "Pcs / box") === undefined && val(r, "No. of parcels") === undefined);

  let p = await cer("get", `/productie/${CP}/pdf`, DEP, {});
  bine("fișa tipărită are lotul, documentul, destinatarul și furnizorul", p.cod === 200 && p.corp.includes('<td class="spec">LOT-A, LOT-B (FIFO)</td>') && p.corp.includes('<td class="spec">AVZ 7781</td>') && p.corp.includes('<td class="spec">Fl Client SRL</td>') && p.corp.includes("supplier / furnizor: Fl Furnizor SRL"), p.cod);
  bine("coloana „Actual” rămâne goală", !/<td class="real">[^<]/.test(p.corp));

  console.log("\n── După ieșire: ce a plecat de fapt ────────────────────────");
  await cer("post", "/stocuri/ct-park/iesire", DEP, { body: { paleti: [String(A)], destinatie: "productie", comanda_productie_id: String(CP) } });
  r = await FLC.completari(cp(), await materii());
  egal("a ieșit doar paletul A: fișa scrie lotul lui, fără „FIFO”", [val(r, "Supplier material lot"), r.sursa], ["LOT-A", "iesit"]);

  console.log("\n── Ambalarea scrisă pe comandă ─────────────────────────────");
  q(`INSERT INTO ambalari_paleti (comanda_productie_id, produs, cantitate, um, buc_pe_cutie, cutii_pe_palet, cutii_total, paleti) VALUES (${CP}, 'Fl folie', 60, 'rola', 6, 10, 10, 1)`);
  r = await FLC.completari(cp(), await materii());
  egal("bucăți pe cutie și număr de cutii", [val(r, "Pcs / box"), val(r, "No. of parcels")], ["6", "10"]);

  console.log("\n── Furnizorul ales pe comandă are întâietate ───────────────");
  q(`UPDATE comenzi_productie SET furnizor_text = 'Alt Furnizor' WHERE id = ${CP}`);
  p = await cer("get", `/productie/${CP}/pdf`, DEP, {});
  bine("pe fișă rămâne furnizorul ales de om", p.corp.includes("supplier / furnizor: Alt Furnizor") && !p.corp.includes("supplier / furnizor: Fl Furnizor SRL"));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
