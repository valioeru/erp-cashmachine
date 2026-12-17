"use strict";
// UNITATEA DE MĂSURĂ PE RÂNDUL DE REȚETĂ și cantitatea cu virgulă (lib/reteta-unitate.js).
//
// CE A CERUT VALI, 17.12.2026: „La rețete să poți alege și unitatea de măsură
// și să poți introduce inclusiv cu virgulă, kg spre exemplu."
//
// CE APĂRĂ:
//   • cantitatea se citește cu virgulă sau cu punct, cu sau fără unitate lângă ea;
//   • unitatea aleasă se duce în unitatea produsului (850 g → 0,85 kg; 35 cm → 0,35 m;
//     „ml" e metru liniar); între familii diferite (kg ↔ buc) se refuză, cu motivul;
//   • în bază `cantitate` rămâne în unitatea produsului — costul nu se schimbă —,
//     iar ce a scris omul stă alături și se arată la fel pe pagină;
//   • merge din fișa produsului, din pagina rețetei (adăugare și schimbare), din
//     „Rețetă nouă" și pe rândul pus pe o categorie.
//
// Pe PostgreSQL real (port 5433), prin psql.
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
for (const m of ["produse", "retete"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const RU = require(path.join(RAD, "lib", "reteta-unitate.js"));
const ADMIN = { id: 99951, nume: "Ru Admin", rol: "admin" };
const FIN = 99961, FIN2 = 99962, KG = 99963, BUC = 99964, ML = 99965, K2 = 99966;
const PRODUSE = [FIN, FIN2, KG, BUC, ML, K2];
function curata() {
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM produse WHERE id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM categorii_materii_prime WHERE nume LIKE 'Rutest%'`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const rand = (p, c) => q(`SELECT cantitate, cantitate_scrisa, um_scrisa FROM retete_componente WHERE produs_id = ${p} AND componenta_id = ${c}`).map((x) => [Number(x.cantitate), x.cantitate_scrisa == null ? null : Number(x.cantitate_scrisa), x.um_scrisa])[0] || null;

(async () => {
  console.log("── Regula, fără bază ────────────────────────────────────────");
  const T = (a, b, c) => { const r = RU.inUnitateaProdusului(a, b, c); return r.ok ? [r.cantitate, r.cantitate_scrisa, r.um_scrisa] : "refuz"; };
  egal("cu virgulă, cu punct, cu mii: în unitatea produsului", [T("0,85", "", "kg"), T("0.85", "", "kg"), T("1.250,5", "", "kg")], [[0.85, null, null], [0.85, null, null], [1250.5, null, null]]);
  egal("altă unitate din aceeași familie, aleasă din listă sau scrisă lângă număr", [T("850", "g", "kg"), T("850 g", "", "KG."), T("0,5kg", "g", "kg"), T("2", "t", "kg")], [[0.85, 850, "g"], [0.85, 850, "g"], [0.5, null, null], [2000, 2, "t"]]);
  egal("lungimi: „ml” e metru liniar; mie de bucăți", [T("35", "cm", "ml"), T("3", "mie", "bucata")], [[0.35, 35, "cm"], [3000, 3, "mie"]]);
  egal("între familii diferite, unitate necunoscută, zero sau text: refuz", [T("2", "kg", "buc"), T("5", "zz", "kg"), T("0", "", "kg"), T("abc", "", "kg"), T("3", "g", "rola")], ["refuz", "refuz", "refuz", "refuz", "refuz"]);
  bine("refuzul spune în ce e ținută componenta și ce se poate", /ținută în „buc”/.test(RU.inUnitateaProdusului("2", "kg", "buc").eroare) && /buc, mie/.test(RU.inUnitateaProdusului("2", "kg", "buc").eroare));
  egal("unitățile de ales pentru un produs: familia lui; unitate necunoscută: niciuna", [RU.optiuni("kg").map((o) => o.um), RU.optiuni("ml").map((o) => o.um), RU.optiuni("rola")], [["g", "kg", "t"], ["mm", "cm", "m", "km"], []]);

  console.log("\n── Din fișa produsului ──────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, 'Ru Admin', 'ru@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, categorie, pret_achizitie) VALUES
      (${FIN}, 'RU-FIN', 'Rutest sac 80 l', 'buc', NULL, NULL), (${FIN2}, 'RU-FIN2', 'Rutest sac 120 l', 'buc', NULL, NULL),
      (${KG}, 'RU-KG', 'Rutest granulă LDPE', 'kg', 'Rutest Granulă LDPE', 10), (${K2}, 'RU-K2', 'Rutest granulă LDPE 2', 'kg', 'Rutest Granulă LDPE', 10),
      (${BUC}, 'RU-BUC', 'Rutest tub carton', 'buc', NULL, 1), (${ML}, 'RU-ML', 'Rutest bandă', 'ml', NULL, 2)`);
  q(`INSERT INTO categorii_materii_prime (nume) VALUES ('Rutest Granulă LDPE')`);
  q(`UPDATE produse SET categorie_materie = 'Rutest Granulă LDPE' WHERE id IN (${KG}, ${K2})`);
  let r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("formularul: cantitatea e text (primește virgulă) și are lista de unități", r.cod === 200 && /<input name="cantitate" inputmode="decimal"[^>]*data-cantitate-reteta/.test(r.corp) && r.corp.includes("data-um-reteta") && r.corp.includes('<option value="g">g</option>') && !/type="number"[^>]*name="cantitate"/.test(r.corp), r.cod);
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: String(KG), cantitate: "20", um: "g" } });
  egal("20 g dintr-o materie ținută în kg: în bază 0,02 kg, cu „20 g” alături", rand(FIN, KG), [0.02, 20, "g"]);
  r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("fișa arată „20 g” și „= 0,02 kg”", /20 g <span[^>]*data-egal-in-um>= 0,02 kg</.test(r.corp), (r.corp.match(/Rutest granulă LDPE[\s\S]{0,300}/) || [""])[0]);
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: String(BUC), cantitate: "0,5", um: "kg" } });
  bine("kg pentru o componentă ținută în bucăți: refuzat, cu motivul; nimic scris", /categorie_eroare=/.test(unde(r)) && /buc/.test(decodeURIComponent(unde(r))) && rand(FIN, BUC) === null, unde(r));
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: String(BUC), cantitate: "1,5", um: "" } });
  egal("cu virgulă, în unitatea produsului", rand(FIN, BUC), [1.5, null, null]);
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:Rutest Granulă LDPE", cantitate: "25", um: "g" } });
  egal("și pe rândul pus pe o categorie: același rând, 0,025 kg, „25 g”", [/categorie_ok=/.test(unde(r)), rand(FIN, KG)], [true, [0.025, 25, "g"]]);

  console.log("\n── Din pagina rețetei ───────────────────────────────────────");
  r = await cer("post", `/productie/retete/${FIN}/adauga`, ADMIN, { body: { componenta_id: String(ML), cantitate: "35 cm", um: "" } });
  egal("unitatea scrisă lângă număr: 35 cm dintr-o bandă ținută în ml (metri)", [unde(r), rand(FIN, ML)], [`/productie/retete/${FIN}`, [0.35, 35, "cm"]]);
  r = await cer("post", `/productie/retete/${FIN}/adauga`, ADMIN, { body: { componenta_id: String(ML), cantitate: "2", um: "kg" } });
  bine("…iar kg pentru bandă e refuzat", /eroare=/.test(unde(r)) && JSON.stringify(rand(FIN, ML)) === JSON.stringify([0.35, 35, "cm"]), unde(r));
  r = await cer("get", `/productie/retete/${FIN}`, ADMIN, { query: {} });
  bine("pagina: căsuța are ce a scris omul (35), unitatea aleasă (cm) și „= 0,35 ml”; formularul de adăugare are unitățile", r.cod === 200 && new RegExp(`data-cantitate-componenta="${ML}"[\\s\\S]{0,400}name="cantitate" inputmode="decimal" value="35"`).test(r.corp) && r.corp.includes('<option value="cm" selected>cm</option>') && /data-egal-in-um>= 0,35 ml</.test(r.corp) && r.corp.includes("data-cantitate-reteta"), r.cod);
  r = await cer("post", `/productie/retete/${FIN}/cantitate`, ADMIN, { body: { componenta_id: String(ML), cantitate: "0,4", um: "" } });
  egal("schimbată în unitatea produsului: 0,4 ml, fără altă unitate", rand(FIN, ML), [0.4, null, null]);
  r = await cer("post", `/productie/retete/${FIN}/cantitate`, ADMIN, { body: { componenta_id: String(ML), cantitate: "400", um: "mm" } });
  egal("aceeași cantitate, scrisă acum în mm: rămâne 0,4, dar se ține minte „400 mm”", rand(FIN, ML), [0.4, 400, "mm"]);
  r = await cer("post", `/productie/retete/${FIN}/cantitate`, ADMIN, { body: { componenta_id: String(ML), cantitate: "0", um: "" } });
  bine("zero: refuzat", /eroare=/.test(unde(r)) && JSON.stringify(rand(FIN, ML)) === JSON.stringify([0.4, 400, "mm"]));

  console.log("\n── Rețetă nouă ──────────────────────────────────────────────");
  r = await cer("get", "/productie/retete/noua", ADMIN, { query: {} });
  bine("fiecare ingredient are lista de unități", r.cod === 200 && r.corp.includes('name="um_1"') && r.corp.includes('name="um_2"'), r.cod);
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: `#${FIN2} Rutest sac 120 l`, ing_1: `#${KG} Rutest granulă LDPE`, cant_1: "30", um_1: "g", ing_2: `#${BUC} Rutest tub carton`, cant_2: "0,5" } });
  egal("rețeta nouă: 30 g → 0,03 kg și 0,5 buc", [rand(FIN2, KG), rand(FIN2, BUC)], [[0.03, 30, "g"], [0.5, null, null]]);
  q(`DELETE FROM retete_componente WHERE produs_id = ${FIN2}`);
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: `#${FIN2} Rutest sac 120 l`, ing_1: `#${BUC} Rutest tub carton`, cant_1: "2", um_1: "kg" } });
  bine("unitate nepotrivită: nimic scris, iar ce s-a ales rămâne în formular", /eroare=/.test(unde(r)) && unde(r).includes("um_1=kg") && rand(FIN2, BUC) === null, unde(r).slice(0, 200));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
