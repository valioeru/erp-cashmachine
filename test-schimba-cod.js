"use strict";
// Depozit: schimbă codul mărfii (Vali, 09.12.2026; lib/schimba-cod.js).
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
for (const m of ["schimba-cod", "ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const SC = require(path.join(RAD, "lib", "schimba-cod.js"));
const ADMIN = { id: 99101, nume: "Sc Admin", rol: "admin" };
const PV = 99121, PN = 99122, PX = 99123, PINACTIV = 99124;
let PAL1, PAL2, PAL3, PALIESIT;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'SC-PAL-%'`).map((x) => Number(x.id));
  if (ids.length) {
    q(`DELETE FROM ct_schimbari_cod WHERE palet_id IN (${ids.join(",")})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${ids.join(",")})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${ids.join(",")})`);
  }
  q(`DELETE FROM produse WHERE id IN (${PV},${PN},${PX},${PINACTIV})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const pal = (cod, pr, c, iesit) => Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, um, data_intrare, data_iesire, lot, pret_unitar) VALUES ('${cod}', ${pr || "NULL"}, 'Sc vechi', ${c}, 'buc', '2026-11-01', ${iesit ? "'2026-11-05'" : "NULL"}, 'L1', 2.5) RETURNING id`));
const palet = (id) => q(`SELECT produs_id, produs_text, cantitate, lot, pret_unitar FROM ct_paleti WHERE id = ${id}`)[0];

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'sc@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${PV}, 'SC-VECHI', 'Sc pungă cod vechi', 'buc', 1), (${PN}, 'SC-NOU', 'Sc pungă cod nou', 'buc', 1), (${PX}, 'SC-ALT', 'Sc alt produs', 'buc', 1), (${PINACTIV}, 'SC-INACTIV', 'Sc produs oprit', 'buc', 0)`);
  PAL1 = pal("SC-PAL-1", PV, 100); PAL2 = pal("SC-PAL-2", PV, 40); PALIESIT = pal("SC-PAL-4", PV, 10, true);
  // Palet cu două produse, pe linii.
  PAL3 = pal("SC-PAL-3", null, 30);
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${PAL3}, ${PV}, 'Sc pungă cod vechi', 20, 'buc', 'L3', 2), (${PAL3}, ${PX}, 'Sc alt produs', 10, 'buc', 'L4', 3)`);
  let r;

  console.log("\n── Ce marfă e pe codul vechi ───────────────────────────────");
  let p = await SC.paleti(PV);
  egal("paleții din depozit cu produsul vechi: cei doi întregi și cel amestecat, cu partea lui; nu și cel ieșit", p.map((x) => [x.cod, Number(x.cantitate)]), [["SC-PAL-1", 100], ["SC-PAL-2", 40], ["SC-PAL-3", 20]]);
  bine("căutarea după codul vechi găsește produsul, cu 3 paleți", (await SC.cuStoc("SC-VECHI")).some((x) => Number(x.id) === PV && Number(x.paleti) === 3));
  bine("ținte: produsul nou da, cel oprit și cel vechi nu", (await SC.tinte("Sc p", PV)).some((x) => Number(x.id) === PN) && !(await SC.tinte("Sc p", PV)).some((x) => [PV, PINACTIV].includes(Number(x.id))));

  console.log("\n── Mutarea ─────────────────────────────────────────────────");
  r = await SC.muta({ vechi: PV, nou: PV, paletiAlesi: [PAL1], user: ADMIN });
  bine("același produs: refuz", !r.ok);
  r = await SC.muta({ vechi: PV, nou: PINACTIV, paletiAlesi: [PAL1], user: ADMIN });
  bine("produs nou oprit: refuz", !r.ok);
  r = await SC.muta({ vechi: PV, nou: PN, paletiAlesi: [], user: ADMIN });
  bine("niciun palet bifat: refuz", !r.ok);
  r = await cer("post", "/depozit/schimba-cod", ADMIN, { body: { vechi: String(PV), nou: String(PN), palet: [String(PAL1), String(PAL3)] } });
  bine("mutarea de pe pagină: mesaj cu 2 paleți și 120 buc", /ok=/.test(unde(r)) && /2%20pale/.test(unde(r)) && /120/.test(unde(r)), unde(r));
  egal("paletul întreg e pe produsul nou; cantitatea, lotul și prețul au rămas", [Number(palet(PAL1).produs_id), palet(PAL1).produs_text, Number(palet(PAL1).cantitate), palet(PAL1).lot, Number(palet(PAL1).pret_unitar)], [PN, "Sc pungă cod nou", 100, "L1", 2.5]);
  egal("pe paletul amestecat s-a mutat doar linia produsului vechi", q(`SELECT produs_id, cantitate FROM ct_palet_linii WHERE palet_id = ${PAL3} ORDER BY id`).map((x) => [Number(x.produs_id), Number(x.cantitate)]), [[PN, 20], [PX, 10]]);
  egal("paletul nebifat a rămas pe codul vechi", Number(palet(PAL2).produs_id), PV);
  egal("paletul ieșit nu e atins", Number(palet(PALIESIT).produs_id), PV);
  egal("mutările sunt scrise", q(`SELECT palet_id, din_produs_id, in_produs_id, cantitate, cine FROM ct_schimbari_cod WHERE palet_id IN (${PAL1},${PAL3}) ORDER BY palet_id`).map((x) => [Number(x.din_produs_id), Number(x.in_produs_id), Number(x.cantitate), x.cine]), [[PV, PN, 100, "Sc Admin"], [PV, PN, 20, "Sc Admin"]]);
  egal("pe codul vechi a rămas un palet, pe cel nou sunt doi", [(await SC.paleti(PV)).length, (await SC.paleti(PN)).length], [1, 2]);

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  r = await cer("get", "/depozit/schimba-cod", ADMIN, { query: { q: "SC-VECHI" } });
  bine("căutarea arată produsul vechi cu butonul de ales", r.cod === 200 && r.corp.includes(`data-alege-vechi="${PV}"`), r.cod);
  r = await cer("get", "/depozit/schimba-cod", ADMIN, { query: { vechi: String(PV), qn: "SC-NOU" } });
  bine("pasul doi: paletul rămas, produsul nou de bifat și butonul de mutare", r.cod === 200 && r.corp.includes("SC-PAL-2") && r.corp.includes(`name="nou" value="${PN}"`) && r.corp.includes("data-buton-muta"), r.cod);
  bine("istoricul e pe pagină", r.corp.includes("Ultimele mutări") && r.corp.includes("SC-PAL-1"));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
