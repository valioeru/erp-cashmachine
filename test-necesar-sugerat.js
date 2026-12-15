"use strict";
// Reteta noua cu ingrediente pe aceeasi pagina si materia prima propusa pe comanda de productie (ultimul consum + 10%).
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
for (const m of ["retete", "productie"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- corpul testului: rețeta nouă cu ingrediente și materia primă propusă pe comanda de producție ----
const NS = require(path.join(RAD, "lib", "necesar-sugerat.js"));
const ADMIN = { id: 98901, nume: "Ns Admin", rol: "admin" };
const PF = 98911, PN = 98912, M1 = 98921, M2 = 98922, M3 = 98923, M4 = 98924;
const CPV = 98931, CPN = 98932, CPX = 98933, CPF = 98934;

function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'NST-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id IN (${CPV}, ${CPN}, ${CPX}, ${CPF})`);
  q(`DELETE FROM comenzi_productie WHERE id IN (${CPV}, ${CPN}, ${CPX}, ${CPF})`);
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PF}, ${PN})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PF}, ${PN})`);
  q(`DELETE FROM produse WHERE id IN (${PF}, ${PN}, ${M1}, ${M2}, ${M3}, ${M4})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
// Un palet de materie, scos din depozit pe o comandă de producție (ieșire întreagă).
const scos = (cod, produs, nume, c, um, cp) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, data_iesire) VALUES ('${cod}', ${produs}, '${nume}', ${c}, ${c}, '${um}', '2026-11-01', 'L-${cod}', 4, '2026-11-20') RETURNING id`));
  q(`INSERT INTO ct_iesiri (palet_id, destinatie, data, comanda_productie_id) VALUES (${id}, 'productie', '2026-11-20 10:00:00', ${cp})`);
};
const peStoc = (cod, produs, nume, c, um) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, categorie) VALUES ('${cod}', ${produs}, '${nume}', ${c}, ${c}, '${um}', '2026-12-01', 'L-${cod}', 4, 'materie primă') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${produs}, '${nume}', ${c}, '${um}', 'L-${cod}', 4)`);
};

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'ns${ADMIN.id}@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PF}, 'NS-PF', 'Ns pungă finită', 'buc'), (${PN}, 'NS-PN', 'Ns produs nou', 'buc'), (${M1}, 'NS-M1', 'Ns granulă', 'kg'), (${M2}, 'NS-M2', 'Ns colorant', 'kg'), (${M3}, 'NS-M3', 'Ns cutie', 'buc'), (${M4}, 'NS-M4', 'Ns aditiv', 'kg')`);
  let r;

  console.log("\n── Rețeta nouă: produsul și ingredientele pe aceeași pagină ──");
  r = await cer("get", "/productie/retete/noua", ADMIN, {});
  bine("formularul are produsul, rândurile de ingrediente și drumul spre Produs nou", r.cod === 200 && r.corp.includes("data-ingrediente-reteta") && r.corp.includes('name="ing_1"') && r.corp.includes('name="cant_10"') && r.corp.includes("data-produs-inexistent") && r.corp.includes('href="/produse/nou-cu-cod"'), r.cod);
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: "Un produs care nu există", ing_1: `#${M1} · Ns granulă`, cant_1: "0,5" } });
  bine("produsul care nu există nu primește rețetă: întâi se creează în Produse, iar ce s-a scris nu se pierde", /eroare=/.test(unde(r)) && /Produse/.test(decodeURIComponent(unde(r))) && /cant_1=0%2C5/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM retete_componente WHERE produs_id = ${PF}`)) === 0, unde(r).slice(0, 200));
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: `#${PF} · Ns pungă finită`, ing_1: `#${M1} · Ns granulă`, cant_1: "0,5", ing_2: "ceva scris de mână", cant_2: "1" } });
  bine("un ingredient nealeș din listă oprește tot: nu se scrie jumătate de rețetă", /Ingredientul\+2/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM retete_componente WHERE produs_id = ${PF}`)) === 0, unde(r).slice(0, 160));
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: `#${PF} · Ns pungă finită`, ing_1: `#${M1} · Ns granulă`, cant_1: "" } });
  bine("ingredient fără cantitate: spune care", /Ingredientul\+1/.test(unde(r)) && /mai\+mare\+ca\+zero/.test(unde(r)), unde(r).slice(0, 200));
  r = await cer("post", "/productie/retete/noua", ADMIN, { body: { produs: `#${PF} · Ns pungă finită`, ing_1: `#${M1} · Ns granulă`, cant_1: "0,5", ing_3: `#${M2} · Ns colorant`, cant_3: "0.01", ing_4: `#${M3} · Ns cutie`, cant_4: "0,002" } });
  egal("rețeta se salvează cu toate ingredientele, pe unitate de produs, cu istoric", [new RegExp(`/productie/retete/${PF}\\?ok=`).test(unde(r)), q(`SELECT componenta_id, cantitate FROM retete_componente WHERE produs_id = ${PF} ORDER BY componenta_id`).map((x) => [Number(x.componenta_id), Number(x.cantitate)]), Number(unul(`SELECT COUNT(*) FROM retete_istoric WHERE produs_id = ${PF} AND fel = 'adaugat'`))], [true, [[M1, 0.5], [M2, 0.01], [M3, 0.002]], 3]);
  q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${PN}, ${M1}, 0.2), (${PN}, ${M3}, 0.01)`);

  console.log("\n── Cât se cere din depozit ─────────────────────────────────");
  egal("cantitatea comenzii se citește și cu punct la mii, și cu unitate", [NS.cantitateDinText("5.000 buc"), NS.cantitateDinText("1 250,5 kg"), NS.cantitateDinText("800"), NS.cantitateDinText("vezi comanda")], [5000, 1250.5, 800, 0]);
  egal("rotunjirea e mereu în sus: bucăți întregi, kilograme la o zecimală sub 50, la întreg peste", [NS.rotunjit(10.01, "buc"), NS.rotunjit(12.34, "kg"), NS.rotunjit(660.2, "kg"), NS.rotunjit(0, "kg")], [11, 12.4, 661, 0]);
  // Comanda veche a pungii: 1.000 buc, s-au folosit 600 kg granulă (două paleți), 9 kg colorant și 20 kg aditiv care nu e în rețetă.
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, produs_id, cost_loturi_cantitate) VALUES (${CPV}, 'NS-VECHE', 'Ns pungă', '1000', 'buc', 'finalizata', ${PF}, 1000)`);
  scos("NST-A", M1, "Ns granulă", 400, "kg", CPV); scos("NST-B", M1, "Ns granulă", 200, "kg", CPV); scos("NST-C", M2, "Ns colorant", 9, "kg", CPV); scos("NST-D", M4, "Ns aditiv", 20, "kg", CPV);
  peStoc("NST-S1", M1, "Ns granulă", 5000, "kg");
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, produs_id) VALUES (${CPN}, 'NS-NOUA', 'Ns pungă', '2.000 buc', 'buc', 'noua', ${PF})`);
  const cp = (id) => q(`SELECT * FROM comenzi_productie WHERE id = ${id}`)[0];
  let p = await NS.pentru(cp(CPN));
  const de = (id) => p.find((x) => x.produs_id === id);
  egal("cu istoric: ultimul consum, raportat la cantitatea de acum, plus 10% (600 kg la 1.000 buc → 1.320 kg la 2.000)", [de(M1).sursa, de(M1).sugerat, de(M1).cantitate, /NS-VECHE/.test(de(M1).de_ce), /600 kg/.test(de(M1).de_ce)], ["istoric", 1320, "1.320 kg", true, true]);
  egal("colorantul: 9 kg → 18 kg → 19,8 kg", [de(M2).sursa, de(M2).sugerat], ["istoric", 19.8]);
  egal("ingredientul din rețetă nefolosit data trecută se estimează din rețetă: 0,002 × 2.000 + 10%, bucăți întregi", [de(M3).sursa, de(M3).sugerat, de(M3).cantitate], ["estimare", 5, "5 buc"]);
  egal("ce s-a folosit data trecută și nu e în rețetă apare și el, marcat", [de(M4).sursa, de(M4).in_reteta, de(M4).sugerat], ["istoric", false, 44]);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, produs_id) VALUES (${CPX}, 'NS-PRODUS-NOU', 'Ns nou', '500', 'buc', 'noua', ${PN})`);
  p = await NS.pentru(cp(CPX));
  egal("produs nou, fără istoric: totul e estimat din rețetă, cu 10% în plus", p.map((x) => [x.produs_id, x.sursa, x.sugerat]), [[M1, "estimare", 110], [M3, "estimare", 6]]);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, produs_id) VALUES (${CPF}, 'NS-FARA', 'Ns nou', 'vezi comanda', 'buc', 'noua', ${PN})`);
  p = await NS.pentru(cp(CPF));
  egal("fără cantitate pe comandă nu se inventează nimic: ingredientele apar fără cifră", p.map((x) => [x.sursa, x.cantitate]), [["fara", ""], ["fara", ""]]);

  console.log("\n── Pe comanda de producție ─────────────────────────────────");
  r = await cer("get", `/productie/${CPN}`, ADMIN, {});
  const bloc = r.corp.slice(r.corp.indexOf("data-materie-propusa"));
  bine("pagina comenzii arată propunerea: ingredientele, cantitățile, de unde vin și ce e pe stoc", r.cod === 200 && r.corp.includes("data-materie-propusa") && bloc.includes(`data-propunere="${M1}"`) && bloc.includes('value="1.320 kg"') && bloc.includes("din istoric") && bloc.includes("estimare") && bloc.includes("nu e în rețetă") && bloc.includes("pe stoc 5.000 kg") && bloc.includes("nu e pe stoc") && bloc.includes("data-cere-tot"), r.cod);
  r = await cer("post", `/productie/${CPN}/materie`, ADMIN, { body: { materie_produs_id: String(M2), cantitate: "25 kg" } });
  egal("„Cere” pe un rând pune materia pe comandă cu cantitatea scrisă de om", q(`SELECT materie_produs_id, materie_cantitate FROM comenzi_productie WHERE id = ${CPN}`).map((x) => [Number(x.materie_produs_id), x.materie_cantitate]), [[M2, "25 kg"]]);
  r = await cer("post", `/productie/${CPN}/materie-propuse`, ADMIN, { body: {} });
  egal("„Cere tot ce e propus” le adaugă pe celelalte cu cantitățile propuse, fără s-o dubleze pe cea cerută deja", [/ok_materie=/.test(unde(r)) && /3%20materii/.test(unde(r)), q(`SELECT produs_id, cantitate FROM comenzi_productie_materii WHERE comanda_productie_id = ${CPN} ORDER BY produs_id`).map((x) => [Number(x.produs_id), x.cantitate]), q(`SELECT materie_cantitate FROM comenzi_productie WHERE id = ${CPN}`)[0].materie_cantitate], [true, [[M1, "1.320 kg"], [M3, "5 buc"], [M4, "44 kg"]], "25 kg"]);
  r = await cer("get", `/productie/${CPN}`, ADMIN, {});
  bine("după ce totul e cerut, propunerea dispare de pe pagină", r.cod === 200 && !r.corp.includes("data-materie-propusa"), r.cod);
  r = await cer("post", `/productie/${CPF}/materie-propuse`, ADMIN, { body: {} });
  bine("unde nu e nicio cantitate de propus, butonul spune că trebuie scrisă de mână", /eroare_materie=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM comenzi_productie_materii WHERE comanda_productie_id = ${CPF}`)) === 0, unde(r).slice(0, 120));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
