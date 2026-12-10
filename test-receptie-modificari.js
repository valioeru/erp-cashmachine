"use strict";
// Modificarea recepției, cu istoric (Vali, 10.12.2026; lib/receptie-modificari.js).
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
for (const m of ["receptie"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const RM = require(path.join(RAD, "lib", "receptie-modificari.js"));
const ADMIN = { id: 99701, nume: "Rm Admin", rol: "admin" };
const DEP = { id: 99702, nume: "Rm Depozit", rol: "depozit" };
const AGENT = { id: 99703, nume: "Rm Agent", rol: "vanzari" };
const P1 = 99721, P2 = 99722, R1 = 99731, R2 = 99732;
function curata() {
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'RMT-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'RMT-%'`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${P1},${P2})`);
  q(`DELETE FROM receptii_istoric WHERE receptie_id IN (${R1},${R2})`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (${R1},${R2})`);
  q(`DELETE FROM receptii WHERE id IN (${R1},${R2})`);
  q(`DELETE FROM produse WHERE id IN (${P1},${P2})`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${DEP.id},${AGENT.id})`);
}
const ist = (rid) => q(`SELECT linie_id, ce, vechi, nou, motiv, cine FROM receptii_istoric WHERE receptie_id = ${rid} ORDER BY id`);

(async () => {
  curata();
  for (const u of [ADMIN, DEP, AGENT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'rm${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${P1}, 'RM-1', 'Rm granulă', 'kg'), (${P2}, 'RM-2', 'Rm carton', 'buc')`);
  const dep = Number(unul("SELECT id FROM depozite ORDER BY id LIMIT 1"));
  q(`INSERT INTO receptii (id, numar, sursa, stare, data, document_extern) VALUES (${R1}, 'REC-RM-1', 'furnizor', 'finalizata', '2026-12-01', 'Aviz 11'), (${R2}, 'REC-RM-2', 'furnizor', 'in_lucru', '2026-12-05', NULL)`);
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, cantitate_primita, um, pret_unitar, lot, stare, conditie) VALUES (${R1}, ${P1}, 'Rm granulă', 1000, 1000, 'kg', 5, NULL, 'primita', 'bun'), (${R1}, ${P2}, 'Rm carton', 200, 200, 'buc', 3, 'C1', 'primita', 'bun'), (${R2}, ${P1}, 'Rm granulă', 50, NULL, 'kg', 5, NULL, 'de_primit', NULL)`);
  const [LA, LB] = q(`SELECT id FROM receptii_linii WHERE receptie_id = ${R1} ORDER BY id`).map((x) => Number(x.id));
  const LC = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${R2}`));
  q(`INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, data) VALUES (${P1}, ${dep}, 'intrare', 1000, 5, 'REC-RM-1', '2026-12-01 10:00:00'), (${P2}, ${dep}, 'intrare', 200, 3, 'REC-RM-1', '2026-12-01 10:00:00')`);
  const PAL = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, receptie_id, receptie_linie_id) VALUES ('RMT-1', ${P1}, 'Rm granulă', 1000, 1000, 'kg', '2026-12-01', 'L261201-1', 5, ${R1}, ${LA}) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${PAL}, ${P1}, 'Rm granulă', 1000, 'kg', 'L261201-1', 5)`);
  let r;

  console.log("\n── Antetul ─────────────────────────────────────────────────");
  r = await cer("post", `/depozit/receptie/${R1}/modifica`, DEP, { body: { document_extern: "Factura F-778", data: "2026-12-02", observatii: "" } });
  bine("fără motiv: refuz", /eroare=/.test(unde(r)) && unul(`SELECT document_extern FROM receptii WHERE id = ${R1}`) === "Aviz 11", unde(r));
  r = await cer("post", `/depozit/receptie/${R1}/modifica`, AGENT, { body: { document_extern: "X", motiv_modificare: "încerc" } });
  bine("agentul nu poate modifica", /eroare=/.test(unde(r)) && unul(`SELECT document_extern FROM receptii WHERE id = ${R1}`) === "Aviz 11");
  r = await cer("post", `/depozit/receptie/${R1}/modifica`, DEP, { body: { document_extern: "Factura F-778", data: "2026-12-02", observatii: "", motiv_modificare: "a venit factura" } });
  egal("documentul și data schimbate, fiecare cu rândul lui în istoric", [unul(`SELECT document_extern FROM receptii WHERE id = ${R1}`), unul(`SELECT data FROM receptii WHERE id = ${R1}`), ist(R1).map((h) => [h.ce, h.vechi, h.nou, h.motiv, h.cine])], ["Factura F-778", "2026-12-02", [["documentul furnizorului", "Aviz 11", "Factura F-778", "a venit factura", "Rm Depozit"], ["data", "2026-12-01", "2026-12-02", "a venit factura", "Rm Depozit"]]]);

  console.log("\n── Rândul recepției finalizate ─────────────────────────────");
  r = await cer("post", `/depozit/receptie/${R1}/linie/${LA}/modifica`, DEP, { body: { cantitate_primita: "1000", pret_unitar: "5,6", lot: "FURN-9", motiv: "", motiv_modificare: "prețul de pe factură" } });
  bine("prețul și lotul noi: pe rând, pe palet (și linia lui) și pe mișcarea de stoc", /ok=/.test(unde(r)) && Number(unul(`SELECT pret_unitar FROM receptii_linii WHERE id = ${LA}`)) === 5.6 && Number(unul(`SELECT pret_unitar FROM ct_paleti WHERE id = ${PAL}`)) === 5.6 && unul(`SELECT lot FROM ct_paleti WHERE id = ${PAL}`) === "FURN-9" && Number(unul(`SELECT pret_unitar FROM ct_palet_linii WHERE palet_id = ${PAL}`)) === 5.6 && unul(`SELECT lot FROM ct_palet_linii WHERE palet_id = ${PAL}`) === "FURN-9" && Number(unul(`SELECT pret_unitar FROM miscari_stoc WHERE document_ref = 'REC-RM-1' AND produs_id = ${P1}`)) === 5.6, unde(r));
  egal("în istoric: prețul și lotul, cu cine și de ce", ist(R1).slice(2).map((h) => [Number(h.linie_id), h.ce, h.vechi, h.nou, h.cine, h.motiv]), [[LA, "preț unitar", "5", "5,6", "Rm Depozit", "prețul de pe factură"], [LA, "lot", null, "FURN-9", "Rm Depozit", "prețul de pe factură"]]);
  r = await cer("post", `/depozit/receptie/${R1}/linie/${LA}/modifica`, DEP, { body: { cantitate_primita: "900", motiv_modificare: "am numărat greșit" } });
  bine("rândul cu paleți: cantitatea nu se schimbă de aici", /eroare=/.test(unde(r)) && Number(unul(`SELECT cantitate_primita FROM receptii_linii WHERE id = ${LA}`)) === 1000, unde(r));
  r = await cer("post", `/depozit/receptie/${R1}/linie/${LB}/modifica`, ADMIN, { body: { cantitate_primita: "180", pret_unitar: "3", lot: "C1", motiv: "20 lipsă la numărătoare", motiv_modificare: "renumărat" } });
  bine("rândul fără paleți: cantitatea se schimbă și mișcarea de stoc o urmează", /ok=/.test(unde(r)) && Number(unul(`SELECT cantitate_primita FROM receptii_linii WHERE id = ${LB}`)) === 180 && Number(unul(`SELECT cantitate FROM miscari_stoc WHERE document_ref = 'REC-RM-1' AND produs_id = ${P2}`)) === 180, unde(r));
  r = await cer("post", `/depozit/receptie/${R1}/linie/${LB}/modifica`, ADMIN, { body: { cantitate_primita: "180", pret_unitar: "3", lot: "C1", motiv: "20 lipsă la numărătoare", motiv_modificare: "nimic nou" } });
  bine("fără nicio schimbare: spune asta, nu scrie nimic", /eroare=/.test(unde(r)) && /Nu%20ai%20schimbat/.test(unde(r)));

  console.log("\n── Recepția în lucru ───────────────────────────────────────");
  r = await cer("post", `/depozit/receptie/${R2}/linie/${LC}`, DEP, { body: { cantitate_primita: "48", conditie: "bun", lot: "X7", motiv: "2 kg lipsă", paleti_nr: "1", paleti_pe: "48" } });
  bine("salvarea rândului în tabel se scrie și ea în istoric", ist(R2).some((h) => h.ce === "cantitate primită" && h.nou === "48" && h.cine === "Rm Depozit") && ist(R2).some((h) => h.ce === "lot" && h.nou === "X7"), unde(r) + JSON.stringify(ist(R2)));
  r = await cer("post", `/depozit/receptie/${R2}/linie/${LC}/modifica`, DEP, { body: { pret_unitar: "9", motiv_modificare: "test" } });
  bine("la recepția nefinalizată, formularul de modificare trimite la tabel", /eroare=/.test(unde(r)));

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  r = await cer("get", `/depozit/receptie/${R1}`, DEP);
  bine("recepția finalizată: „Modifică recepția”, câte un formular pe rând și istoricul", r.cod === 200 && r.corp.includes("data-receptie-modifica") && r.corp.includes(`data-linie-modifica="${LA}"`) && r.corp.includes("data-receptie-istoric") && r.corp.includes("prețul de pe factură") && r.corp.includes("Rm Depozit"), r.cod);
  r = await cer("get", `/depozit/receptie/${R1}`, AGENT);
  bine("cine nu poate modifica vede doar istoricul", r.cod === 200 && !r.corp.includes("data-receptie-modifica") && r.corp.includes("data-receptie-istoric"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
