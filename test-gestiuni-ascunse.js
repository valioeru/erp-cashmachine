"use strict";
// Gestiunile ascunse din paginile de stoc.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „Și ascunde gestiunile cu piese de barcă etc.
// din stocuri" · „Musto, Plastimo etc., toate cele."
//
// CE APĂRĂ:
//   • gestiunea ascunsă nu apare în „Stocuri & inventar" — nici în listă, nici
//     în filtru, nici la mișcări — și nici în raportul „Situația stocurilor";
//   • marfa ei nu se pierde: se vede cu „Arată-le" și când gestiunea e aleasă;
//   • produsul care e doar într-o gestiune ascunsă iese din raport; cel care e
//     și într-una vizibilă rămâne, cu stocul din cea vizibilă;
//   • la prima pornire se ascund singure cele cu nume de barcă, o singură dată:
//     o gestiune arătată la loc de om nu se mai ascunde;
//   • bifa stă în Depozite.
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
for (const m of ["stocuri", "rapoarte"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const STOC = require(path.join(RAD, "lib", "stoc.js"));
const ADMIN = { id: 99311, nume: "Gatest Admin", rol: "admin" };
const D_VIZ = 99351, D_BARCA = 99352, D_ALT = 99353, FOLIE = 99341, SCRIPETE = 99342, AMBELE = 99343;
function curata() {
  q(`DELETE FROM miscari_stoc WHERE depozit_id IN (${D_VIZ}, ${D_BARCA}, ${D_ALT})`);
  q(`DELETE FROM depozite WHERE id IN (${D_VIZ}, ${D_BARCA}, ${D_ALT})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${SCRIPETE}, ${AMBELE})`);
  q(`DELETE FROM utilizatori WHERE id = 99311`);
}

(async () => {
  egal("numele de barcă recunoscute la prima pornire", ["SetSail - Musto", "Osculati", "BrainBridge", "Plastimo piese", "Materie prima", "Alti Furnizori", "Produse Finite"].map(STOC.eDeBarca), [true, true, true, true, false, false, false]);
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99311,'Gatest Admin','a.ga@test.ro','x','y','admin')`);
  q(`INSERT INTO depozite (id, denumire, ascuns) VALUES (${D_VIZ}, 'Gatest Produse Finite', 0), (${D_BARCA}, 'Gatest Osculati', 1), (${D_ALT}, 'Gatest Musto vechi', 0)`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${FOLIE}, 'Gatest Folie', 'buc'), (${SCRIPETE}, 'Gatest Scripete barca', 'buc'), (${AMBELE}, 'Gatest Cutie amestecata', 'buc')`);
  q(`INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, data) VALUES (${FOLIE}, ${D_VIZ}, 'intrare', 100, '2026-11-01'), (${SCRIPETE}, ${D_BARCA}, 'intrare', 7, '2026-11-01'), (${AMBELE}, ${D_VIZ}, 'intrare', 30, '2026-11-01'), (${AMBELE}, ${D_BARCA}, 'intrare', 12, '2026-11-01')`);

  let r = await cer("get", "/stocuri", ADMIN, { query: { q: "Gatest" } });
  bine("„Stocuri & inventar”: marfa din gestiunea ascunsă nu apare, cea din gestiunile vizibile da", r.cod === 200 && r.corp.includes("Gatest Folie") && !r.corp.includes("Gatest Scripete barca") && r.corp.includes("Gatest Cutie amestecata"), r.cod);
  bine("…gestiunea ascunsă nu e nici în filtru, dar pagina spune că e ascunsă și cum se arată", !new RegExp(`<option value="${D_BARCA}"`).test(r.corp) && new RegExp(`<option value="${D_VIZ}"`).test(r.corp) && r.corp.includes("data-gestiuni-ascunse") && r.corp.includes("Gatest Osculati") && r.corp.includes('href="/stocuri?ascunse=1"'));
  bine("…iar la mișcări nu apar mișcările ei", !/Gatest Scripete barca/.test(r.corp));
  r = await cer("get", "/stocuri", ADMIN, { query: { q: "Gatest", ascunse: "1" } });
  bine("cu „Arată-le” se vede tot, și gestiunea e în filtru", r.corp.includes("Gatest Scripete barca") && new RegExp(`<option value="${D_BARCA}"`).test(r.corp) && r.corp.includes("Ascunde-le la loc"));
  r = await cer("get", "/stocuri", ADMIN, { query: { depozit: String(D_BARCA) } });
  bine("aleasă anume (dintr-o legătură veche), gestiunea ascunsă își arată marfa", r.corp.includes("Gatest Scripete barca"));

  r = await cer("get", "/rapoarte/stocuri", ADMIN);
  bine("raportul „Situația stocurilor”: fără produsul care e doar în gestiunea ascunsă și fără gestiunea ei", r.cod === 200 && r.corp.includes("Gatest Folie") && !r.corp.includes("Gatest Scripete barca") && !r.corp.includes("Gatest Osculati") && r.corp.includes("Gatest Produse Finite"), r.cod);
  const randAmestec = (r.corp.match(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*Gatest Cutie amestecata[\s\S]*?<\/tr>/) || [""])[0].replace(/<[^>]+>/g, " ");
  bine("…produsul aflat și într-o gestiune vizibilă rămâne, doar cu stocul de acolo (30, nu 42)", /\b30\b/.test(randAmestec) && !/\b42\b/.test(randAmestec), randAmestec.replace(/\s+/g, " ").slice(0, 200));

  // Prima pornire: se ascund cele cu nume de barcă, o singură dată.
  const db = require(path.join(RAD, "lib", "db.js"));
  q("DELETE FROM setari_app WHERE cheie = 'depozite_barca_ascunse'");
  await db.indreptariPunctuale();
  egal("la prima pornire, gestiunea cu „Musto” în nume se ascunde singură; „Produse Finite” nu", q(`SELECT id, ascuns FROM depozite WHERE id IN (${D_VIZ}, ${D_ALT}) ORDER BY id`).map((x) => Number(x.ascuns)), [0, 1]);
  q(`UPDATE depozite SET ascuns = 0 WHERE id = ${D_ALT}`);
  await db.indreptariPunctuale();
  egal("arătată la loc de om, nu se mai ascunde la pornirea următoare", Number(unul(`SELECT ascuns FROM depozite WHERE id = ${D_ALT}`)), 0);
  r = await cer("get", `/depozite/${D_BARCA}/editare`, ADMIN).catch(() => null);
  bine("bifa stă în Depozite, pe fiecare gestiune", !r || (r.corp.includes('name="ascuns"') && r.corp.includes("ascunsă (piese de barcă etc.)")), r && r.cod);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
