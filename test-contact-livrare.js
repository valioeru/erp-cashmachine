"use strict";
// Persoana de contact pentru livrare, pe adresele partenerului (Vali, 07.12.2026).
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
for (const m of ["parteneri", "comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const ADRL = require(path.join(RAD, "lib", "adrese-livrare.js"));
const ADMIN = { id: 99811, nume: "Cltest Admin", rol: "admin" };
const P = 99821;
function curata() {
  q(`DELETE FROM parteneri_adrese_livrare WHERE partener_id = ${P}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
}
(async () => {
  console.log("── Fără bază ────────────────────────────────────────────────");
  egal("adresa nouă își ia omul și telefonul, curățate", ADRL.dinFormular({ denumire: "Depozit", adresa: "Str. X 1, Cluj", contact: "  Vasile   Pop ", telefon: " 0755 1 " }, []), { ok: true, denumire: "Depozit", adresa: "Str. X 1, Cluj", contact: "Vasile Pop", telefon: "0755 1" });
  egal("fără om e tot bine", [ADRL.dinFormular({ adresa: "Str. X 1" }, []).ok, ADRL.dinFormular({ adresa: "Str. X 1" }, []).contact], [true, ""]);
  egal("telefon fără nicio cifră: refuzat; nume prea lung: refuzat", [ADRL.contactDinFormular({ telefon: "abc" }).ok, ADRL.contactDinFormular({ contact: "x".repeat(ADRL.MAX_CONTACT + 1) }).ok], [false, false]);
  egal("omul într-un rând", [ADRL.contactAfisat({ contact: "Ana", telefon: "07" }), ADRL.contactAfisat({ telefon: "07" }), ADRL.contactAfisat({})], ["Ana · 07", "07", ""]);

  console.log("\n── Pe fișa partenerului ─────────────────────────────────────");
  curata();
  q(`INSERT INTO parteneri (id, nume, cui, tip, adresa, localitate, persoana_contact, telefon, email, livrare_contact, livrare_telefon) VALUES (${P}, 'Cltest Client SRL', 'RO998211', 'client', 'Str. Lungă 5', 'Craiova', 'Ion Popescu', '0722', 'office@cltest.ro', 'Portar Gică', '0766')`);
  let r = await cer("post", `/parteneri/${P}/adrese-livrare`, ADMIN, { body: { denumire: "Depozit Cluj", adresa: "Str. Fabricii 1, Cluj", contact: "Vasile Cluj", telefon: "0755 123" } });
  const rand = () => q(`SELECT id, contact, telefon FROM parteneri_adrese_livrare WHERE partener_id = ${P} AND activ = 1 ORDER BY id`);
  egal("adresa adăugată cu persoana ei de contact", [/adresa_livrare=adaugata/.test(unde(r)), rand().map((x) => [x.contact, x.telefon])], [true, [["Vasile Cluj", "0755 123"]]]);
  const A = Number(rand()[0].id);
  r = await cer("get", `/parteneri/${P}`, ADMIN);
  bine("fișa arată omul de la adresa obișnuită și pe cel de la a doua adresă, cu formularul de schimbat", r.cod === 200 && r.corp.includes("Portar Gică · 0766") && r.corp.includes(`data-contact-livrare="${A}"`) && r.corp.includes('value="Vasile Cluj"') && r.corp.includes('value="0755 123"') && r.corp.includes('name="contact"'), r.cod);
  r = await cer("post", `/parteneri/${P}/adrese-livrare/${A}/contact`, ADMIN, { body: { contact: "Maria Cluj", telefon: "0744" } });
  egal("omul adresei se schimbă de pe fișă", [/adresa_livrare=contact/.test(unde(r)), rand().map((x) => [x.contact, x.telefon])], [true, [["Maria Cluj", "0744"]]]);
  r = await cer("post", `/parteneri/${P}/adrese-livrare/${A}/contact`, ADMIN, { body: { contact: "Maria Cluj", telefon: "fără" } });
  egal("telefon greșit: nu se scrie, se spune de ce", [/adresa_livrare_eroare=/.test(unde(r)), rand()[0].telefon], [true, "0744"]);
  r = await cer("post", `/parteneri/${P}/adrese-livrare/${A}/contact`, ADMIN, { body: { contact: "", telefon: "" } });
  egal("golite: adresa rămâne fără om", rand().map((x) => [x.contact, x.telefon]), [[null, null]]);
  await cer("post", `/parteneri/${P}/adrese-livrare/${A}/contact`, ADMIN, { body: { contact: "Maria Cluj", telefon: "0744" } });
  r = await cer("get", `/parteneri/${P}/editare`, ADMIN);
  bine("formularul partenerului are cele două câmpuri, completate", r.cod === 200 && r.corp.includes('name="livrare_contact"') && r.corp.includes("Portar Gică") && r.corp.includes('name="livrare_telefon"'), r.cod);

  console.log("\n── La comandă ───────────────────────────────────────────────");
  r = await cer("get", "/comenzi/livrare-la.json", ADMIN, { query: { partener: String(P) } });
  const j = JSON.parse(r.corp || "{}");
  egal("alegerile de la comandă: fiecare adresă cu omul ei", (j.adrese || []).map((a) => [a.fel, a.contact, a.telefon]), [["adresa firmei (și de livrare)", "Portar Gică", "0766"], ["Depozit Cluj", "Maria Cluj", "0744"]]);
  egal("comanda nouă pornește cu omul de la livrare", [j.implicit.livrare_contact, j.implicit.livrare_telefon], ["Portar Gică", "0766"]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
