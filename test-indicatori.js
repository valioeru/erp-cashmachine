"use strict";
// Test pentru raportul „Indicatori financiari — ochii băncii".
//
// Rulează pe PostgreSQL adevărat, prin psql (vezi comentariul din
// test-depozit.js: `pg` nu se poate instala aici, dar SQL-ul chiar se execută
// pe schema reală). Se rulează din rădăcina repo-ului, cu baza pe 5433.
//
// Ce se verifică, în ordinea în care se pot strica lucrurile:
//   1. balanțele ciuntite (un singur cont, rămase din sincronizări) nu au voie
//      să intre în comparație — ar arăta un an cu cifra de afaceri zero;
//   2. o balanță trasă la mijlocul lunii nu e „lună închisă" și nu are voie să
//      fie reperul comparației an/an;
//   3. dacă lipsește aceeași lună dintr-un an, coloana arată luna cea mai
//      apropiată dinainte ȘI o spune pe față;
//   4. estimarea anului în curs merge pe sezon, nu pe pro-rata liniară, când
//      are din ce să măsoare sezonul;
//   5. evoluția pe luni e tabel separat, cu diferența lunară calculată din
//      cumulat;
//   6. top 5 furnizori și concentrarea pe primul furnizor;
//   7. indicatorii pe care banca îi scrie în contract — EBITDA, CFO, equity
//      ratio, leverage, gearing, datorie netă ÷ EBITDA, rotația stocurilor —
//      toți cu valori calculate cu mâna din fixtură, nu copiate din ieșire;
//   8. raportul de tipărit pentru bancă: antet, stil de tipar, aceleași cifre
//      și fără nimic din interfața ERP-ului;
//   9. estimarea de final de an are toți indicatorii (16.11.2026), cu valori
//      socotite de mână, rând cu rând;
//  10. vânzările de active (16.11.2026: „scoate din top clienți BCR și Negru”,
//      apoi „scoate de peste tot”) ies din top, din concentrare, din cifra pe
//      12 luni, din creanțe și din DSO; câștigul din ele (7583 − 6583) iese din
//      EBITDA și din cash flow-ul din exploatare și intră o singură dată în
//      estimarea de final de an.
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, {
  PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp",
});

const lit = (v) =>
  v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : "'" + String(v).replace(/'/g, "''") + "'";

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

let interogari = 0;
function q(sql, p) {
  interogari++;
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "--csv", "-c", s], { env: ENV, encoding: "utf8" }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 400) + "\n→ " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => { const r = q(sql, p); return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined }; },
});

const rap = require(path.join(RAD, "modules", "rapoarte.js"));
const rute = { get: {}, post: {} };
rap.register({ get: (p, h) => { rute.get[p] = h; }, post: (p, h) => { rute.post[p] = h; } });

const res = () => {
  const o = { cod: 0, antet: null, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; };
  o.setHeader = () => {};
  o.end = (b) => { o.corp = b || ""; };
  return o;
};
const VALI = { id: 1, nume: "Vali", rol: "admin" };

async function cer(cale, { user = VALI, params = {}, query = {}, body = null, metoda = "get" } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("ruta lipsește: " + metoda.toUpperCase() + " " + cale);
  const r = res();
  const url = cale + "?" + new URLSearchParams(query).toString();
  await h({ user, params, query, body: body || {}, res: r, req: { url } });
  return r;
}

let rele = 0;
const ok = (e) => console.log("  ok       " + e);
const rau = (e, d) => { console.log("  PROBLEMĂ " + e + (d ? ": " + d : "")); rele++; };
function cere(eticheta, corp, bucati, interzise) {
  const fara = corp.replace(/<script[\s\S]*?<\/script>/g, "");
  if (/NaN|Infinity|undefined<|>undefined/.test(fara)) return rau(eticheta, "NaN/undefined în pagină");
  const lipsa = bucati.filter((b) => !fara.includes(b));
  if (lipsa.length) return rau(eticheta, "lipsește „" + lipsa.join("”, „") + "”");
  const gasite = (interzise || []).filter((b) => fara.includes(b));
  if (gasite.length) return rau(eticheta, "n-ar trebui să apară „" + gasite.join("”, „") + "”");
  ok(eticheta + " (" + corp.length + " octeți)");
}

const rulaj = (sql) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

// Decupează o secțiune din pagină: de la titlul ei până la finalul primului
// tabel de după. Fără asta, o verificare „nu trebuie să apară X" se lovește de
// faptul că X apare corect în ALTĂ secțiune — de pildă cifra pe douăsprezece
// luni, care are ce căuta în indicatorii dosarului, dar nu în topul anului.
function sectiune(corp, titlu) {
  const i = corp.indexOf(titlu);
  if (i < 0) return "";
  const j = corp.indexOf("</table>", i);
  return j < 0 ? corp.slice(i) : corp.slice(i, j + 8);
}

// Textul celulei de pe coloana „<an> estimat" (prima coloană de date din
// tabelul de final de an), pe rândul cu numele dat. Verificarea pe coloană
// contează: CFO-ul estimat e egal cu cel de la august, deci un simplu „apare în
// pagină" ar trece și cu coloana goală.
function celulaEstimata(corp, rand) {
  const t = sectiune(corp, "La final de an");
  if (!t.includes(" estimat</th>")) return null;
  for (const tr of t.split("<tr>")) {
    const td = [...tr.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    if (td.length > 1 && td[0] === rand) return td[1];
  }
  return null;
}

// Fiecare pereche [rând, valoare]: celula estimată trebuie să înceapă cu
// valoarea (după ea poate veni semaforul „bun / atenție / slab").
function cereEstimat(eticheta, corp, perechi) {
  const gresite = [];
  for (const [rand, val] of perechi) {
    const c = celulaEstimata(corp, rand);
    if (c === null || !c.startsWith(val)) gresite.push(`${rand}: „${c}” în loc de „${val}”`);
  }
  if (gresite.length) return rau(eticheta, gresite.join("; "));
  ok(eticheta + " (" + perechi.length + " rânduri)");
}

// La fel, pe prima coloană a tabelului „La aceeași lună” (luna de referință).
function cereLuna(eticheta, corp, perechi) {
  const t = sectiune(corp, "La aceeași lună, pe trei ani");
  const celula = (rand) => {
    for (const tr of t.split("<tr>")) {
      const td = [...tr.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
      if (td.length > 1 && td[0] === rand) return td[1];
    }
    return null;
  };
  const gresite = [];
  for (const [rand, val] of perechi) {
    const c = celula(rand);
    if (c === null || !c.startsWith(val)) gresite.push(`${rand}: „${c}” în loc de „${val}”`);
  }
  if (gresite.length) return rau(eticheta, gresite.join("; "));
  ok(eticheta + " (" + perechi.length + " rânduri)");
}

// ---- balanțele de test ------------------------------------------------------
// O balanță adevărată are peste o sută de conturi; pragul din raport e 20, așa
// că fiecare balanță de test primește conturile care contează plus umplutură
// din clasa 6 (pe care analiza n-o citește pentru profit — Conta închide lunar
// 6/7 prin 121, de-aia profitul se ia din soldul lui 121).
//
// IMPORTANT: fixtura se ECHILIBREAZĂ (activ = pasiv), la soldurile inițiale și
// la cele finale. Nu e cochetărie: identitatea contabilă face ca
// CFO + CFI + CFF să dea exact variația de cash. Dacă formula de cash flow din
// raport e greșită, verificarea din pagină nu mai spune „Se leagă" și testul
// pică — ăsta e tot rostul echilibrării.
//
// Soldul furnizorilor nu se dă, se DEDUCE: activ − capital − profit − credit.
const FINAL = { imob: 400000, marfa: 500000, clienti: 900000, banca: 120000, capital: 200000, credit: 300000 };
const INITIAL = { imob: 380000, marfa: 400000, clienti: 800000, banca: 100000, capital: 200000, credit: 320000, profit: 0 };
// rulajele nelegate de profit, la fel în toate balanțele, ca EBITDA să difere
// doar prin profit și comparația pe ani să rămână citibilă
const FLUX = { amort: 80000, dob: 30000, imp: 20000, consum: 2000000 };

function furnizoriDedusi(s) {
  const activ = s.imob + s.marfa + s.clienti + s.banca;
  return activ - s.capital - (s.profit || 0) - s.credit;
}

// Fixtura scrie ȘI coloanele de „total sume" (ts_d / ts_c), fiindcă de acolo
// citește raportul fluxurile: total sume minus solduri inițiale = cumulatul
// anului, și pe o balanță trasă cumulat, și pe una trasă pe o lună. Tot de
// acolo iese profitul — veniturile închise în 121 minus cheltuielile — ca să
// nu depindă de ce a rămas în 121 din anul trecut.
//
// Cheltuielile sunt fixate să închidă exact: cifra de afaceri minus profitul.
function balanta(eticheta, deLa, panaLa, d) {
  const F = Object.assign({}, FINAL, { profit: d.profit });
  const I = INITIAL;
  const fF = furnizoriDedusi(F);
  const fI = furnizoriDedusi(I);
  const cheltuieliTotal = d.ca - d.profit;
  // Reducerile comerciale au sold invers față de clasa lor: 609 (primite) e
  // cheltuială cu sold creditor și se închide pe CREDITUL lui 121, 709
  // (acordate) e venit cu sold debitor și se închide pe DEBITUL lui 121.
  // Venitul și cheltuiala brute cresc cu ele, ca netul să rămână d.ca și
  // d.ca − d.profit, iar soldul lui 121 să rămână exact d.profit.
  const r609 = d.red609 || 0;
  const r709 = d.red709 || 0;
  // O mișcare prin capitaluri pe care 121 n-o știe (rezerve puse fără
  // repartizare). Intră și în bancă, ca balanța să rămână echilibrată.
  const rez = d.rezerve || 0;
  // Vânzarea de active: prețul (7583) și valoarea contabilă a activului
  // (6583). Profitul din 121 rămâne d.profit: din el, câștigul (preț − valoare)
  // e partea făcută o dată, iar restul e activitatea — cheltuielile de
  // exploatare cresc cu exact cât e câștigul.
  const va = (d.activeVandute && d.activeVandute.venit) || 0;
  const vc = (d.activeVandute && d.activeVandute.cost) || 0;
  const umplutura = cheltuieliTotal + r609 - (FLUX.amort + FLUX.dob + FLUX.imp + FLUX.consum) + (va - vc);
  const R = [];
  // ts = sold inițial + rulaj cumulat de la 1 ianuarie
  const pune = (cont, den, siD, siC, rD, rC, sfD, sfC) =>
    R.push(
      `(${lit(eticheta)},${lit(deLa)},${lit(panaLa)},${lit(cont)},${lit(den)},${siD || 0},${siC || 0},${rD || 0},${rC || 0},${(siD || 0) + (rD || 0)},${
        (siC || 0) + (rC || 0)
      },${sfD || 0},${sfC || 0},'test')`
    );
  pune("1012", "Capital social", 0, I.capital, 0, 0, 0, F.capital);
  // 121: veniturile se închid pe credit, cheltuielile pe debit
  pune("121", "Profit sau pierdere", 0, I.profit, cheltuieliTotal + r609 + r709 + va, d.ca + r709 + r609 + va, 0, F.profit);
  if (va) pune("7583", "Venituri din vânzarea activelor", 0, 0, va, va, 0, 0);
  if (vc) pune("6583", "Cheltuieli privind activele cedate", 0, 0, vc, vc, 0, 0);
  pune("1621", "Credite bancare pe termen lung", 0, I.credit, 0, 0, 0, F.credit);
  pune("2131", "Echipamente", I.imob, 0, 0, 0, F.imob, 0);
  pune("371", "Mărfuri", I.marfa, 0, 0, 0, F.marfa, 0);
  pune("4111", "Clienți", I.clienti, 0, 0, 0, F.clienti, 0);
  pune("401", "Furnizori", 0, fI, 0, 0, 0, fF);
  pune("5121", "Conturi la bănci în lei", I.banca, 0, rez, 0, F.banca + rez, 0);
  if (rez) pune("1061", "Rezerve legale", 0, 0, 0, rez, 0, rez);
  pune("701", "Venituri din vânzarea produselor finite", 0, 0, d.ca + r709, d.ca + r709, 0, 0);
  if (r709) pune("709", "Reduceri comerciale acordate", 0, 0, r709, r709, 0, 0);
  if (r609) pune("609", "Reduceri comerciale primite", 0, 0, r609, r609, 0, 0);
  pune("6811", "Cheltuieli de exploatare privind amortizarea", 0, 0, FLUX.amort, FLUX.amort, 0, 0);
  pune("666", "Cheltuieli privind dobânzile", 0, 0, FLUX.dob, FLUX.dob, 0, 0);
  pune("691", "Cheltuieli cu impozitul pe profit", 0, 0, FLUX.imp, FLUX.imp, 0, 0);
  pune("607", "Cheltuieli privind mărfurile", 0, 0, FLUX.consum, FLUX.consum, 0, 0);
  pune("6280", "Alte cheltuieli cu serviciile", 0, 0, umplutura, umplutura, 0, 0);
  // umplutură: conturi fără sume, ca balanța să treacă pragul de „balanță întreagă"
  for (let i = 0; i < 11; i++) pune("62" + (10 + i), "Cheltuială " + i, 0, 0, 0, 0, 0, 0);
  return `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c, fisier) VALUES ${R.join(",")}`;
}

const cu = (x) => x;

const azi = new Date().toISOString().slice(0, 10);
const AN = azi.slice(0, 4);

function fixtureFacturi() {
  const S = [
    "TRUNCATE plati, facturi_linii, facturi, inchideri_istoric RESTART IDENTITY CASCADE",
    "DELETE FROM parteneri WHERE cui IN ('RO-IND-C','RO-IND-C2','RO-IND-C3','RO-IND-F1','RO-IND-F2')",
    "INSERT INTO parteneri (id, nume, cui, tip) VALUES (91001,'CLIENT INDICATORI SRL','RO-IND-C','client'), (91002,'FURNIZOR MARE SRL','RO-IND-F1','furnizor'), (91003,'FURNIZOR MIC SRL','RO-IND-F2','furnizor') ON CONFLICT (id) DO NOTHING",
    "INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (1,'Vali','vali@test.ro','x','y','admin') ON CONFLICT (id) DO NOTHING",
  ];
  const zileInUrma = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const AN = azi.slice(0, 4);
  const anTrecut = String(Number(AN) - 1);
  const F = [
    [91101, "vanzare", 91001, zileInUrma(30), zileInUrma(0), "emisa", 600000],
    [91102, "vanzare", 91001, zileInUrma(400), zileInUrma(370), "platita", 500000],
    [91201, "achizitie", 91002, zileInUrma(40), zileInUrma(10), "emisa", 200000],
    [91202, "achizitie", 91003, zileInUrma(60), zileInUrma(30), "emisa", 50000],
    // 31 decembrie anul trecut: intră în fereastra de 12 luni, dar NU în anul
    // în curs. Dacă topul l-ar număra, sumele de mai jos n-ar mai ieși.
    [91103, "vanzare", 91001, anTrecut + "-12-31", anTrecut + "-12-31", "platita", 111111],
    [91203, "achizitie", 91002, anTrecut + "-12-31", anTrecut + "-12-31", "platita", 77777],
  ];
  for (const [id, dir, part, em, sc, st, tot] of F) {
    S.push(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, data_scadenta, status, firma_id, intercompany, activ) VALUES (${id},'IND',${id},${part},'${dir}','${em}','${sc}','${st}',NULL,0,1)`);
    S.push(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id},'marfă',1,${tot},19)`);
  }
  S.push("SELECT setval(pg_get_serial_sequence('facturi','id'), 91500, true)");
  for (const s of S) rulaj(s);
}

function fixtureBalante(cuAugustVechi) {
  rulaj("DELETE FROM balante_snapshot");
  const B = [
    balanta("Anul 2024", "2024-01-01", "2024-12-31", cu({ ca: 5400000, profit: 280000 })),
    balanta("2024 la 31.07", "2024-01-01", "2024-07-31", cu({ ca: 3000000, profit: 150000 })),
    balanta("Anul 2025", "2025-01-01", "2025-12-31", cu({ ca: 6000000, profit: 300000 })),
    balanta("2025 la 31.07", "2025-01-01", "2025-07-31", cu({ ca: 3400000, profit: 170000 })),
    balanta("2026 la 31.07", "2026-01-01", "2026-07-31", cu({ ca: 3800000, profit: 190000 })),
    balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000 })),
    // balanță trasă la mijlocul lunii — la zi, dar NU lună închisă
    balanta("2026 la 14.09", "2026-01-01", "2026-09-14", cu({ ca: 4600000, profit: 230000 })),
  ];
  if (cuAugustVechi) {
    B.push(balanta("2025 la 31.08", "2025-01-01", "2025-08-31", cu({ ca: 3900000, profit: 200000 })));
    B.push(balanta("2024 la 31.08", "2024-01-01", "2024-08-31", cu({ ca: 3500000, profit: 180000 })));
  }
  for (const s of B) rulaj(s);
  // balanță ciuntită: un singur cont, rămasă dintr-o sincronizare picată.
  // Nu are voie să apară ca o coloană de an.
  rulaj(
    "INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c, fisier) VALUES ('2025 la 28.08 CIUNTITA','2025-01-01','2025-08-28','121','Profit sau pierdere',0,0,0,0,0,0,0,9999,'test')"
  );
}

(async () => {
  console.log("\n── Indicatori financiari — ochii băncii ──────────────────────");
  fixtureFacturi();

  // ---- etapa 1: lipsesc balanțele de august din anii trecuți ---------------
  fixtureBalante(false);
  let r = await cer("/rapoarte/indicatori");
  cere(
    "reperul e ultima LUNĂ ÎNCHISĂ, nu balanța de la mijlocul lunii",
    r.corp,
    ["La aceeași lună, pe trei ani — aug. 2026"],
    ["pe trei ani — sep. 2026"]
  );
  cere("balanța ciuntită de un cont nu devine coloană", r.corp, [], ["CIUNTITA"]);
  cere(
    "lipsa lunii se spune pe față, cu luna folosită în loc",
    r.corp,
    ["Nu am balanța pe aug. 2025 și aug. 2024", "iul. 2025", "iul. 2024"],
    ["Toate cele trei coloane sunt pe aceeași lună"]
  );
  cere(
    "fără sezon măsurabil, estimarea e pro-rata liniară și o spune",
    r.corp,
    ["pro-rata liniară", "2026 estimat", "6.450.000,00 lei"],
    ["factorul mediu de sezon"]
  );
  // Bilanțul estimat pe pro-rata liniară, socotit de mână. Factorul = 12 ÷ 8 = 1,5.
  //   profitul anului = 220.000 × 1,5 = 330.000 ⇒ rămas de făcut 110.000
  //   amortizarea anului = 80.000 × 1,5 = 120.000 ⇒ rămasă 40.000
  //   capitaluri = 420.000 + 110.000 = 530.000
  //   imobilizări = 400.000 − 40.000 = 360.000 ⇒ total activ = 360.000 + 1.520.000 = 1.880.000
  //   datorii curente = 1.200.000 − (110.000 + 40.000) = 1.050.000 ⇒ total datorii 1.350.000
  //   (530.000 + 1.350.000 = 1.880.000: bilanțul se închide)
  //   equity ratio = 530.000 / 1.880.000 = 28,2%; lichiditate = 1.520.000 / 1.050.000 = 1,45
  //   leverage = 1.350.000 / 530.000 = 2,55; datorie netă ÷ EBITDA = 180.000 / 525.000 = 0,34
  //   zile de stoc = 450.000 / 3.000.000 × 365 = 54,75 ⇒ 55; rotația = 365 / 54,75 = 6,67
  cereEstimat("pe pro-rata liniară, bilanțul estimat se închide", r.corp, [
    ["Capitaluri proprii", "530.000,00 lei"],
    ["Active imobilizate", "360.000,00 lei"],
    ["Total activ", "1.880.000,00 lei"],
    ["Datorii curente", "1.050.000,00 lei"],
    ["Total datorii", "1.350.000,00 lei"],
    ["Equity ratio (capitaluri ÷ total activ)", "28.2%"],
    ["Lichiditate curentă", "1.45"],
    ["Leverage (total datorii ÷ capitaluri)", "2.55"],
    // datorie brută ÷ EBITDA = 300.000 / 525.000 = 0,57 (fără să scad cash-ul de 120.000)
    ["Datorie brută ÷ EBITDA (anualizat)", "0.57"],
    ["Datorie netă ÷ EBITDA (anualizat)", "0.34"],
    ["Zile de stoc", "55 zile"],
    ["Rotația stocurilor (ori pe an)", "6.67"],
  ]);

  // ---- etapa 2: balanțele de august există pe toți cei trei ani -----------
  fixtureBalante(true);
  r = await cer("/rapoarte/indicatori");
  cere(
    "trei coloane pe aceeași lună",
    r.corp,
    ["aug. 2026", "aug. 2025", "aug. 2024", "Toate cele trei coloane sunt pe aceeași lună"],
    ["Nu am balanța pe"]
  );
  cere(
    "cifrele reale pe cele trei coloane",
    r.corp,
    ["4.300.000,00 lei", "3.900.000,00 lei", "3.500.000,00 lei"]
  );
  cere("creșterea an/an apare pe coloana de delta", r.corp, ["Δ 26/25", "+10.3%"]);
  cere(
    "estimarea merge pe sezonul măsurat, nu liniar",
    r.corp,
    ["factorul mediu de sezon 1.54", "măsurat pe 2024 și 2025", "6.624.835,16 lei", "338.945,05 lei"],
    ["pro-rata liniară"]
  );
  cere(
    "tabelul de final de an are anii încheiați, cel mai nou primul",
    r.corp,
    ["La final de an (cu estimat 2026)", "6.000.000,00 lei", "5.400.000,00 lei"]
  );
  // ---- estimarea de final de an pe TOȚI indicatorii -----------------------
  // Cererea lui Vali, 16.11.2026: „fă estimate pe toate, menține actual în
  // principiu la active și la datorii, urcă pro-rata; activele nu mai cresc
  // anul ăsta." Valorile sunt socotite de mână din fixtură.
  //
  // Factorul de sezon f = (6.000.000/3.900.000 + 5.400.000/3.500.000) / 2 = 1,5406593
  //   profitul anului = 220.000 × f = 338.945,05 ⇒ rămas de făcut 118.945,05
  //   amortizarea anului = 80.000 × f = 123.252,75 ⇒ rămasă 43.252,75
  //   banii făcuți = 118.945,05 + 43.252,75 = 162.197,80 ⇒ plătiți din datoriile curente
  //   capitaluri = 420.000 + 118.945,05 = 538.945,05
  //   imobilizări = 400.000 − 43.252,75 = 356.747,25
  //   total activ = 356.747,25 + 1.520.000 = 1.876.747,25 (activele nu cresc)
  //   datorii curente = 1.200.000 − 162.197,80 = 1.037.802,20
  //   total datorii = 300.000 + 1.037.802,20 = 1.337.802,20
  //   (538.945,05 + 1.337.802,20 = 1.876.747,25: bilanțul se închide)
  //   capital de lucru = 1.520.000 − 1.037.802,20 = 482.197,80
  //   equity ratio = 538.945,05 / 1.876.747,25 = 28,7%; îndatorare = 71,3%
  //   leverage = 1.337.802,20 / 538.945,05 = 2,48; gearing = 180.000 / 538.945,05 = 33,4%
  //   datorie netă ÷ EBITDA = 180.000 / 539.230,77 = 0,33 (EBITDA e deja pe an întreg)
  //   acoperirea dobânzii = 415.978,02 / 46.219,78 = 9,00 (amândouă cresc cu f)
  //   lichiditate = 1.520.000 / 1.037.802,20 = 1,46
  //   zile de stoc = 450.000 / (2.000.000 × f) × 365 = 53,3 ⇒ 53; rotația = 6,85
  //   cash flow: profitul și amortizarea din lunile rămase pleacă la datorii,
  //   deci CFO = 140.000, CFI = −100.000, CFF = −20.000, variația = 20.000,
  //   exact cele de la august — și se leagă: 140.000 − 100.000 − 20.000 = 20.000.
  cereEstimat("bilanțul estimat: activele nu cresc, profitul rămas intră în capitaluri și plătește datorii", r.corp, [
    ["Cifra de afaceri (rulaj 70x)", "6.624.835,16 lei"],
    ["Profit / (pierdere) — sold 121", "338.945,05 lei"],
    ["EBITDA (fără vânzările de active)", "539.230,77 lei"],
    ["Total activ", "1.876.747,25 lei"],
    ["Active imobilizate", "356.747,25 lei"],
    ["Active circulante", "1.520.000,00 lei"],
    ["din care stocuri", "500.000,00 lei"],
    ["Cash (51x + 53x)", "120.000,00 lei"],
    ["Capitaluri proprii", "538.945,05 lei"],
    ["Datorii financiare (16x + 519)", "300.000,00 lei"],
    ["Datorii curente", "1.037.802,20 lei"],
    ["Total datorii", "1.337.802,20 lei"],
    ["Capital de lucru (circulante − datorii curente)", "482.197,80 lei"],
  ]);
  cereEstimat("indicatorii băncii pe bilanțul estimat", r.corp, [
    ["Equity ratio (capitaluri ÷ total activ)", "28.7%"],
    ["Grad de îndatorare (datorii ÷ activ)", "71.3%"],
    ["Leverage (total datorii ÷ capitaluri)", "2.48"],
    ["Gearing (datorie netă ÷ capitaluri)", "33.4%"],
    // datorie brută ÷ EBITDA = 300.000 / 539.230,77 = 0,56
    ["Datorie brută ÷ EBITDA (anualizat)", "0.56"],
    ["Datorie netă ÷ EBITDA (anualizat)", "0.33"],
    ["Acoperirea dobânzii (EBIT ÷ dobânzi)", "9.00"],
    ["Lichiditate curentă", "1.46"],
    ["Rotația stocurilor (ori pe an)", "6.85"],
    ["Zile de stoc", "53 zile"],
  ]);
  cereEstimat("cash flow-ul estimat se leagă cu variația de cash", r.corp, [
    ["Cash flow din exploatare (CFO)", "140.000,00 lei"],
    ["Cash flow din investiții (CFI)", "-100.000,00 lei"],
    ["Cash flow din finanțare (CFF)", "-20.000,00 lei"],
    ["Variația de cash în perioadă", "20.000,00 lei"],
  ]);
  // nota stă între tabelul de final de an și evoluția pe luni
  const intreAn = r.corp.slice(r.corp.indexOf("La final de an ("), r.corp.indexOf("Evoluția pe luni"));
  cere(
    "nota spune cum s-a estimat fiecare parte, cu sumele",
    intreAn,
    [
      "Fluxurile anului",
      "Bilanțul</strong> rămâne cel de la 31.08.2026",
      "activele nu mai cresc anul ăsta",
      "profitul rămas de făcut până la 31 decembrie (118.945,05 lei) intră în capitaluri",
      "amortizarea rămasă (43.252,75 lei) scade imobilizările",
      "banii făcuți așa (162.197,80 lei) se socotesc folosiți la plata datoriilor curente",
      "cu aceleași formule ca pe balanțele reale",
    ],
    ["Restul pozițiilor de bilanț sunt fotografii la o dată", "rămâne în cash"]
  );
  // Anii încheiați de lângă rămân cifre reale, neatinse de estimare.
  const t = sectiune(r.corp, "La final de an");
  if (/<th[^>]*>2025<\/th>/.test(t) && t.includes("1.920.000,00 lei")) ok("coloanele 2025 și 2024 rămân bilanțurile reale");
  else rau("coloanele 2025 și 2024 rămân bilanțurile reale");
  cere(
    "evoluția lunară e tabel separat, cu diferența pe lună",
    r.corp,
    ["Evoluția pe luni — 2026", "iul. 2026", "din care în lună", "500.000,00 lei", "(parțial, la 14.09.2026)"]
  );
  cere(
    "top 5 furnizori, cu concentrarea pe primul",
    r.corp,
["Top 5 furnizori în ", "(concentrarea aprovizionării)", "FURNIZOR MARE SRL", "FURNIZOR MIC SRL", "200.000,00 lei", "Concentrarea pe primul furnizor", "80% (FURNIZOR MARE SRL)", "Ai a doua sursă la FURNIZOR MARE SRL?"]
  );
  // Topurile sunt pe ANUL ÎN CURS, nu pe ultimele 12 luni. Facturile din
  // 31 decembrie anul trecut sunt în fereastra de 12 luni, dar nu în anul
  // curent — dacă ar fi numărate, sumele ar fi 711.111 și 277.777.
  const anul = azi.slice(0, 4);
  cere(
    "top 5 clienți e pe anul în curs, nu pe ultimele 12 luni",
    sectiune(r.corp, `Top 5 clienți în ${anul}`),
    [`Vânzări ${anul} (net)`, "CLIENT INDICATORI SRL", "600.000,00 lei", "100.0%"],
    ["711.111,00 lei"]
  );
  // cifra pe douăsprezece luni rămâne unde îi e locul: în indicatorii dosarului
  cere("fereastra de 12 luni rămâne la indicatorii de credit", r.corp, ["Cifra de afaceri (12 luni, fără TVA)", "711.111,00 lei"]);
  cere(
    "top 5 furnizori la fel, pe anul în curs",
    sectiune(r.corp, `Top 5 furnizori în ${anul}`),
    [`Achiziții ${anul} (net)`, "FURNIZOR MARE SRL", "200.000,00 lei"],
    ["277.777,00 lei"]
  );
  cere("nota spune perioada și totalurile anului", r.corp, [`1 ianuarie ${anul}`, "Total vânzări 600.000,00 lei", "total achiziții 250.000,00 lei"]);
  cere("concentrarea spune pe ce an e socotită", r.corp, [`Concentrarea pe primul client (${anul})`, `Concentrarea pe primul furnizor (${anul})`]);

  // ---- indicatorii ceruți de bancă ---------------------------------------
  // Valorile de mai jos sunt calculate cu mâna din fixtură, nu copiate din
  // ieșirea programului — altfel testul ar confirma orice formulă.
  //
  // La aug. 2026: capitaluri 420.000 (capital 200.000 + profit 220.000);
  // activ 1.920.000; datorii 1.500.000 (credit 300.000 + furnizori 1.200.000).
  //   EBITDA      = 220.000 + 20.000 (impozit) + 30.000 (dobânzi) + 80.000 (amortizare) = 350.000
  //   marja EBITDA= 350.000 / 4.300.000 = 8,1%
  //   equity ratio= 420.000 / 1.920.000 = 21,9%
  //   leverage    = 1.500.000 / 420.000 = 3,57
  //   datorie netă= 300.000 − 120.000 = 180.000 ⇒ gearing = 180.000/420.000 = 42,9%
  //   EBITDA anualizat = 350.000 × 365/243 zile = 525.720 ⇒ datorie netă/EBITDA = 0,34
  //   datorie brută/EBITDA = 300.000 / 525.720 = 0,57
  //   acoperirea dobânzii = (220.000+20.000+30.000)/30.000 = 9,00
  //   stoc mediu = (400.000+500.000)/2 = 450.000 ⇒ zile = 450.000/2.000.000 × 243 = 55
  //                                              ⇒ rotația = 365/55 = 6,68
  //   CFO = 220.000 + 80.000 − 100.000 (creanțe) − 100.000 (stocuri) + 40.000 (furnizori) = 140.000
  cere(
    "EBITDA și marja EBITDA",
    r.corp,
    ["EBITDA", "350.000,00 lei", "Marja EBITDA", "8.1%", "Profit net + impozit + dobânzi + amortizare"]
  );
  cere(
    "CFO și verificarea cu variația reală de cash",
    r.corp,
    ["Cash flow din exploatare", "140.000,00 lei", "Verificarea cash flow-ului", "Se leagă."]
  );
  cere(
    "equity ratio, leverage, gearing, datorie netă ÷ EBITDA",
    r.corp,
    ["Equity ratio (capitaluri ÷ total activ)", "21.9%", "Leverage (total datorii ÷ capitaluri)", "3.57", "Gearing (datorie netă ÷ capitaluri)", "42.9%", "Datorie brută ÷ EBITDA (anualizat)", "0.57", "Datorie netă ÷ EBITDA (anualizat)", "0.34"]
  );
  cere("acoperirea dobânzii", r.corp, ["Acoperirea dobânzii (EBIT ÷ dobânzi)", "9.00"]);
  cere("rotația stocurilor și zilele de stoc", r.corp, ["Rotația stocurilor", "6.68", "Zile de stoc", "55 zile"]);
  cere(
    "tabelele multi-an sunt împărțite pe capitole",
    r.corp,
    ["Rezultate", "Bilanț", "Structura și riscul — ce se uită banca", "Cash flow (metoda indirectă)"]
  );
  cere("EBITDA se estimează pe an întreg", r.corp, ["539.230,77 lei"]);

  // ---- raportul de tipărit pentru bancă -----------------------------------
  cere("butonul de raport e pe pagină", r.corp, ["Generează raport pentru bancă", "/rapoarte/indicatori/raport-banca"]);
  const rb = await cer("/rapoarte/indicatori/raport-banca");
  cere(
    "raportul pentru bancă are antet, buton de tipărire și aceleași cifre",
    rb.corp,
    ["Dosar financiar — indicatori pentru bancă", "Tipărește / salvează PDF", "Perioada de referință", "350.000,00 lei", "140.000,00 lei", "Top 5 furnizori", "Indicatorii dosarului de credit"],
    ["subnav", "Toate rapoartele", "Generează raport pentru bancă"]
  );
  if (!/@media print/.test(rb.corp) || !/A4 landscape/.test(rb.corp)) rau("raportul pentru bancă are stil de tipar");
  else ok("raportul pentru bancă are stil de tipar");

  // ---- etapa 2b: reducerile comerciale (609 / 709) -------------------------
  // Cazul real din august 2026: 609 = 5.126,48 lei, 709 = 47,68 lei. Raportul
  // număra debitul lui 609 (care e închiderea lui) drept cheltuială și
  // scăpa închiderea lui 709, iar profitul ieșea mai mic cu 5.078,80 lei.
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 31.08'");
  rulaj(balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000, red609: 5126.48, red709: 47.68 })));
  r = await cer("/rapoarte/indicatori");
  cere(
    "reducerile comerciale 609/709 nu strică profitul",
    r.corp,
    ["220.000,00 lei", "4.300.000,00 lei"],
    ["214.921,20 lei", "nu se potrivește cu soldul contului 121"]
  );

  // ---- etapa 2c: BALANȚA TRASĂ ÎNAINTE DE VREME ----------------------------
  // Cazul real din 09.2026: pe 14.09 s-a tras din Conta „01.01 → 14.09", dar
  // august nu era postat, deci balanța conținea cifrele până la 31.07. Are
  // perioada cea mai lungă, deci vine ultima și pare cea mai proaspătă — iar
  // tabelul lunar arăta un septembrie cu cifra de afaceri NEGATIVĂ, exact cât
  // adusese august, dat înapoi. Într-un raport care pleacă la bancă.
  //
  // Regula: într-un an, cifra cumulată de la 1 ianuarie nu poate să scadă.
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 14.09'");
  rulaj(balanta("2026 la 14.09", "2026-01-01", "2026-09-14", cu({ ca: 3800000, profit: 190000 })));
  r = await cer("/rapoarte/indicatori");
  cere(
    "balanța trasă înainte de vreme e sărită, nu bagă o lună pe minus",
    r.corp,
    ["e sărită", "4.300.000,00 lei"],
    ["-500.000,00 lei", "−500.000,00 lei"]
  );
  cere("și se spune care și de ce", r.corp, ["2026 la 14.09", "cifra de afaceri cumulată", "3.800.000,00 lei"]);

  // Iar una legitimă, cu cifra mai mare, rămâne în raport.
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 14.09'");
  rulaj(balanta("2026 la 14.09", "2026-01-01", "2026-09-14", cu({ ca: 4600000, profit: 230000 })));
  r = await cer("/rapoarte/indicatori");
  cere("o balanță mai nouă cu cifra mai mare rămâne", r.corp, ["4.600.000,00 lei"], ["e sărită"]);

  // ---- etapa 2d: rezultatul din 121 față de mișcarea capitalurilor ---------
  // 50.000 de lei intră în rezerve fără să treacă prin 121. Capitalurile cresc
  // cu 270.000, iar 121 spune 220.000: diferența se spune pe față, nu se
  // netezește. (Paza asta a stat până acum doar pe varianta „se potrivește";
  // cu analiza mutată în lib/indicatori-bilant.js, câmpul trebuie să ajungă
  // în continuare până în pagină.)
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 31.08'");
  rulaj(balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000, rezerve: 50000 })));
  r = await cer("/rapoarte/indicatori");
  cere(
    "rezultatul din 121 care nu se potrivește cu capitalurile se spune pe față",
    r.corp,
    ["nu se potrivește cu cel care iese din mișcarea capitalurilor proprii", "diferență de 50.000,00 lei"]
  );
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 31.08'");
  rulaj(balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000 })));

  // ---- etapa 2e: vânzările de active ies din topul clienților ---------------
  // Vali, 16.11.2026: „Scoate din top clienți BCR și Negru, sunt vânzări de
  // active spot.” Două vânzări de active anul ăsta: 700.000 (cel mai mare
  // „client”) și 50.000, cu numele scris din import cu „&amp;” în el.
  //   înainte: 700.000 / 1.350.000 = 51,9% pe primul; CLIENT INDICATORI 44,4%
  //   după: rămâne doar CLIENT INDICATORI, 600.000 = 100% din vânzările
  //   comerciale (1.350.000 − 750.000)
  rulaj("DELETE FROM setari_app WHERE cheie = 'banca_vanzari_active'");
  rulaj("INSERT INTO parteneri (id, nume, cui, tip) VALUES (91004,'BCR LEASING TEST IFN SA','RO-IND-C2','client'), (91005,'NEGRU &amp; NEGRU TEST S.R.L.','RO-IND-C3','client') ON CONFLICT (id) DO NOTHING");
  const zi = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  for (const [id, part, suma, n] of [[91104, 91004, 700000, 20], [91105, 91005, 50000, 15]]) {
    rulaj(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, data_scadenta, status, firma_id, intercompany, activ) VALUES (${id},'IND',${id},${part},'vanzare','${zi(n)}','${zi(n)}','emisa',NULL,0,1)`);
    rulaj(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id},'activ',1,${suma},19)`);
  }
  const topCl = (corp) => sectiune(corp, `Top 5 clienți în ${anul}`);
  r = await cer("/rapoarte/indicatori");
  cere("fără listă: vânzarea de active e primul „client”", topCl(r.corp), ["BCR LEASING TEST IFN SA", "700.000,00 lei", "51.9%", "% din total"], ["% din vânzările comerciale"]);
  cere("numele cu „&amp;” din import apare curat, scăpat o singură dată", topCl(r.corp), ["NEGRU &amp; NEGRU TEST S.R.L."], ["&amp;amp;"]);
  cere("concentrarea pe primul client îl numără", r.corp, ["52% (BCR LEASING TEST IFN SA)"]);
  // Rândul unui indicator din „Indicatorii dosarului de credit”: valoarea și explicația.
  const indicator = (corp, nume) => {
    const t = sectiune(corp, "Indicatorii dosarului de credit");
    for (const tr of t.split("<tr>")) {
      const td = [...tr.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
      if (td.length > 4 && td[0].startsWith(nume)) return { valoare: td[1], explicatie: td[4] };
    }
    return { valoare: null, explicatie: null };
  };
  // Înainte: pe 12 luni 600.000 + 111.111 + 700.000 + 50.000 = 1.461.111.
  if (indicator(r.corp, "Cifra de afaceri (12 luni").valoare === "1.461.111,00 lei") ok("fără listă, cifra pe 12 luni are și vânzările de active");
  else rau("fără listă, cifra pe 12 luni are și vânzările de active", indicator(r.corp, "Cifra de afaceri (12 luni").valoare);
  cere("administratorul are lista, cu clienții anului de ales", r.corp, ["Vânzări de active (spot), scoase din topul clienților", 'action="/rapoarte/indicatori/active"', '<option value="91004">BCR LEASING TEST IFN SA · 700.000,00 lei</option>']);
  await cer("/rapoarte/indicatori/active", { metoda: "post", user: { id: 9, nume: "Agent", rol: "vanzari" }, body: { actiune: "scoate", partener_id: "91004" } });
  await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "sterge", partener_id: "91004" } });
  await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "scoate", partener_id: "99999999" } });
  r = await cer("/rapoarte/indicatori");
  cere("agentul, o acțiune necunoscută sau un partener inexistent nu schimbă nimic", topCl(r.corp), ["BCR LEASING TEST IFN SA"], ["Scoase din topul clienților"]);
  let rp = await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "scoate", partener_id: "91004" } });
  await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "scoate", partener_id: "91005" } });
  await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "scoate", partener_id: "91005" } });
  if (rp.antet && rp.antet.Location === "/rapoarte/indicatori#topuri") ok("după „scoate”, înapoi la topuri");
  else rau("după „scoate”, înapoi la topuri", JSON.stringify(rp.antet));
  r = await cer("/rapoarte/indicatori");
  cere(
    "scoase: topul are doar clientul comercial, la 100% din vânzările comerciale",
    topCl(r.corp),
    ["CLIENT INDICATORI SRL", "600.000,00 lei", "100.0%", "% din vânzările comerciale"],
    ["BCR LEASING TEST IFN SA", "NEGRU &amp; NEGRU TEST"]
  );
  cere(
    "sub tabel se spune cine a ieșit, cu ce sumă, și din ce sunt procentele",
    r.corp,
    ["Scoase din topul clienților, ca vânzări de active (spot), nu clienți comerciali: BCR LEASING TEST IFN SA (700.000,00 lei), NEGRU &amp; NEGRU TEST S.R.L. (50.000,00 lei).", "600.000,00 lei = total vânzări 1.350.000,00 lei minus 750.000,00 lei vânzări de active"]
  );
  cere("concentrarea pe primul client e pe cel comercial", r.corp, ["100% (CLIENT INDICATORI SRL)"], ["52% (BCR LEASING TEST IFN SA)"]);
  // „Scoate de peste tot”: tot ce vine din facturile de vânzare, fără ele.
  //   cifra pe 12 luni: 600.000 + 111.111 = 711.111 (fără 750.000 de active)
  //   creșterea: 711.111 față de 500.000 (12–24 luni în urmă) = +42,2%
  //   creanțe: doar factura de 600.000 + TVA = 714.000, nescadentă ⇒ 0 restanțe
  //     (fără ele: 833.000 + 59.500 depășite)
  //   DSO = 714.000 / (711.111 × 1,19) × 365 = 308 de zile
  //   linia de credit: 8–12% din 711.111 = 56.888,88 – 85.333,32
  const egalInd = (eticheta, nume, valoare, explicatie) => {
    const x = indicator(r.corp, nume);
    if (x.valoare === valoare && (!explicatie || String(x.explicatie || "").includes(explicatie))) ok(eticheta);
    else rau(eticheta, JSON.stringify(x));
  };
  egalInd("cifra pe 12 luni, fără vânzările de active, și spune cât s-a scos", "Cifra de afaceri (12 luni", "711.111,00 lei", "Fără vânzările de active (750.000,00 lei în ultimele 12 luni)");
  egalInd("creșterea an/an, fără ele", "Creștere an/an", "42.2%");
  egalInd("DSO, din creanțele și cifra fără ele", "DSO", "308 zile");
  egalInd("restanțele, fără facturile vânzărilor de active", "Creanțe cu scadența depășită", "0,00 lei (0% din sold)");
  cere("linia de credit estimată, din cifra fără ele", r.corp, ["56.888,88 lei – 85.333,32 lei"]);
  cere("nota de sub topuri spune că lipsesc de peste tot", r.corp, ["Vânzările de active lipsesc și din cifra de afaceri pe 12 luni, din creanțe și din DSO.", "Total vânzări 600.000,00 lei (fără vânzările de active)"]);
  cere("în listă: amândoi, cu „Pune înapoi în top”; o singură dată fiecare", r.corp, ['name="partener_id" value="91004"', 'name="partener_id" value="91005"', "Pune înapoi în top"], ['<option value="91004">']);
  const lista = JSON.parse(((q("SELECT valoare FROM setari_app WHERE cheie = 'banca_vanzari_active'")[0]) || {}).valoare || "[]");
  if (JSON.stringify(lista) === "[91004,91005]") ok("lista ținută: [91004, 91005], fără dubluri");
  else rau("lista ținută: [91004, 91005], fără dubluri", JSON.stringify(lista));
  const rbA = await cer("/rapoarte/indicatori/raport-banca");
  cere("dosarul pentru bancă spune ce s-a scos, dar n-are lista de editat", rbA.corp, ["Scoase din topul clienților, ca vânzări de active (spot)"], ["/rapoarte/indicatori/active", "Pune înapoi în top"]);
  cere("agentul nu vede lista", (await cer("/rapoarte/indicatori", { user: { id: 9, nume: "Agent", rol: "vanzari" } })).corp, [], ["Pune înapoi în top", "/rapoarte/indicatori/active"]);
  await cer("/rapoarte/indicatori/active", { metoda: "post", body: { actiune: "pune", partener_id: "91004" } });
  r = await cer("/rapoarte/indicatori");
  cere("„Pune înapoi în top” îl aduce înapoi; celălalt rămâne scos", topCl(r.corp), ["BCR LEASING TEST IFN SA", "700.000,00 lei"], ["NEGRU &amp; NEGRU TEST"]);
  cere("…cu procentul din vânzările comerciale (1.300.000)", topCl(r.corp), ["53.8%", "46.2%"]);
  // Lista intră în SQL ca numere. O valoare stricată în setari_app (scrisă de
  // mână, sau altfel decât din pagină) nu are voie să ajungă în interogare.
  rulaj(`UPDATE setari_app SET valoare = '["91004", "1) OR (1=1", 0, -5, "abc", null]' WHERE cheie = 'banca_vanzari_active'`);
  r = await cer("/rapoarte/indicatori");
  cere("din o listă stricată rămân doar numerele bune; pagina merge", topCl(r.corp), ["CLIENT INDICATORI SRL", "NEGRU &amp; NEGRU TEST S.R.L.", "% din vânzările comerciale"], ["BCR LEASING TEST IFN SA"]);
  rulaj("DELETE FROM setari_app WHERE cheie = 'banca_vanzari_active'");
  rulaj("DELETE FROM facturi_linii WHERE factura_id IN (91104, 91105)");
  rulaj("DELETE FROM facturi WHERE id IN (91104, 91105)");
  rulaj("DELETE FROM parteneri WHERE id IN (91004, 91005)");

  // ---- etapa 2f: câștigul din vânzarea de active nu e EBITDA ---------------
  // Vali, 16.11.2026, după topul clienților: „da, scoate de peste tot”. În
  // august 2026, active cu valoarea contabilă 100.000 s-au vândut cu 300.000:
  // câștig 200.000, în profitul de 220.000. Din activitate rămân 20.000.
  //   EBITDA = 220.000 + 20.000 + 30.000 + 80.000 − 200.000 = 150.000; marja 3,5%
  //   acoperirea dobânzii = (270.000 − 200.000) / 30.000 = 2,33
  //   EBITDA anualizat = 150.000 × 365/243 = 225.308,64 ⇒ datorie netă ÷ EBITDA = 0,80
  //   CFO = 140.000 − 200.000 = −60.000; CFI = −100.000 + 200.000 = 100.000; se leagă
  //   la final de an (f = 1,5406593): profit = 20.000 × f + 200.000 = 230.813,19;
  //   EBITDA = 150.000 × f = 231.098,90; capitaluri = 420.000 + 10.813,19
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 31.08'");
  rulaj(balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000, activeVandute: { venit: 300000, cost: 100000 } })));
  r = await cer("/rapoarte/indicatori");
  cereLuna("la aceeași lună: EBITDA fără câștig, câștigul pe rândul lui, profitul neatins", r.corp, [
    ["EBITDA (fără vânzările de active)", "150.000,00 lei"],
    ["Marja EBITDA", "3.5%"],
    ["Profit / (pierdere) — sold 121", "220.000,00 lei"],
    ["din care câștig din vânzarea de active (7583 − 6583)", "200.000,00 lei"],
    ["Acoperirea dobânzii (EBIT ÷ dobânzi)", "2.33"],
    // datorie brută ÷ EBITDA = 300.000 / 225.308,64 = 1,33
    ["Datorie brută ÷ EBITDA (anualizat)", "1.33"],
    ["Datorie netă ÷ EBITDA (anualizat)", "0.80"],
    ["Cash flow din exploatare (CFO)", "-60.000,00 lei"],
    ["Cash flow din investiții (CFI)", "100.000,00 lei"],
  ]);
  cere("cash flow-ul se leagă și cu câștigul mutat la investiții", r.corp, ["Verificarea cash flow-ului", "Se leagă."]);
  cereEstimat("la final de an: câștigul o singură dată, activitatea înmulțită", r.corp, [
    ["Profit / (pierdere) — sold 121", "230.813,19 lei"],
    ["din care câștig din vânzarea de active (7583 − 6583)", "200.000,00 lei"],
    ["EBITDA (fără vânzările de active)", "231.098,90 lei"],
    ["Capitaluri proprii", "430.813,19 lei"],
  ]);
  cere("nota estimării spune că, câștigul intră o dată", r.corp, ["Câștigul din vânzarea de active (200.000,00 lei) s-a făcut o dată", "Profitul din activitate păstrează deci marja realizată până acum (0.5%)"]);
  cere("comentariul rezultatului spune cât e din activitate", r.corp, ["Din el, 200.000,00 lei e câștigul din vânzarea de active", "din activitate rămân 20.000,00 lei"]);
  cere("indicatorul EBITDA din dosar spune ce s-a scăzut", r.corp, ["− câștigul din vânzarea de active (200.000,00 lei, care nu e activitate)"]);
  const randCastig = (sectiune(r.corp, "La aceeași lună, pe trei ani").split("<tr>").find((t) => t.includes("din care câștig din vânzarea de active")) || "")
    .match(/<td>([\s\S]*?)<\/td>/g) || [];
  const celuleCastig = randCastig.map((x) => x.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).slice(1, 4);
  if (JSON.stringify(celuleCastig) === JSON.stringify(["200.000,00 lei", "0,00 lei", "0,00 lei"])) ok("anii fără vânzări de active au câștigul 0, pe rândul lui");
  else rau("anii fără vânzări de active au câștigul 0, pe rândul lui", JSON.stringify(celuleCastig));
  rulaj("DELETE FROM balante_snapshot WHERE eticheta = '2026 la 31.08'");
  rulaj(balanta("2026 la 31.08", "2026-01-01", "2026-08-31", cu({ ca: 4300000, profit: 220000 })));

  // ---- partea scrisă a dosarului ------------------------------------------
  // Fixtura are profit pozitiv și structură slabă, deci comentariul trebuie să
  // conțină și rânduri „bun", și rânduri sub țintă, cu plan de măsuri.
  rulaj("DELETE FROM setari_app WHERE cheie LIKE 'banca_%'");
  r = await cer("/rapoarte/indicatori");
  cere(
    "comentariul indicatorilor se scrie singur, din cifre",
    r.corp,
    [
      "Comentariul indicatorilor",
      "EBITDA și marja EBITDA",
      "Equity ratio (capitaluri proprii ÷ total activ)",
      "Gradul de îndatorare: leverage, gearing și datorie ÷ EBITDA (brută și netă)",
      "Lichiditatea curentă",
      "Rotația stocurilor",
      "Cash flow din exploatare (CFO)",
      "Plan de măsuri",
      "[de completat",
      "Pârghii:",
    ]
  );
  cere("editorul de texte apare la admin", r.corp, ["Partea scrisă a dosarului", "Prezentarea firmei", "Ce cerem băncii"]);
  cere("agentul nu vede editorul", (await cer("/rapoarte/indicatori", { user: { id: 9, nume: "Agent", rol: "vanzari" } })).corp, [], ["Partea scrisă a dosarului"]);

  // dosarul tipărit, fără prezentare scrisă încă
  let rb2 = await cer("/rapoarte/indicatori/raport-banca");
  cere(
    "dosarul spune că prezentarea lipsește, nu o inventează",
    rb2.corp,
    ["Prezentarea firmei", "nu e scrisă încă", "Comentariul indicatorilor"]
  );

  // scriem prezentarea și măsurile
  await cer("/rapoarte/indicatori/text", { metoda: "post", body: { cheie: "prezentare", valoare: "Firma face saci menajeri din 2010.\n\nClientii sunt retaileri mari." } });
  await cer("/rapoarte/indicatori/text", { metoda: "post", body: { cheie: "concluzie", valoare: "Cerem o linie de 500.000 lei." } });
  rb2 = await cer("/rapoarte/indicatori/raport-banca");
  cere(
    "textele scrise de om intră în dosar",
    rb2.corp,
    ["Firma face saci menajeri din 2010.", "Clientii sunt retaileri mari.", "Ce cerem băncii", "Cerem o linie de 500.000 lei."],
    ["nu e scrisă încă"]
  );

  // textul e redat ca text, nu ca HTML
  await cer("/rapoarte/indicatori/text", { metoda: "post", body: { cheie: "prezentare", valoare: "<script>alert(1)</script> firma noastra" } });
  rb2 = await cer("/rapoarte/indicatori/raport-banca");
  if (rb2.corp.includes("&lt;script&gt;") && !rb2.corp.includes("<script>alert(1)</script>")) ok("textul liber e redat ca text, nu executat");
  else rau("textul liber e redat ca text, nu executat");

  // un agent nu poate scrie textele dosarului
  await cer("/rapoarte/indicatori/text", { metoda: "post", user: { id: 9, nume: "Agent", rol: "vanzari" }, body: { cheie: "concluzie", valoare: "SCRIS DE AGENT" } });
  rb2 = await cer("/rapoarte/indicatori/raport-banca");
  cere("doar adminul scrie textele dosarului", rb2.corp, [], ["SCRIS DE AGENT"]);
  rulaj("DELETE FROM setari_app WHERE cheie LIKE 'banca_%'");

  // ---- etapa 3: fără nicio balanță ----------------------------------------
  rulaj("DELETE FROM balante_snapshot");
  r = await cer("/rapoarte/indicatori");
  cere(
    "fără balanțe, raportul nu crapă și cere încărcarea lor",
    r.corp,
    ["Balanțe istorice", "Indicatorii dosarului de credit", "Top 5 furnizori"],
    ["La aceeași lună, pe trei ani", "Evoluția pe luni"]
  );

  // ---- curățenie ----------------------------------------------------------
  rulaj("TRUNCATE plati, facturi_linii, facturi RESTART IDENTITY CASCADE");
  rulaj("DELETE FROM parteneri WHERE cui IN ('RO-IND-C','RO-IND-C2','RO-IND-C3','RO-IND-F1','RO-IND-F2')");

  console.log(`\n${rele ? rele + " probleme" : "Totul curat."}  (${interogari} interogări SQL)\n`);
  process.exit(rele ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
