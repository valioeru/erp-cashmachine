"use strict";
// Întâi fluxul, apoi utilajul fiecărei etape, apoi alocarea (Vali, 07.12.2026; lib/flux-etape.js).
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
for (const m of ["productie", "utilaje"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const FE = require(path.join(RAD, "lib", "flux-etape.js"));
const MIHAI = { id: 99911, nume: "Fetest Productie", rol: "productie" };
const AGENT = { id: 99912, nume: "Fetest Agent", rol: "vanzari" };
const CP = 99931, F1 = 99941, F2 = 99942, U1 = 99951, U2 = 99952, U3 = 99953;
function curata() {
  q(`DELETE FROM alocari_resurse WHERE alocare_id IN (SELECT id FROM alocari_productie WHERE comanda_productie_id = ${CP})`);
  q(`DELETE FROM alocari_productie WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_pasi WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_linii WHERE comanda_id = ${CP}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
  q(`DELETE FROM fluxuri_pasi WHERE flux_id IN (${F1}, ${F2})`);
  q(`DELETE FROM fluxuri WHERE id IN (${F1}, ${F2})`);
  q(`DELETE FROM utilaje WHERE id IN (${U1}, ${U2}, ${U3})`);
}
(async () => {
  curata();
  q(`INSERT INTO utilaje (id, cod, denumire, activ) VALUES (${U1}, 'FET-EX', 'Fetest Extruder', 1), (${U2}, 'FET-SL', 'Fetest Slitter', 1), (${U3}, 'FET-VECHI', 'Fetest Scos din uz', 0)`);
  q(`INSERT INTO fluxuri (id, cod, denumire, activ) VALUES (${F1}, 'F-FETEST-1', 'Fetest folie debitată', 1), (${F2}, 'F-FETEST-2', 'Fetest un pas', 1)`);
  q(`INSERT INTO fluxuri_pasi (flux_id, pas_nr, utilaj_cod, operatie, tip_pas) VALUES (${F1}, 1, 'FET-EX', 'Extrudare', 'OBLIGATORIU'), (${F1}, 2, 'FET-SL', 'Debitare', 'OBLIGATORIU'), (${F1}, 3, NULL, 'Ambalare', 'OPTIONAL'), (${F2}, 1, 'FET-SL', 'Debitare simplă', 'OBLIGATORIU')`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, status) VALUES (${CP}, 'FET-CP', 'Fetest produs fără nume cunoscut', '100', 'noua')`);
  const pasi = () => q(`SELECT pas_nr, utilaj_id, ales_de FROM comenzi_productie_pasi WHERE comanda_productie_id = ${CP} ORDER BY pas_nr`).map((x) => [Number(x.pas_nr), Number(x.utilaj_id), x.ales_de]);
  const flux = () => unul(`SELECT flux_id FROM comenzi_productie WHERE id = ${CP}`);

  console.log("── Fără flux ales ───────────────────────────────────────────");
  let r = await cer("get", `/productie/${CP}`, MIHAI);
  bine("pagina comenzii spune că fluxul nu e ales, are lista de fluxuri și nu lasă alocarea", r.cod === 200 && r.corp.includes('data-flux-etape="nealese"') && r.corp.includes("data-alege-flux") && r.corp.includes("F-FETEST-1") && r.corp.includes("data-aloca-oprita") && !r.corp.includes(`href="/productie/aloca/${CP}"`), r.cod);
  r = await cer("get", `/productie/aloca/${CP}`, MIHAI);
  bine("pagina de alocare trimite înapoi, la alegerea fluxului", unde(r).startsWith(`/productie/${CP}?eroare_flux=`) && unde(r).endsWith("#flux"), unde(r));
  r = await cer("post", `/productie/aloca/${CP}`, MIHAI, { body: { utilaj_id: String(U1), data: "2099-01-05", ore: "4", ora_start: "8" } });
  egal("nici POST-ul de alocare nu trece fără flux", [unde(r).startsWith(`/productie/${CP}?eroare_flux=`), Number(unul(`SELECT COUNT(*) FROM alocari_productie WHERE comanda_productie_id = ${CP}`))], [true, 0]);
  r = await cer("post", `/productie/${CP}/flux/utilaje`, MIHAI, { body: { utilaj_1: String(U1) } });
  egal("utilajele nu se pot alege înaintea fluxului", [/eroare_flux=/.test(unde(r)), pasi()], [true, []]);

  console.log("\n── Alegerea fluxului ────────────────────────────────────────");
  r = await cer("post", `/productie/${CP}/flux`, AGENT, { body: { flux_id: String(F1) } });
  egal("agentul nu poate alege fluxul", [flux(), /eroare_flux=/.test(unde(r))], [null, true]);
  r = await cer("post", `/productie/${CP}/flux`, MIHAI, { body: { flux_id: "999999999" } });
  egal("un flux care nu există nu se scrie", [flux(), /eroare_flux=/.test(unde(r))], [null, true]);
  r = await cer("post", `/productie/${CP}/flux`, MIHAI, { body: { flux_id: String(F1) } });
  egal("producția alege fluxul", [Number(flux()), /ok_flux=/.test(unde(r))], [F1, true]);
  r = await cer("get", `/productie/${CP}`, MIHAI);
  bine("pagina arată cele trei etape, fiecare cu lista de utilaje (cele din flux întâi), fără „Alocă” până nu e ales utilajul", r.corp.includes(`data-flux-etape="${F1}"`) && (r.corp.match(/data-etapa="/g) || []).length === 3 && r.corp.includes("Extrudare") && r.corp.includes("Debitare") && r.corp.includes("Ambalare") && r.corp.includes('name="utilaj_1"') && r.corp.includes("scrise la etapa asta în flux") && !r.corp.includes("data-aloca-etapa") && !r.corp.includes("Fetest Scos din uz"), r.cod);

  console.log("\n── Utilajul fiecărei etape ──────────────────────────────────");
  r = await cer("post", `/productie/${CP}/flux/utilaje`, MIHAI, { body: { utilaj_1: String(U3) } });
  egal("un utilaj scos din uz nu se poate alege", [/eroare_flux=/.test(unde(r)), pasi()], [true, []]);
  r = await cer("post", `/productie/${CP}/flux/utilaje`, MIHAI, { body: { utilaj_1: String(U1), utilaj_2: String(U2), utilaj_3: "", utilaj_9: String(U2) } });
  egal("utilajele alese se scriu pe etapele lor, cu cine le-a ales; etapa lăsată goală rămâne goală, una inexistentă e ignorată", [/ok_flux=/.test(unde(r)), pasi()], [true, [[1, U1, "Fetest Productie"], [2, U2, "Fetest Productie"]]]);
  r = await cer("post", `/productie/${CP}/flux/utilaje`, MIHAI, { body: { utilaj_3: String(U1) } });
  egal("pe o etapă se poate pune și un utilaj care nu e scris la ea în flux", pasi().length, 3);
  r = await cer("post", `/productie/${CP}/flux/utilaje`, MIHAI, { body: { utilaj_3: "" } });
  egal("golit: etapa rămâne fără utilaj", pasi().length, 2);
  r = await cer("get", `/productie/${CP}`, MIHAI);
  bine("etapele cu utilaj au „Alocă etapa”, cea fără nu", r.corp.includes(`href="/productie/aloca/${CP}?pas=1"`) && r.corp.includes(`href="/productie/aloca/${CP}?pas=2"`) && !r.corp.includes(`?pas=3"`), "");
  r = await cer("get", `/productie/${CP}`, AGENT);
  bine("agentul vede fluxul și utilajele, fără formulare", r.corp.includes("Fetest Extruder") && !r.corp.includes("data-alege-flux") && !r.corp.includes('name="utilaj_1"'), "");

  console.log("\n── Alocarea pe etapă ────────────────────────────────────────");
  r = await cer("get", `/productie/aloca/${CP}`, MIHAI, { query: { pas: "2" } });
  bine("pagina de alocare a etapei 2 vine cu utilajul ei ales și ține minte etapa", r.cod === 200 && r.corp.includes('name="pas_nr" value="2"') && new RegExp(`<option value="${U2}"[^>]*selected`).test(r.corp) && r.corp.includes("data-etapa-alocata") && r.corp.includes("Debitare"), r.cod);
  r = await cer("get", `/productie/aloca/${CP}`, MIHAI);
  bine("alocarea în afara etapelor rămâne posibilă, fără nimic ales", r.cod === 200 && !r.corp.includes('name="pas_nr"') && /<option value="" selected>/.test(r.corp), r.cod);
  q(`INSERT INTO alocari_productie (comanda_productie_id, utilaj_id, data, ora_start, ore, status, pas_nr) VALUES (${CP}, ${U2}, '2099-01-05', 8, 4, 'planificata', 2)`);
  r = await cer("get", `/productie/${CP}`, MIHAI);
  const rand2 = r.corp.slice(r.corp.indexOf('data-etapa="2"'), r.corp.indexOf('data-etapa="3"'));
  bine("etapa alocată apare „alocată”, cu ziua", rand2.includes('badge verde">alocată') && rand2.includes("05.01.2099"), rand2.slice(rand2.indexOf("badge verde"), rand2.indexOf("badge verde") + 200));

  console.log("\n── Schimbarea fluxului ──────────────────────────────────────");
  r = await cer("post", `/productie/${CP}/flux`, MIHAI, { body: { flux_id: String(F2) } });
  egal("alt flux: utilajele alese pe etapele celui vechi cad", [Number(flux()), pasi()], [F2, []]);
  const st = await FE.stare(q(`SELECT * FROM comenzi_productie WHERE id = ${CP}`)[0], []);
  egal("noul flux are etapa lui, cu utilajul scris în flux ca prim candidat", st.etape.map((e) => [e.pas_nr, e.operatie, e.candidati, e.utilaj_id]), [[1, "Debitare simplă", [U2], null]]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
