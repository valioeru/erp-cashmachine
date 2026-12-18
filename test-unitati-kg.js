"use strict";
// „kg" mereu cu litere mici și recepția scrisă în tone în loc de kilograme (Vali, 18.12.2026; lib/unitati-masura.js).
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



let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
const titlu = (t) => console.log("\n── " + t + " " + "─".repeat(Math.max(3, 58 - t.length)));
const rot = (v, z) => { const k = Math.pow(10, z == null ? 2 : z); return Math.round(Number(v) * k) / k; };

const UM = require(path.join(RAD, "lib", "unitati-masura.js"));
const NUMAR = "REC-KGTEST-1", NUMAR2 = "REC-KGTEST-2";
const PR = 99701, PR2 = 99731, CF = 99702, CFL = 99703, R1 = 99704, R2 = 99705, RL1 = 99706, RL2 = 99707;
const PA = 99711, PB = 99712, PC = 99713, PD = 99714; // paleți
const IA = 99721; // ieșirea paletului A

function curata() {
  const pal = [PA, PB, PC, PD].join(",");
  q(`DELETE FROM ct_palet_corectii WHERE palet_id IN (${pal})`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${pal}))`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (${pal})`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${pal})`);
  q(`DELETE FROM ct_paleti WHERE id IN (${pal})`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (${R1},${R2})`);
  q(`DELETE FROM receptii WHERE id IN (${R1},${R2})`);
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id = ${CF}`);
  q(`DELETE FROM comenzi_furnizor WHERE id = ${CF}`);
  q(`DELETE FROM produse WHERE id IN (${PR},${PR2})`);
}
const um = (tabel, id) => unul(`SELECT um FROM ${tabel} WHERE id = ${id}`);
const pret = (tabel, id) => rot(unul(`SELECT pret_unitar FROM ${tabel} WHERE id = ${id}`), 6);

(async () => {
  curata();

  titlu("Unitatea cum se salvează");
  egal("KG, Kg, « kg » → kg", ["KG", "Kg", " kg ", "kg"].map(UM.umCurata), ["kg", "kg", "kg", "kg"]);
  egal("restul rămân cum sunt scrise", ["tonă", "buc", "Role", "", null, "kgs"].map(UM.umCurata), ["tonă", "buc", "Role", "", "", "kgs"]);

  titlu("Paza din bază: „KG” se salvează „kg”");
  await UM.paza(async (sql) => { q(sql); });
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'KGT-1', 'Kgtest granule', 'KG')`);
  egal("produsul scris cu KG are kg", unul(`SELECT unitate_masura FROM produse WHERE id = ${PR}`), "kg");
  q(`UPDATE produse SET unitate_masura = ' Kg ' WHERE id = ${PR}`);
  egal("…și la modificare", unul(`SELECT unitate_masura FROM produse WHERE id = ${PR}`), "kg");
  q(`UPDATE produse SET unitate_masura = 'tonă' WHERE id = ${PR}`);
  egal("altă unitate rămâne cum e scrisă", unul(`SELECT unitate_masura FROM produse WHERE id = ${PR}`), "tonă");
  q(`INSERT INTO ct_paleti (id, cod, data_intrare, um, cantitate, pret_unitar) VALUES (${PD}, 'KGT-D', '2026-12-18', 'KG', 10, 5)`);
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, pret_unitar) VALUES (${PD}, ${PR}, 10, 'KG', 5)`);
  egal("paletul și linia lui scrise cu KG au kg", [um("ct_paleti", PD), unul(`SELECT um FROM ct_palet_linii WHERE palet_id = ${PD}`)], ["kg", "kg"]);
  q(`UPDATE ct_palet_linii SET um = 'Buc' WHERE palet_id = ${PD}`);
  egal("„Buc” nu e atins", unul(`SELECT um FROM ct_palet_linii WHERE palet_id = ${PD}`), "Buc");
  const cuPaza = Number(unul("SELECT COUNT(*) FROM pg_trigger WHERE tgname = 'kg_mic'"));
  const cuUm = Number(unul("SELECT COUNT(*) FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE' WHERE c.table_schema = 'public' AND c.data_type = 'text' AND (c.column_name = 'um' OR (c.table_name = 'produse' AND c.column_name = 'unitate_masura'))"));
  bine(`paza e pe toate cele ${cuUm} tabele cu unitate de măsură`, cuPaza === cuUm && cuUm >= 20, cuPaza + " din " + cuUm);
  for (const t of ["ct_paleti", "ct_palet_linii", "ct_iesiri_linii", "receptii_linii", "comenzi_furnizor_linii", "comenzi_linii", "produse", "avize_linii"]) {
    bine("paza e pe " + t, Number(unul(`SELECT COUNT(*) FROM pg_trigger g JOIN pg_class k ON k.oid = g.tgrelid WHERE g.tgname = 'kg_mic' AND k.relname = '${t}'`)) === 1);
  }
  // Ce era deja scris „KG" înainte de pază se îndreaptă la rularea ei.
  q("ALTER TABLE ct_paleti DISABLE TRIGGER kg_mic");
  q(`UPDATE ct_paleti SET um = 'KG' WHERE id = ${PD}`);
  q("ALTER TABLE ct_paleti ENABLE TRIGGER kg_mic");
  egal("un rând vechi, scris KG înainte de pază", um("ct_paleti", PD), "KG");
  await UM.paza(async (sql) => { q(sql); });
  egal("…e îndreptat la rularea pazei", um("ct_paleti", PD), "kg");
  q("DROP TRIGGER kg_mic ON produse");
  await UM.paza(async (sql) => { q(sql); });
  bine("paza scoasă de pe produse e pusă la loc", Number(unul("SELECT COUNT(*) FROM pg_trigger g JOIN pg_class k ON k.oid = g.tgrelid WHERE g.tgname = 'kg_mic' AND k.relname = 'produse'")) === 1);
  egal("paza se poate rula din nou fără să dubleze nimic", Number(unul("SELECT COUNT(*) FROM pg_trigger WHERE tgname = 'kg_mic'")), cuPaza);

  titlu("Recepția scrisă în tone în loc de kilograme");
  q(`INSERT INTO comenzi_furnizor (id, status, moneda) VALUES (${CF}, 'trimisa', 'EUR')`);
  q(`INSERT INTO comenzi_furnizor_linii (id, comanda_id, produs_id, denumire, cantitate, um, pret_unitar) VALUES (${CFL}, ${CF}, ${PR}, 'Kgtest granule', 2750, 'tonă', 1380)`);
  // Aceeași comandă: o linie a aceluiași produs nelegată de rândul recepției și una cu alt produs, chiar în tone.
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR2}, 'KGT-2', 'Kgtest alt produs', 'tonă')`);
  q(`INSERT INTO comenzi_furnizor_linii (id, comanda_id, produs_id, denumire, cantitate, um, pret_unitar) VALUES (${CFL + 20}, ${CF}, ${PR}, 'Kgtest granule, a doua linie', 500, 'tonă', 1400), (${CFL + 21}, ${CF}, ${PR2}, 'Kgtest alt produs', 4, 'tonă', 900)`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, comanda_furnizor_id) VALUES (${R1}, '${NUMAR}', 'furnizor', 'finalizata', ${CF}), (${R2}, '${NUMAR2}', 'furnizor', 'finalizata', NULL)`);
  q(`INSERT INTO receptii_linii (id, receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, pret_unitar, comanda_furnizor_linie_id) VALUES (${RL1}, ${R1}, ${PR}, 2750, 2750, 'tonă', 7382.448, ${CFL}), (${RL2}, ${R2}, ${PR}, 3, 3, 'tonă', 7000, NULL)`);
  // A: plecat în producție, încă pe tonă cu prețul pe tonă. B: pe raft, corectat din pagină (linia pe kg, prețul pe kg), antetul rămas pe tonă.
  q(`INSERT INTO ct_paleti (id, cod, data_intrare, data_iesire, um, cantitate, cantitate_intrare, pret_unitar, receptie_id, receptie_linie_id, produs_id) VALUES
       (${PA}, 'KGT-A', '2026-12-17', '2026-12-17', 'tonă', 0, 1375, 7382.448, ${R1}, ${RL1}, ${PR}),
       (${PB}, 'KGT-B', '2026-12-17', NULL, 'tonă', 1375, 1375, 7.381758, ${R1}, ${RL1}, ${PR}),
       (${PC}, 'KGT-C', '2026-12-17', NULL, 'tonă', 3, 3, 7000, ${R2}, ${RL2}, ${PR})`);
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, pret_unitar) VALUES (${PA}, ${PR}, 0, 'tonă', 7382.448), (${PB}, ${PR}, 1375, 'kg', 7.381758), (${PC}, ${PR}, 3, 'tonă', 7000)`);
  q(`INSERT INTO ct_iesiri (id, palet_id, destinatie, data, cost) VALUES (${IA}, ${PA}, 'productie', '2026-12-17', 10150866)`);
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um, pret_unitar) VALUES (${IA}, ${PR}, 1375, 'tonă', 7382.448)`);
  const valoareRec = (rec) => rot(unul(`SELECT SUM(COALESCE(cantitate_intrare, cantitate) * COALESCE(pret_unitar, 0)) FROM ct_paleti WHERE receptie_id = ${rec}`));
  bine("înainte: recepția face peste 10 milioane", valoareRec(R1) > 10000000, valoareRec(R1));

  egal("recepția care nu există nu schimbă nimic", await UM.receptieDinToneInKg(db, "REC-NU-EXISTA"), { gasita: false });
  const r = await UM.receptieDinToneInKg(db, NUMAR, { cine: "test", motiv: "scrisă în tone" });
  bine("recepția e găsită", r.gasita === true && r.receptie_id === R1, JSON.stringify(r));
  egal("paletul plecat în producție: kg, prețul împărțit la 1.000", [um("ct_paleti", PA), pret("ct_paleti", PA)], ["kg", 7.382448]);
  egal("linia lui: kg, prețul împărțit la 1.000", [unul(`SELECT um FROM ct_palet_linii WHERE palet_id = ${PA}`), rot(unul(`SELECT pret_unitar FROM ct_palet_linii WHERE palet_id = ${PA}`), 6)], ["kg", 7.382448]);
  egal("costul ieșirii lui: 10.150.866 → 10.150,87", rot(unul(`SELECT cost FROM ct_iesiri WHERE id = ${IA}`)), 10150.87);
  egal("linia ieșirii: kg, prețul împărțit la 1.000, cantitatea neatinsă", q(`SELECT um, pret_unitar, cantitate FROM ct_iesiri_linii WHERE iesire_id = ${IA}`).map((x) => [x.um, rot(x.pret_unitar, 6), Number(x.cantitate)])[0], ["kg", 7.382448, 1375]);
  egal("paletul corectat deja din pagină: antetul trece pe kg, prețul lui rămâne", [um("ct_paleti", PB), pret("ct_paleti", PB)], ["kg", 7.381758]);
  egal("…și linia lui rămâne cum era", q(`SELECT um, pret_unitar, cantitate FROM ct_palet_linii WHERE palet_id = ${PB}`).map((x) => [x.um, rot(x.pret_unitar, 6), Number(x.cantitate)])[0], ["kg", 7.381758, 1375]);
  egal("rândul recepției: kg, 7,382448, cantitatea neatinsă", q(`SELECT um, pret_unitar, cantitate_primita FROM receptii_linii WHERE id = ${RL1}`).map((x) => [x.um, rot(x.pret_unitar, 6), Number(x.cantitate_primita)])[0], ["kg", 7.382448, 2750]);
  egal("linia comenzii la furnizor: 2.750 kg × 1,38", q(`SELECT um, pret_unitar, cantitate FROM comenzi_furnizor_linii WHERE id = ${CFL}`).map((x) => [x.um, rot(x.pret_unitar, 6), Number(x.cantitate)])[0], ["kg", 1.38, 2750]);
  egal("linia aceluiași produs, nelegată de recepție, trece și ea pe kg", [um("comenzi_furnizor_linii", CFL + 20), pret("comenzi_furnizor_linii", CFL + 20)], ["kg", 1.4]);
  egal("linia altui produs de pe aceeași comandă rămâne în tone", [um("comenzi_furnizor_linii", CFL + 21), pret("comenzi_furnizor_linii", CFL + 21)], ["tonă", 900]);
  egal("valoarea recepției din note: 10.150,87 + 10.149,92", valoareRec(R1), 20300.78);
  egal("altă recepție, tot pe tonă, nu e atinsă", [um("ct_paleti", PC), pret("ct_paleti", PC), um("receptii_linii", RL2), pret("receptii_linii", RL2), unul(`SELECT um FROM ct_palet_linii WHERE palet_id = ${PC}`)], ["tonă", 7000, "tonă", 7000, "tonă"]);
  egal("pe paleții schimbați rămâne scris ce s-a făcut", q(`SELECT palet_id, camp, vechi, nou, creat_de FROM ct_palet_corectii WHERE palet_id IN (${PA},${PB},${PC}) ORDER BY palet_id`).map((x) => [Number(x.palet_id), x.camp, x.vechi, x.nou, x.creat_de]), [[PA, "um", "tonă", "kg", "test"], [PB, "um", "tonă", "kg", "test"]]);

  const r2 = await UM.receptieDinToneInKg(db, NUMAR, { cine: "test" });
  egal("a doua rulare nu mai schimbă nimic", [pret("ct_paleti", PA), pret("ct_paleti", PB), rot(unul(`SELECT cost FROM ct_iesiri WHERE id = ${IA}`)), pret("receptii_linii", RL1), pret("comenzi_furnizor_linii", CFL), Number(unul(`SELECT COUNT(*) FROM ct_palet_corectii WHERE palet_id IN (${PA},${PB})`))], [7.382448, 7.381758, 10150.87, 7.382448, 1.38, 2]);
  bine("…și spune că n-a avut ce", !r2.paleti && !r2.receptie_linii && !r2.comanda_linii, JSON.stringify(r2));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 2 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
