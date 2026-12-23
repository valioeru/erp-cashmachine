"use strict";
// Unitatea de măsură vine din fișa produsului (lib/um-produs.js). Pe PostgreSQL real (prin psql).
//
// CE APARA (Vali, 23.12.2026: „unitatea de măsură de la Produse trebuie să apară by default la
// comenzi clienți, comenzi către furnizori, stoc; schimbarea ei, doar din Produse"):
//   • linia cu produs din nomenclator primește unitatea produsului, orice ar veni din formular;
//   • linia deja scrisă pe document își păstrează unitatea ei;
//   • marfa scrisă liber și produsul fără unitate rămân cu ce a scris omul;
//   • formularele de comandă închid câmpul de unitate când produsul are una.
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, {
  PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp",
});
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
  try { out = execFileSync("psql", ["-X", "--csv", "-c", s], { env: ENV, encoding: "utf8" }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 300) + "\n-> " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const unul = (sql) => { const r = q(sql); return r[0] ? Object.values(r[0])[0] : null; };

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => { const r = q(sql, p); return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined }; },
});

const fs = require("fs");
const U = require(path.join(RAD, "lib", "um-produs.js"));
let esecuri = 0;
function bine(d, c, x) { if (c) console.log("  ok     " + d); else { console.log("  ESEC   " + d + (x !== undefined ? "  -> " + JSON.stringify(x).slice(0, 260) : "")); esecuri++; } }
function curata() { q("DELETE FROM produse WHERE cod LIKE 'UMT-%'"); }

(async () => {
  curata();
  q("INSERT INTO produse (cod, denumire, unitate_masura, pret_vanzare) VALUES ('UMT-1', 'Folie de test', 'rola', 1), ('UMT-2', 'Punga de test', 'buc', 1), ('UMT-3', 'Fara unitate', '', 1)");
  const id = (cod) => Number(unul(`SELECT id FROM produse WHERE cod = '${cod}'`));
  const folie = id("UMT-1"), punga = id("UMT-2"), fara = id("UMT-3");

  console.log("\n1. Liste din formular (comenzi clienți)");
  let r = await U.peListe([String(folie), String(punga), String(fara), ""], ["kg", "", "set", "m"]);
  bine("produsul cu unitate o impune pe a lui, orice ar fi scris omul", r[0] === "rola" && r[1] === "buc", r);
  bine("produsul fără unitate în fișă rămâne cu ce a scris omul", r[2] === "set");
  bine("rândul fără produs rămâne cu ce a scris omul", r[3] === "m");
  r = await U.peListe([String(folie), String(punga)], ["", ""], new Map([[folie, "kg"]]));
  bine("linia deja scrisă pe comandă în kg rămâne în kg; cea nouă ia unitatea produsului", r[0] === "kg" && r[1] === "buc", r);

  console.log("\n2. Linii ca obiecte (comenzi către furnizori)");
  let L = [{ produs_id: folie, um: "kg" }, { produs_id: null, um: "palet" }, { produs_id: fara, um: "sac" }, { id: 7, produs_id: punga, um: "cutie" }, { id: 8, produs_id: punga, um: "cutie" }];
  await U.peLinii(L, new Map([[7, { produs_id: punga, um: "mie" }], [8, { produs_id: folie, um: "kg" }]]));
  bine("poziția nouă cu produs ia unitatea produsului", L[0].um === "rola");
  bine("poziția scrisă liber și produsul fără unitate rămân neatinse", L[1].um === "palet" && L[2].um === "sac");
  bine("poziția existentă, cu același produs, își păstrează unitatea veche", L[3].um === "mie");
  bine("poziția existentă pe care s-a schimbat produsul ia unitatea produsului nou", L[4].um === "buc");
  bine("unitatea unui produs, pe scurt", (await U.aProdusului(folie)) === "rola" && (await U.aProdusului(fara)) === "" && (await U.aProdusului(0)) === "");

  console.log("\n3. Formularele");
  const cc = fs.readFileSync(path.join(RAD, "modules", "comenzi.js"), "utf8");
  const cf = fs.readFileSync(path.join(RAD, "modules", "comenzi-furnizor.js"), "utf8");
  const ct = fs.readFileSync(path.join(RAD, "modules", "ct-park.js"), "utf8");
  bine("comanda clientului: ambele salvări trec unitatea prin regulă, iar câmpul se închide la alegerea produsului", (cc.match(/um-produs"\)\.peListe\(/g) || []).length === 2 && /function comenziUmDinProdus/.test(cc) && /umInput\.readOnly = true/.test(cc));
  bine("comanda către furnizor: la fel, la comanda nouă și la modificare", (cf.match(/um-produs"\)\.peLinii\(/g) || []).length === 2 && /um\.readOnly = true/.test(cf));
  bine("stocul: la intrare unitatea produsului are întâietate, iar corectarea n-o poate schimba", /\(produs \? produs\.unitate_masura : ""\) \|\| b\.um/.test(ct) && /se schimbă doar din Produse/.test(ct));

  curata();
  console.log(esecuri ? "\n" + esecuri + " ESEC(URI)\n" : "\nToate verificările au trecut.\n");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
