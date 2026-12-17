"use strict";
// Prețul de intrare completat singur pe paleții fără preț (Vali, 14.12.2026).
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
for (const m of ["ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const PC = require(path.join(RAD, "lib", "pret-completare.js"));
const DEP = { id: 99902, nume: "Pc Depozit", rol: "depozit" };
const AGENT = { id: 99903, nume: "Pc Agent", rol: "vanzari", sectiuni: "/crm" };
// Produse: 99911 cu rețetă, 99912 cumpărat (alt palet cu preț), 99913 doar în recepție, 99914 doar în comandă (EUR),
// 99915 preț pe altă unitate, 99916 nimic știut, 99917 rețetă pe lot (nefiresc), 99918 preț de achiziție pe produs, 99919 scris de om.
const P = (n) => 99910 + n;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'PCT-%'`).map((x) => Number(x.id));
  if (ids.length) { q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${ids.join(",")})`); q(`DELETE FROM ct_paleti WHERE id IN (${ids.join(",")})`); }
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (SELECT id FROM receptii WHERE numar LIKE 'PCT-%')`);
  q(`DELETE FROM receptii WHERE numar LIKE 'PCT-%'`);
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (SELECT id FROM comenzi_furnizor WHERE numar LIKE 'PCT-%')`);
  q(`DELETE FROM comenzi_furnizor WHERE numar LIKE 'PCT-%'`);
  q(`DELETE FROM produse WHERE id BETWEEN 99911 AND 99919`);
}
let nrPalet = 0;
function palet(produs, cant, um, pret, sursa, extra) {
  const cod = `PCT-${++nrPalet}`;
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare, pret_unitar, pret_sursa${extra ? ", " + Object.keys(extra).join(", ") : ""}) VALUES ('${cod}', ${produs}, ${cant}, ${cant}, '${um}', '2031-01-0${(nrPalet % 9) + 1}', ${pret == null ? "NULL" : pret}, ${lit(sursa || null)}${extra ? ", " + Object.values(extra).map(lit).join(", ") : ""})`);
  const id = Number(unul(`SELECT id FROM ct_paleti WHERE cod = '${cod}'`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, pret_unitar, pret_sursa) VALUES (${id}, ${produs}, ${cant}, '${um}', ${pret == null ? "NULL" : pret}, ${lit(sursa || null)})`);
  return id;
}
const linia = (id) => { const x = q(`SELECT pret_unitar, pret_sursa FROM ct_palet_linii WHERE palet_id = ${id}`)[0]; return [x.pret_unitar === "" || x.pret_unitar == null ? null : Number(x.pret_unitar), x.pret_sursa || null]; };

(async () => {
  curata();
  q(`INSERT INTO produse (id, denumire, unitate_masura, cost_reteta, cost_reteta_lipsa, pret_vanzare, pret_achizitie) VALUES
     (${P(1)}, 'Pc Folie făcută de noi', 'rola', 12.5, 0, 20, NULL), (${P(2)}, 'Pc Carton cumpărat', 'buc', NULL, NULL, NULL, NULL),
     (${P(3)}, 'Pc Jumbo din recepție', 'kg', NULL, NULL, NULL, NULL), (${P(4)}, 'Pc Granulă din comandă', 'kg', NULL, NULL, NULL, NULL),
     (${P(5)}, 'Pc Marfă pe altă unitate', 'kg', NULL, NULL, NULL, 7.44), (${P(6)}, 'Pc Marfă neștiută', 'buc', NULL, NULL, NULL, NULL),
     (${P(7)}, 'Pc Sac cu rețetă pe lot', 'buc', 2020, 0, 2.5, NULL), (${P(8)}, 'Pc Bandă cu preț pe produs', 'buc', NULL, NULL, NULL, 3.2),
     (${P(9)}, 'Pc Marfă cu preț de om', 'buc', 1, 0, NULL, NULL)`);
  q(`INSERT INTO receptii (numar, sursa, stare, data, creata_la) VALUES ('PCT-R1', 'furnizor', 'finalizata', '2031-01-05', '2031-01-05 10:00')`);
  const R1 = Number(unul(`SELECT id FROM receptii WHERE numar = 'PCT-R1'`));
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, um, pret_unitar, stare) VALUES (${R1}, ${P(3)}, 100, 'kg', 6.1, 'primita'), (${R1}, ${P(2)}, 10, 'buc', 9.99, 'primita')`);
  const RL3 = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${R1} AND produs_id = ${P(3)}`));
  q(`INSERT INTO comenzi_furnizor (numar, data, status, moneda, curs) VALUES ('PCT-C1', '2031-01-03', 'trimisa', 'EUR', 5)`);
  const C1 = Number(unul(`SELECT id FROM comenzi_furnizor WHERE numar = 'PCT-C1'`));
  q(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar) VALUES (${C1}, ${P(4)}, 'Pc Granulă din comandă', 500, 'kg', 1.2)`);

  const a1 = palet(P(1), 40, "rola", null);
  const a2cu = palet(P(2), 100, "buc", 4.5, "scris la intrare");
  const a2 = palet(P(2), 60, "bucăți", null);
  const a3 = palet(P(3), 80, "kg", null, null, { receptie_linie_id: RL3 });
  const a3b = palet(P(3), 20, "kg", null);
  const a4 = palet(P(4), 300, "kg", null);
  const a5 = palet(P(5), 776, "rola", null);
  const a6 = palet(P(6), 5, "buc", null);
  const a7 = palet(P(7), 5000, "buc", null);
  const a8 = palet(P(8), 10, "buc", null);
  const a9 = palet(P(9), 10, "buc", 77, "scris la intrare");
  const iesit = palet(P(1), 5, "rola", null, null, { data_iesire: "2031-01-09" });

  console.log("\n── Ce s-ar completa (fără să scrie) ────────────────────────");
  const pr = await PC.propune({ doarPeStoc: true });
  const ale = pr.deScris.filter((x) => x.produs_id >= 99911 && x.produs_id <= 99919), nu = pr.ramase.filter((x) => x.produs_id >= 99911 && x.produs_id <= 99919);
  egal("pe stoc: 6 rânduri primesc preț, 3 rămân de pus de mână; paletul ieșit nu intră la „pe stoc”", [ale.length, nu.length, ale.some((x) => x.palet_id === iesit)], [6, 3, false]);
  egal("nimic scris încă", linia(a1), [null, null]);

  console.log("\n── Completarea ─────────────────────────────────────────────");
  const r = await PC.completeaza({});
  bine("întoarce câte a scris și ce a rămas, pe produs, cu motiv", r.scrise >= 7 && r.ramase >= 3 && r.peProdus.some((x) => x.produs_id === P(6) && /nu știe niciun preț/.test(x.motiv)), JSON.stringify(r).slice(0, 300));
  egal("ce facem noi: costul din rețetă", linia(a1), [12.5, "costul din rețetă"]);
  egal("…și pe paletul deja ieșit, ca ieșirea lui să aibă cost", linia(iesit), [12.5, "costul din rețetă"]);
  egal("marfă cumpărată: ultimul preț de intrare de pe alt palet („buc” și „bucăți” sunt aceeași unitate), marcat estimat", [linia(a2)[0], /^estimat: ultimul preț de intrare al produsului \(paletul PCT-/.test(linia(a2)[1])], [4.5, true]);
  egal("paletul venit dintr-o recepție: prețul rândului ei", linia(a3), [6.1, "prețul din recepție PCT-R1"]);
  bine("alt palet cu aceeași marfă: prețul de pe paletul din recepție sau din ultima recepție, estimat", linia(a3b)[0] === 6.1 && /^estimat: /.test(linia(a3b)[1]), JSON.stringify(linia(a3b)));
  egal("doar în comanda la furnizor, în euro: la cursul comenzii", [linia(a4)[0], /^estimat: comanda la furnizor PCT-C1, 1,2 EUR la cursul comenzii$/.test(linia(a4)[1])], [6, true]);
  egal("prețul de achiziție de pe produs, când nu e altceva", linia(a8), [3.2, "preț de achiziție de pe produs"]);
  egal("preț pe kg, palet în role: NU se pune (ar fi greșit)", linia(a5), [null, null]);
  bine("…și motivul o spune", r.peProdus.some((x) => x.produs_id === P(5) && /e pe kg, paletul e în rola/.test(x.motiv)), JSON.stringify(r.peProdus.find((x) => x.produs_id === P(5))));
  egal("rețetă scrisă pe lot (2.020 lei la un sac vândut cu 2,5): NU se pune", linia(a7), [null, null]);
  bine("…cu motivul „de peste trei ori prețul de vânzare”", r.peProdus.some((x) => x.produs_id === P(7) && /de peste trei ori prețul de vânzare/.test(x.motiv)));
  egal("prețul scris de om rămâne neatins", linia(a9), [77, "scris la intrare"]);
  egal("antetul paletului primește același preț", [Number(unul(`SELECT pret_unitar FROM ct_paleti WHERE id = ${a1}`)), unul(`SELECT pret_sursa FROM ct_paleti WHERE id = ${a1}`)], [12.5, "costul din rețetă"]);
  const r2 = await PC.completeaza({});
  egal("a doua oară nu mai are ce scrie din test", (await PC.propune({})).deScris.filter((x) => x.produs_id >= 99911 && x.produs_id <= 99919).length, 0);
  bine("aceeași unitate scrisă altfel", PC.aceeasiUm("Buc.", "bucăți") && PC.aceeasiUm("role", "rola") && !PC.aceeasiUm("kg", "rola") && PC.aceeasiUm("", "kg"));

  console.log("\n── Prețul de intrare al produsului, doar din intrări reale ──");
  const COST = require(path.join(RAD, "lib", "cost.js"));
  await COST.recalculeazaIntrari();
  const pi = (id) => { const x = q(`SELECT pret_intrare, pret_intrare_sursa FROM produse WHERE id = ${id}`)[0]; return [x.pret_intrare === "" || x.pret_intrare == null ? null : Number(x.pret_intrare), x.pret_intrare_sursa || null]; };
  egal("marfa cu un palet intrat cu preț scris: prețul ei de intrare e cel de pe palet; paletul cu preț estimat nu intră la socoteală", pi(P(2)), [4.5, "FIFO: lotul care urmează din depozit — paletul PCT-2, intrat 03.01.2031"]);
  egal("produsul care are doar prețuri puse din rețetă sau estimate nu are preț de intrare (rețeta nu se hrănește din ea însăși)", pi(P(1))[0], null);
  // Din 15.12.2026: fără stoc, comandă sau intrare reală, rămâne prețul de achiziție de pe fișă.
  egal("…iar cel cu preț de achiziție pe fișă îl ia pe acela, cu sursa spusă", pi(P(8)), [3.2, "prețul de achiziție de pe fișa produsului (fără stoc, comandă sau intrare)"]);
  // Din 15.12.2026: fără marfă pe stoc, prețul vine din comanda la furnizor în curs (1,2 EUR × 5).
  egal("produsul fără stoc, dar comandat la furnizor, ia prețul comenzii", pi(P(4)), [6, "comanda la furnizor PCT-C1, 03.01.2031 (marfa nu e pe stoc)"]);
  egal("paletul venit din recepție, cu prețul recepției, e intrare reală", pi(P(3))[0], 6.1);
  const a2b = palet(P(2), 300, "buc", 6.5, "prețul din recepție PCT-R9");
  await COST.recalculeazaIntrari();
  egal("două intrări reale pe stoc: FIFO — prețul paletului mai vechi (4,5), nu media și nu ultimul intrat (6,5)", pi(P(2)), [4.5, "FIFO: lotul care urmează din depozit — paletul PCT-2, intrat 03.01.2031 (2 paleți pe stoc)"]);
  q(`UPDATE ct_paleti SET data_iesire = '2031-02-01' WHERE produs_id = ${P(2)} AND pret_unitar > 0 AND COALESCE(pret_sursa, '') NOT LIKE 'estimat:%'`);
  await COST.recalculeazaIntrari();
  bine("fără nimic pe stoc: prețul ultimei intrări, cu paletul și data ei", pi(P(2))[0] > 0 && /^ultima intrare în depozit: paletul PCT-/.test(pi(P(2))[1]), JSON.stringify(pi(P(2))));
  q(`UPDATE ct_paleti SET data_iesire = NULL WHERE produs_id = ${P(2)}`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id = ${a2b}`); q(`DELETE FROM ct_paleti WHERE id = ${a2b}`);
  // Rețeta se socotește din prețul de intrare al componentei, nu din prețul scris de mână pe produs.
  q(`UPDATE produse SET pret_achizitie = 99 WHERE id = ${P(2)}`);
  q(`DELETE FROM retete_componente WHERE produs_id = ${P(9)}`); q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${P(9)}, ${P(2)}, 2), (${P(9)}, ${P(6)}, 1)`);
  await COST.recalculeazaRetete();
  egal("costul rețetei: 2 × prețul de intrare (4,5), nu 2 × prețul scris pe produs (99); componenta fără intrare e numărată ca lipsă", q(`SELECT cost_reteta, cost_reteta_lipsa FROM produse WHERE id = ${P(9)}`).map((x) => [Number(x.cost_reteta), Number(x.cost_reteta_lipsa)]), [[9, 1]]);
  q(`DELETE FROM retete_componente WHERE produs_id = ${P(9)}`); q(`UPDATE produse SET pret_achizitie = NULL, cost_reteta = 1, cost_reteta_lipsa = 0 WHERE id IN (${P(2)}, ${P(9)})`); q(`UPDATE produse SET cost_reteta = NULL WHERE id = ${P(2)}`);

  console.log("\n── Factura furnizorului ────────────────────────────────────");
  q(`DELETE FROM facturi_linii WHERE factura_id = 99931`); q(`DELETE FROM facturi WHERE id = 99931`); q(`DELETE FROM parteneri WHERE id = 99930`);
  q(`INSERT INTO parteneri (id, nume, tip) VALUES (99930, 'Pc Furnizor SA', 'furnizor')`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, activ) VALUES (99931, 'X', 1, 99930, 'achizitie', '2031-01-06', 'emisa', 'PCF 77', 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (99931, NULL, 'pc marfă neștiută', 100, 1.85, 21)`);
  await PC.completeaza({});
  egal("produsul găsit pe factura furnizorului după denumire: prețul de pe ea", linia(a6), [1.85, "estimat: factura furnizorului PCF 77 (Pc Furnizor SA)"]);
  q(`UPDATE ct_palet_linii SET pret_unitar = NULL, pret_sursa = NULL WHERE palet_id = ${a6}`); q(`UPDATE ct_paleti SET pret_unitar = NULL, pret_sursa = NULL WHERE id = ${a6}`);
  q(`DELETE FROM facturi_linii WHERE factura_id = 99931`); q(`DELETE FROM facturi WHERE id = 99931`); q(`DELETE FROM parteneri WHERE id = 99930`);

  console.log("\n── Ca la marjă: prețul de vânzare × rata de cost ───────────");
  q(`UPDATE produse SET pret_vanzare = 10, cost_rata = 0.62 WHERE id = ${P(6)}`);
  await PC.completeaza({});
  egal("fără niciun preț știut, dar cu rată de cost din contabilitate: 62% din prețul de vânzare", [linia(a6)[0], /^estimat: rata de cost a produsului din contabilitate, 62% din prețul de vânzare de 10 lei$/.test(linia(a6)[1])], [6.2, true]);
  q(`UPDATE ct_palet_linii SET pret_unitar = NULL, pret_sursa = NULL WHERE palet_id = ${a6}`); q(`UPDATE ct_paleti SET pret_unitar = NULL, pret_sursa = NULL WHERE id = ${a6}`);
  q(`UPDATE produse SET cost_rata = NULL WHERE id = ${P(6)}`);
  const rataVeche = unul(`SELECT valoare FROM setari_app WHERE cheie = 'cost_rata_firma'`);
  q(`DELETE FROM setari_app WHERE cheie = 'cost_rata_firma'`); q(`INSERT INTO setari_app (cheie, valoare) VALUES ('cost_rata_firma', '0.7')`);
  require(path.join(RAD, "lib", "cost.js")).uitaRata();
  await PC.completeaza({});
  egal("fără rata produsului: rata firmei (70%)", [linia(a6)[0], /^estimat: rata de cost a firmei, 70% din prețul de vânzare de 10 lei$/.test(linia(a6)[1])], [7, true]);
  egal("paletul pe altă unitate decât produsul rămâne tot fără preț (prețul de vânzare e pe kg, paletul în role)", linia(a5), [null, null]);
  q(`DELETE FROM setari_app WHERE cheie = 'cost_rata_firma'`); if (rataVeche) q(`INSERT INTO setari_app (cheie, valoare) VALUES ('cost_rata_firma', ${lit(rataVeche)})`);
  require(path.join(RAD, "lib", "cost.js")).uitaRata();
  q(`UPDATE ct_palet_linii SET pret_unitar = NULL, pret_sursa = NULL WHERE palet_id = ${a6}`); q(`UPDATE ct_paleti SET pret_unitar = NULL, pret_sursa = NULL WHERE id = ${a6}`);
  q(`UPDATE produse SET pret_vanzare = NULL WHERE id = ${P(6)}`);

  console.log("\n── Pagina paleților fără preț ──────────────────────────────");
  let p = await cer("get", "/stocuri/ct-park/paleti", DEP, { query: { fara_pret: "1" } });
  bine("are butonul „Completează prețurile” și lista „de pus de mână”, cu motivul", p.cod === 200 && p.corp.includes("data-completeaza-preturi") && p.corp.includes("data-preturi-de-mana") && p.corp.includes("Pc Marfă pe altă unitate"), p.cod);
  q(`UPDATE produse SET pret_achizitie = 2 WHERE id = ${P(6)}`);
  p = await cer("post", "/stocuri/ct-park/paleti/completeaza-preturi", DEP, { body: {} });
  egal("butonul completează ce a apărut între timp și spune câte", [/fara_pret=1&ok=/.test(unde(p)), linia(a6)], [true, [2, "preț de achiziție de pe produs"]]);
  q(`UPDATE ct_palet_linii SET pret_unitar = NULL, pret_sursa = NULL WHERE palet_id = ${a6}`);
  p = await cer("post", "/stocuri/ct-park/paleti/completeaza-preturi", AGENT, { body: {} });
  egal("agentul nu poate completa prețuri", linia(a6), [null, null]);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
