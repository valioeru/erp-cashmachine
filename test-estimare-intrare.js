"use strict";
// Estimarea de intrare în stoc la comenzile care așteaptă marfă (Vali, 07.12.2026; lib/estimare-intrare.js).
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
for (const m of ["comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const EI = require(path.join(RAD, "lib", "estimare-intrare.js"));
const esc = require(path.join(RAD, "lib", "render.js")).esc;
const ADMIN = { id: 99711, nume: "Eitest Admin", rol: "admin" };
const P = 99721, F = 99722, FOLIE = 99741, BANDA = 99742, CUTIE = 99743, K1 = 99731, K2 = 99732;
function curata() {
  q(`DELETE FROM aprovizionari WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi_productie WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (SELECT id FROM comenzi_furnizor WHERE furnizor_id = ${F})`);
  q(`DELETE FROM comenzi_furnizor WHERE furnizor_id = ${F}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1}, ${K2})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA}, ${CUTIE})`);
  q(`DELETE FROM parteneri WHERE id IN (${P}, ${F})`);
}
(async () => {
  console.log("── Socoteala ────────────────────────────────────────────────");
  const linii = [{ id: 1, produs_id: 10, denumire: "Folie", cantitate: 100, um: "buc" }, { id: 2, produs_id: 11, denumire: "Bandă", cantitate: 20, um: "role" }, { id: 3, produs_id: 12, denumire: "Cutie", cantitate: 5, um: "buc" }, { id: 4, produs_id: 13, denumire: "Plic", cantitate: 9, um: "buc" }, { id: 5, produs_id: 14, denumire: "Sac", cantitate: 3, um: "buc" }];
  let e = EI.estimeaza({ linii, azi: "2026-12-07",
    aprov: [{ linie_id: 1, produs_id: 10, sursa: "productie", termen_cerut: "2026-12-10", termen_confirmat: "2026-12-12", status: "confirmata" }, { linie_id: 2, produs_id: 11, sursa: "tert", furnizor: "Tengen", termen_cerut: "2026-12-20", status: "ceruta" }, { linie_id: 3, produs_id: 12, sursa: "productie", status: "refuzata", termen_cerut: "2026-12-09" }],
    productie: [], furnizor: [{ produs_id: 12, numar: "CF-7", furnizor: "Rotapack", data_solicitata: "2026-12-15", rest: 50 }, { produs_id: 12, numar: "CF-8", furnizor: "X", data_solicitata: "2026-12-30", rest: 0 }],
    stoc: new Map([[13, 9]]) });
  egal("pe fiecare produs: termenul confirmat al producției; termenul cerut furnizorului, spus neconfirmat; comanda deschisă la furnizor; produsul de pe stoc nu apare; cel necerut nicăieri e spus pe față",
    e.randuri.map((r) => [r.denumire, r.data, r.sigur, r.sursa, r.nota]),
    [["Folie", "2026-12-12", true, "din producție", "termen confirmat"], ["Bandă", "2026-12-20", false, "de la Tengen", "termen cerut, încă neconfirmat"], ["Cutie", "2026-12-15", false, "comandă la Rotapack (CF-7)", "data cerută furnizorului"], ["Sac", "", false, "", "nu e cerut încă nicăieri"]]);
  egal("pe comandă: cea mai târzie dată, „estimat” (nu toate sunt confirmate), cu câte n-au dată", [e.data, e.scurt, e.sigur], ["2026-12-20", "estimat 20.12.2026 · 1 fără dată", false]);
  e = EI.estimeaza({ linii: linii.slice(0, 1), azi: "2026-12-07", aprov: [{ linie_id: 1, produs_id: 10, sursa: "productie", termen_confirmat: "2026-12-12", status: "confirmata" }], stoc: new Map() });
  egal("toate confirmate: „intră”", [e.scurt, e.sigur], ["intră 12.12.2026", true]);
  e = EI.estimeaza({ linii: linii.slice(0, 1), azi: "2026-12-14", aprov: [{ linie_id: 1, produs_id: 10, sursa: "productie", termen_confirmat: "2026-12-12", status: "confirmata" }], stoc: new Map() });
  egal("termen trecut: se spune că e depășit", [e.scurt, e.depasit], ["intră 12.12.2026 — depășit", true]);
  e = EI.estimeaza({ linii: linii.slice(0, 1), azi: "2026-12-07", productie: [{ produs_id: 10, status: "in_productie", data_propusa: "2026-12-11", numar: "CP-5" }], stoc: new Map() });
  egal("fără cerere, dar cu comandă de producție: data propusă de producție", e.randuri.map((r) => [r.data, r.sursa, r.nota]), [["2026-12-11", "din producție (CP-5)", "data propusă de producție"]]);
  e = EI.estimeaza({ linii: linii.slice(4), azi: "2026-12-07", stoc: new Map() });
  egal("nimic cerut: fără nicio dată inventată", [e.data, e.scurt], ["", "fără estimare"]);
  egal("comanda cu tot pe stoc nu primește căsuță", EI.invelit("<b>x</b>", EI.estimeaza({ linii: linii.slice(3, 4), stoc: new Map([[13, 50]]) }), esc), "<b>x</b>");

  console.log("\n── În lista de comenzi ──────────────────────────────────────");
  curata();
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Eitest Client SRL', 'RO997211', 'client'), (${F}, 'Eitest Furnizor SRL', 'RO997221', 'furnizor')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${FOLIE}, 'Eitest Folie', 'buc'), (${BANDA}, 'Eitest Banda', 'role'), (${CUTIE}, 'Eitest Cutie', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, data) VALUES (${K1}, 'EIT-1', ${P}, 'asteapta_marfa', '2026-12-05'), (${K2}, 'EIT-2', ${P}, 'noua', '2026-12-05')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 100, 2), (${K1}, ${BANDA}, 20, 3), (${K1}, ${CUTIE}, 5, 1), (${K2}, ${FOLIE}, 10, 2)`);
  const l1 = Number(unul(`SELECT id FROM comenzi_linii WHERE comanda_id = ${K1} AND produs_id = ${FOLIE}`));
  q(`INSERT INTO aprovizionari (comanda_id, linie_id, produs_id, cantitate, sursa, termen_cerut, termen_confirmat, status) VALUES (${K1}, ${l1}, ${FOLIE}, 100, 'productie', '2099-01-10', '2099-01-12', 'confirmata')`);
  const cf = Number(unul(`INSERT INTO comenzi_furnizor (numar, furnizor_id, data_solicitata, status) VALUES ('EIT-CF', ${F}, '2099-01-20', 'trimisa') RETURNING id`));
  q(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, cantitate_primita) VALUES (${cf}, ${BANDA}, 'Eitest Banda', 500, 0)`);
  const r = await cer("get", "/comenzi", ADMIN, { query: { perioada: "tot" } });
  const rand = (nrc) => { const i = r.corp.indexOf(">" + nrc + "<"); return i < 0 ? "" : r.corp.slice(i, r.corp.indexOf("</tr>", i)); };
  const r1 = rand("EIT-1"), r2 = rand("EIT-2");
  bine("comanda care așteaptă marfă are căsuța pe status, cu cele trei produse", r.cod === 200 && r1.includes("data-cu-estimare") && r1.includes("data-estimare-intrare") && r1.includes("Eitest Folie") && r1.includes("12.01.2099") && r1.includes("Eitest Furnizor SRL (EIT-CF)") && r1.includes("20.01.2099") && r1.includes("Eitest Cutie") && r1.includes("nu e cerut încă nicăieri"), r.cod + " " + r1.slice(0, 600));
  bine("…sub status scrie pe scurt estimarea: cea mai târzie dată și câte n-au dată", r1.includes("estimat 20.01.2099 · 1 fără dată"), (r1.match(/data-estimare-scurt>[^<]*/) || [""])[0]);
  bine("…iar filtrul de pe coloană vede tot „așteaptă marfă”, nu textul căsuței", r1.includes('data-cu-estimare data-filtru="așteaptă marfă"'), "");
  bine("comanda nouă nu are căsuță", r2 !== "" && !r2.includes("data-cu-estimare"), r2.slice(0, 200));
  bine("stilul căsuței e în pagină", r.corp.includes(".ei-cutie"), "");

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
