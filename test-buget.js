"use strict";
// Test pentru bugetul de venituri și cheltuieli.
//
// Ce apără, în ordinea în care doare dacă se strică:
//   • UN CONT ÎNTR-O SINGURĂ CATEGORIE. Numărat de două ori, totalul iese mai
//     mare decât realitatea și nimic nu pare stricat — cea mai urâtă formă de
//     greșeală, fiindcă arată credibil;
//   • CONTURILE NEPRINSE SE VĂD. Un buget „complet" din care lipsesc 200.000
//     de lei dintr-un cont uitat e mai rău decât unul evident incomplet;
//   • sinteticul nu se adună peste analiticele lui (607 peste 6071);
//   • prefixul cel mai lung câștigă: 607 e „Mărfuri vândute", nu „Materii
//     prime" doar fiindcă începe cu 60;
//   • cheltuiala se ia pe debit, venitul pe credit. Inversate, bugetul arată
//     profit unde e pierdere.
//
// Rulează pe PostgreSQL real, prin psql (vezi test-depozit.js pentru de ce).
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, {
  PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp",
});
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
const exec = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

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

const mod = require(path.join(RAD, "modules", "buget.js"));
const { explicatia } = require(path.join(RAD, "lib", "conturi.js"));
const rute = { get: {}, post: {} };
mod.register({
  get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; },
  post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; },
});

const res = () => {
  const o = { cod: 0, antet: null, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; };
  o.setHeader = () => {};
  o.end = (b) => { o.corp = b || ""; };
  return o;
};
const VALI = { id: 1, nume: "Vali", rol: "admin" };
const GABI = { id: 3, nume: "Gabriela", rol: "vanzari" };
async function cer(cale, { user = VALI, params = {}, query = {}, body = null, metoda = "get" } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("ruta lipsește: " + metoda.toUpperCase() + " " + cale);
  const r = res();
  await h({ user, params, query, body: body || {}, res: r, req: { url: cale } });
  return r;
}

let rele = 0;
const ok = (e) => console.log("  ok       " + e);
const rau = (e, d) => { console.log("  PROBLEMĂ " + e + (d ? ": " + d : "")); rele++; };
function egal(eticheta, avut, asteptat) {
  const a = JSON.stringify(avut), b = JSON.stringify(asteptat);
  if (a !== b) rau(eticheta, "am " + a + ", așteptam " + b); else ok(eticheta + " = " + b);
}
const rot = (v) => Math.round(Number(v));

const AN = 2091; // an de test, ca să nu atingem bugetele reale
const E25 = "TEST BUGET 2089";
const E26 = "TEST BUGET 2090";

(async () => {
  for (const s of [
    `CREATE TABLE IF NOT EXISTS buget_categorii (
       id SERIAL PRIMARY KEY, an INTEGER NOT NULL, fel TEXT NOT NULL, nume TEXT NOT NULL,
       ordine INTEGER NOT NULL DEFAULT 100, bugetat REAL NOT NULL DEFAULT 0, nota TEXT,
       creat_la TEXT DEFAULT to_char(now(),'YYYY-MM-DD HH24:MI:SS'))`,
    `CREATE TABLE IF NOT EXISTS buget_conturi (
       id SERIAL PRIMARY KEY, categorie_id INTEGER NOT NULL REFERENCES buget_categorii(id), cont TEXT NOT NULL)`,
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_buget_conturi_unic ON buget_conturi (categorie_id, cont)",
    `CREATE TABLE IF NOT EXISTS buget_valori (
       id SERIAL PRIMARY KEY, an INTEGER NOT NULL, luna INTEGER NOT NULL,
       categorie_id INTEGER NOT NULL REFERENCES buget_categorii(id), cont TEXT, suma REAL NOT NULL DEFAULT 0)`,
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_buget_valori_unic ON buget_valori (an, luna, categorie_id, COALESCE(cont, ''))",
    `DELETE FROM buget_valori WHERE an = ${AN}`,
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${AN})`,
    `DELETE FROM buget_categorii WHERE an = ${AN}`,
    `DELETE FROM balante_snapshot WHERE eticheta LIKE 'TEST BUGET %'`,
    // 2089: an încheiat. 2090: opt luni (01.01 → 31.08), ca să testăm anualizarea.
    // ATENȚIE la fixtura asta: Conta ÎNCHIDE LUNAR clasele 6 și 7 prin 121,
    // deci pe fiecare cont debitul și creditul ajung EGALE. Dacă fixtura ar
    // avea doar o parte completată, testul ar trece și cu formula greșită
    // („credit minus debit"), care pe date reale dă zero peste tot.
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c) VALUES
       ('${E25}','2089-01-01','2089-12-31','607','Cheltuieli marfuri',100000,100000),
       ('${E25}','2089-01-01','2089-12-31','6021','Consumabile',20000,20000),
       ('${E25}','2089-01-01','2089-12-31','641','Salarii',300000,300000),
       ('${E25}','2089-01-01','2089-12-31','666','Dobanzi',50000,50000),
       ('${E25}','2089-01-01','2089-12-31','6588','Cheltuiala rara',7000,7000),
       ('${E25}','2089-01-01','2089-12-31','707','Venituri marfuri',900000,900000),
       ('${E25}','2089-01-01','2089-12-31','6','Total clasa 6',477000,477000),
       ('${E25}','2089-01-01','2089-12-31','60','Total grupa 60',120000,120000)`,
    // Balanțe LUNARE cumulate, ca să putem verifica defalcarea pe luni:
    // „la 31.01" = ianuarie, „la 28.02" = ianuarie + februarie.
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c) VALUES
       ('${E26} ian','2090-01-01','2090-01-31','607','Cheltuieli marfuri',10000,10000),
       ('${E26} ian','2090-01-01','2090-01-31','6021','Consumabile',2000,2000),
       ('${E26} ian','2090-01-01','2090-01-31','641','Salarii',25000,25000),
       ('${E26} ian','2090-01-01','2090-01-31','666','Dobanzi',5000,5000),
       ('${E26} ian','2090-01-01','2090-01-31','6588','Cheltuiala rara',400,400),
       ('${E26} ian','2090-01-01','2090-01-31','707','Venituri marfuri',70000,70000)`,
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c) VALUES
       ('${E26} feb','2090-01-01','2090-02-28','607','Cheltuieli marfuri',22000,22000),
       ('${E26} feb','2090-01-01','2090-02-28','6021','Consumabile',4200,4200),
       ('${E26} feb','2090-01-01','2090-02-28','641','Salarii',50000,50000),
       ('${E26} feb','2090-01-01','2090-02-28','666','Dobanzi',10000,10000),
       ('${E26} feb','2090-01-01','2090-02-28','6588','Cheltuiala rara',800,800),
       ('${E26} feb','2090-01-01','2090-02-28','707','Venituri marfuri',150000,150000)`,
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c) VALUES
       ('${E26}','2090-01-01','2090-08-31','607','Cheltuieli marfuri',80000,80000),
       ('${E26}','2090-01-01','2090-08-31','6021','Consumabile',16000,16000),
       ('${E26}','2090-01-01','2090-08-31','641','Salarii',200000,200000),
       ('${E26}','2090-01-01','2090-08-31','666','Dobanzi',40000,40000),
       ('${E26}','2090-01-01','2090-08-31','6588','Cheltuiala rara',3000,3000),
       ('${E26}','2090-01-01','2090-08-31','707','Venituri marfuri',600000,600000)`,
  ]) exec(s);

  // --- regulile de bază -------------------------------------------------------
  egal("cheltuială sau venit, după prima cifră",
    [mod.felulContului("607"), mod.felulContului("707"), mod.felulContului("401")],
    ["cheltuiala", "venit", null]);
  egal("prefixul cel mai lung câștigă: 607 nu cade la „materii prime”",
    mod.categoriaImplicita("607").nume, "Mărfuri vândute");
  egal("iar 6021 cade unde trebuie", mod.categoriaImplicita("6021").nume, "Materii prime și materiale");
  egal("„1.234,50” e un număr", mod.suma("1.234,50"), 1234.5);
  egal("și „1234.5” la fel", mod.suma("1234.5"), 1234.5);

  // --- realizatul pe cont ------------------------------------------------------
  const r25 = await mod.realizatPeCont(E25);
  egal("rândurile de grup (6, 60) nu se adună peste conturile lor",
    [...r25.keys()].sort(), ["6021", "641", "6588", "666", "607", "707"].sort());
  egal("cheltuiala e pe debit, venitul pe credit — nu diferența dintre ele",
    [r25.get("607").val, r25.get("707").val], [100000, 900000]);
  if (r25.get("707").val === 0) rau("închiderea lunară prin 121 a anulat veniturile");
  else ok("închiderea lunară prin 121 nu anulează cifrele");

  // --- tabloul ------------------------------------------------------------------
  const d = await mod.tabloul(AN);
  egal("balanța anului încheiat e găsită", d.balante.ante2 && d.balante.ante2.eticheta, E25);
  egal("și cea a anului parțial", d.balante.ante1 && d.balante.ante1.eticheta, E26);
  if (Math.abs(d.luniAnte1 - 8) > 0.3) rau("n-a socotit corect lunile acoperite", String(d.luniAnte1));
  else ok("balanța parțială e văzută ca 8 luni (" + d.luniAnte1.toFixed(1) + ")");

  egal("totalul cheltuielilor pe anul încheiat", rot(d.totaluri.cheltuieli.ante2), 477000);
  egal("totalul veniturilor pe anul încheiat", rot(d.totaluri.venituri.ante2), 900000);
  egal("anualizarea urcă cele 8 luni la 12",
    rot(d.totaluri.cheltuieli.ante1Anualizat), rot(339000 * (12 / d.luniAnte1)));

  // Categoriile s-au făcut singure, din conturile care chiar apar în balanțe.
  const numeCheltuieli = d.cheltuieli.map((x) => x.nume).sort();
  if (!numeCheltuieli.includes("Mărfuri vândute") || !numeCheltuieli.includes("Salarii"))
    rau("categoriile implicite nu s-au creat", numeCheltuieli.join(", "));
  else ok("categoriile s-au creat singure din conturile din balanță (" + numeCheltuieli.length + ")");

  egal("niciun cont neprins la prima deschidere", d.neacoperite.length, 0);
  egal("niciun cont în două categorii", d.dublate.length, 0);

  // --- scoaterea unui cont îl face vizibil ca neprins ---------------------------
  await cer("/buget/:an/salveaza", { metoda: "post", params: { an: String(AN) }, body: { scoate: "666" } });
  const d2 = await mod.tabloul(AN);
  egal("un cont scos din categoria lui apare la «neprinse»",
    d2.neacoperite.map((x) => x.cont), ["666"]);
  egal("și cu suma lui, ca să se vadă cât lipsește din total", rot(d2.neacoperite[0].ante2), 50000);
  egal("totalul scade exact cu el", rot(d2.totaluri.cheltuieli.ante2), 477000 - 50000);

  // --- mutarea într-o altă categorie NU dublează --------------------------------
  const salarii = d2.cheltuieli.find((x) => x.nume === "Salarii");
  await cer("/buget/:an/muta", {
    metoda: "post", params: { an: String(AN) },
    body: { cont: "666", categorie_id: String(salarii.id) },
  });
  const d3 = await mod.tabloul(AN);
  egal("contul mutat nu mai e neprins", d3.neacoperite.length, 0);
  egal("și nu e în două categorii deodată", d3.dublate.length, 0);
  egal("totalul se întoarce la cât era", rot(d3.totaluri.cheltuieli.ante2), 477000);
  egal("iar suma a aterizat în categoria în care am pus-o",
    rot(d3.cheltuieli.find((x) => x.nume === "Salarii").ante2), 350000);

  // --- scrierea bugetului ---------------------------------------------------------
  const marfuri = d3.cheltuieli.find((x) => x.nume === "Mărfuri vândute");
  await cer("/buget/:an/salveaza", {
    metoda: "post", params: { an: String(AN) },
    body: { ["b_" + marfuri.id]: "123.456,78" },
  });
  const d4 = await mod.tabloul(AN);
  // Bugetul efectiv e suma celor 12 luni, fiecare = anualul/12 — deci apare
  // zgomotul obișnuit al virgulei mobile. Se compară cu toleranță de un ban,
  // nu pe egalitate exactă.
  const aproape = (eticheta, avut, asteptat, toleranta) => {
    if (Math.abs(Number(avut) - Number(asteptat)) <= toleranta)
      ok(eticheta + " = " + Math.round(Number(avut) * 100) / 100);
    else rau(eticheta, "am " + avut + ", așteptam " + asteptat);
  };
  aproape("cifra scrisă de om ajunge în buget",
    d4.cheltuieli.find((x) => x.nume === "Mărfuri vândute").bugetat, 123456.78, 0.01);

  // --- prepopularea din anul anterior anualizat ------------------------------------
  await cer("/buget/:an/salveaza", { metoda: "post", params: { an: String(AN) }, body: { prepopuleaza: "1" } });
  const d5 = await mod.tabloul(AN);
  aproape("prepopularea pune anualizatul peste tot",
    d5.totaluri.cheltuieli.bugetat, d5.totaluri.cheltuieli.ante1Anualizat, 1);

  // --- prepopularea cu creștere ------------------------------------------------------
  // Procentul se aplică pe FIECARE linie. Dacă s-ar aplica pe total, rândurile
  // n-ar mai însuma totalul și corectarea rând cu rând ar deveni imposibilă.
  await cer("/buget/:an/salveaza", {
    metoda: "post", params: { an: String(AN) }, body: { prepopuleaza: "1", crestere: "10" },
  });
  const d6 = await mod.tabloul(AN);
  aproape("creșterea de 10% urcă totalul cu exact 10%",
    d6.totaluri.cheltuieli.bugetat, d6.totaluri.cheltuieli.ante1Anualizat * 1.1, 1);
  aproape("și se vede pe fiecare linie, nu doar pe total",
    d6.cheltuieli.find((x) => x.nume === "Salarii").bugetat,
    d6.cheltuieli.find((x) => x.nume === "Salarii").ante1Anualizat * 1.1, 1);
  // Fiecare categorie se scrie rotunjită la doi bani; însumate, pot ieși
  // câțiva bani față de produsul nerotunjit. Un leu toleranță.
  aproape("veniturile cresc și ele",
    d6.totaluri.venituri.bugetat, d6.totaluri.venituri.ante1Anualizat * 1.1, 1);

  // Procent scris cu virgulă, și unul negativ — amândouă sunt cifre.
  await cer("/buget/:an/salveaza", {
    metoda: "post", params: { an: String(AN) }, body: { prepopuleaza: "1", crestere: "-7,5" },
  });
  const d7 = await mod.tabloul(AN);
  aproape("un procent negativ scris cu virgulă scade bugetul",
    d7.totaluri.cheltuieli.bugetat, d7.totaluri.cheltuieli.ante1Anualizat * 0.925, 1);

  // Gol înseamnă zero la sută, nu „nu aplica” — butonul tot prepopulează.
  await cer("/buget/:an/salveaza", {
    metoda: "post", params: { an: String(AN) }, body: { prepopuleaza: "1", crestere: "" },
  });
  const d8 = await mod.tabloul(AN);
  aproape("fără procent scris, prepopularea pune exact anualizatul",
    d8.totaluri.cheltuieli.bugetat, d8.totaluri.cheltuieli.ante1Anualizat, 1);

  // --- realizatul pe LUNĂ, din balanțe cumulate ---------------------------------------
  // Balanțele din Conta sunt cumulate de la 1 ianuarie. Dacă s-ar citi direct,
  // februarie ar apărea cu cifra lui ianuarie inclusă — plauzibil și greșit.
  const lunar = await mod.realizatLunar(2090);
  egal("ianuarie e cât zice balanța de ianuarie", rot(lunar.peLuna.get("607")[0]), 10000);
  egal("februarie e DIFERENȚA, nu cumulatul", rot(lunar.peLuna.get("607")[1]), 12000);
  egal("la fel la venituri", rot(lunar.peLuna.get("707")[1]), 80000);
  egal("lunile fără balanță rămân necunoscute, nu zero",
    [lunar.acoperite[0], lunar.acoperite[1], lunar.acoperite[8], lunar.acoperite[11]],
    [true, true, false, false]);

  // --- BALANȚA VECHE CU PERIOADĂ LUNGĂ -------------------------------------------------
  // Cazul real din 09.2026: pe 14.09 s-a tras „01.01 → 14.09", dar august nu era
  // postat, deci conținea cifrele până la 31.07. Pe 19.09 s-a tras „01.01 → 31.08",
  // cu august închis. Sortate după perioadă, cea de pe 14.09 pare cea mai proaspătă,
  // și scădea din septembrie exact cât adusese august — un storno care nu există.
  for (const s of [
    `UPDATE balante_snapshot SET incarcat_la = '2090-02-01 08:00:00' WHERE eticheta = '${E26} ian'`,
    `UPDATE balante_snapshot SET incarcat_la = '2090-03-01 08:00:00' WHERE eticheta = '${E26} feb'`,
    `UPDATE balante_snapshot SET incarcat_la = '2090-09-19 15:15:00' WHERE eticheta = '${E26}'`,
    // Balanța veche: perioadă mai lungă (14.09), trasă mai devreme (14.09 < 19.09),
    // cu cifrele rămase la nivelul lui februarie.
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c, incarcat_la) VALUES
       ('${E26} veche','2090-01-01','2090-09-14','607','Cheltuieli marfuri',22000,22000,'2090-09-14 05:30:00'),
       ('${E26} veche','2090-01-01','2090-09-14','6021','Consumabile',4200,4200,'2090-09-14 05:30:00'),
       ('${E26} veche','2090-01-01','2090-09-14','641','Salarii',50000,50000,'2090-09-14 05:30:00'),
       ('${E26} veche','2090-01-01','2090-09-14','666','Dobanzi',10000,10000,'2090-09-14 05:30:00'),
       ('${E26} veche','2090-01-01','2090-09-14','6588','Cheltuiala rara',800,800,'2090-09-14 05:30:00'),
       ('${E26} veche','2090-01-01','2090-09-14','707','Venituri marfuri',150000,150000,'2090-09-14 05:30:00')`,
  ]) exec(s);

  const snap = await mod.snapshoturileAnului(2090);
  egal("balanța veche cu perioadă lungă e sărită",
    [snap.bune.map((x) => x.eticheta), snap.ignorate.map((x) => x.eticheta)],
    [[`${E26} ian`, `${E26} feb`, E26], [`${E26} veche`]]);
  egal("și se spune de ce, cu cifrele la vedere",
    /rulaj cumulat .* la 14\.09\.2090, sub cel de la 31\.08\.2090/.test(snap.ignorate[0].motiv),
    true);
  egal("balanța de referință rămâne cea de la 31.08, nu cea de la 14.09",
    (await mod.balantaAnului(2090)).eticheta, E26);

  const lunar2 = await mod.realizatLunar(2090);
  egal("septembrie NU inventează un storno de -450.000",
    [lunar2.peLuna.get("707")[8], lunar2.acoperite[8]], [null, false]);
  egal("august rămâne întreg", rot(lunar2.peLuna.get("707")[7]), 450000);
  egal("iar totalul anului e cel din balanța bună", rot(mod.LUNI.reduce((s, _, i) => {
    const v = lunar2.peLuna.get("707")[i];
    return v == null ? s : s + v;
  }, 0)), 600000);

  // …dar ORA tragerii nu e criteriu. Balanța anuală pe un an încheiat e trasă o
  // dată și gata; dacă după ea se mai trage una scurtă, anuala rămâne cea bună.
  // (Prima variantă a regulii compara orele și arunca anuala pe 2025 — 9,3
  // milioane în loc de 18,6.)
  for (const s of [
    `UPDATE balante_snapshot SET incarcat_la = '2090-08-20 09:00:00' WHERE eticheta = '${E25}'`,
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c, incarcat_la) VALUES
       ('${E25} scurt','2089-01-01','2089-06-30','607','Cheltuieli marfuri',40000,40000,'2090-09-20 09:00:00'),
       ('${E25} scurt','2089-01-01','2089-06-30','6021','Consumabile',9000,9000,'2090-09-20 09:00:00'),
       ('${E25} scurt','2089-01-01','2089-06-30','641','Salarii',140000,140000,'2090-09-20 09:00:00'),
       ('${E25} scurt','2089-01-01','2089-06-30','666','Dobanzi',22000,22000,'2090-09-20 09:00:00'),
       ('${E25} scurt','2089-01-01','2089-06-30','6588','Cheltuiala rara',3000,3000,'2090-09-20 09:00:00'),
       ('${E25} scurt','2089-01-01','2089-06-30','707','Venituri marfuri',400000,400000,'2090-09-20 09:00:00')`,
  ]) exec(s);

  const snap89 = await mod.snapshoturileAnului(2089);
  egal("balanța anuală trasă mai devreme decât una scurtă NU e aruncată",
    [snap89.bune.map((x) => x.eticheta), snap89.ignorate.length],
    [[`${E25} scurt`, E25], 0]);
  egal("și ea rămâne balanța de referință pe anul încheiat",
    (await mod.balantaAnului(2089)).eticheta, E25);

  for (const s of [
    `DELETE FROM balante_snapshot WHERE eticheta = '${E26} veche'`,
    `DELETE FROM balante_snapshot WHERE eticheta = '${E25} scurt'`,
  ]) exec(s);

  // --- explicația fiecărui subcont ----------------------------------------------------
  // Denumirea din balanță („Alte cheltuieli de exploatare") nu spune ce pui acolo.
  // Lista de mai jos sunt conturile REALE din balanța firmei, la 09.2026: dacă
  // vreunul rămâne fără explicație, pagina îl lasă gol și degeaba e defalcat.
  const conturiReale = ("601 6021 6022 6024 6028 603 604 6051 6052 6058 607 609 611 6123 613 615 617 622 6231 " +
    "6232 624 625 626 627 628 635 641 6421 6422 6451 6453 6458 6461 6581 6583 6584 6588 6651 666 668 6811 691 " +
    "7015 703 704 706 707 708 709 711 7583 7588 7651").split(" ");
  const faraExplicatie = conturiReale.filter((c) => !explicatia(c));
  egal("fiecare cont din balanța reală are explicație", faraExplicatie, []);
  egal("prefixul cel mai lung câștigă și la explicații",
    [explicatia("6022").slice(0, 8), explicatia("6027").slice(0, 8)],
    ["Motorină", "Ce se co"]);
  egal("un analitic inventat de contabilă tot primește explicația grupei",
    explicatia("60712345") === explicatia("607"), true);
  egal("un cont care nu e nici 6 nici 7 n-are ce explica", explicatia("401"), "");

  // --- bugetul pe lună și pe subcont ---------------------------------------------------
  const d9 = await mod.tabloul(AN);
  const catMarfuri = d9.cheltuieli.find((x) => x.nume === "Mărfuri vândute");
  const anualMarfuri = catMarfuri.bugetatAnual;

  let v = await mod.valorileBuget(AN);
  egal("fără nimic scris, luna vine din anualul împărțit la 12",
    [rot(mod.bugetLuna(catMarfuri, 3, v).suma), mod.bugetLuna(catMarfuri, 3, v).din],
    [rot(anualMarfuri / 12), "anual/12"]);

  // Scris pe categorie, pentru o lună anume.
  await cer("/buget/:an/categorie/:id", {
    metoda: "post", params: { an: String(AN), id: String(catMarfuri.id) },
    body: { ["v__3"]: "9.000" },
  });
  v = await mod.valorileBuget(AN);
  egal("cifra scrisă pe categorie bate anualul împărțit la 12",
    [mod.bugetLuna(catMarfuri, 3, v).suma, mod.bugetLuna(catMarfuri, 3, v).din], [9000, "categorie"]);

  // Scris pe subcont: bate cifra de categorie.
  await cer("/buget/:an/categorie/:id", {
    metoda: "post", params: { an: String(AN), id: String(catMarfuri.id) },
    body: { ["v_607_3"]: "4.500" },
  });
  v = await mod.valorileBuget(AN);
  egal("suma subconturilor bate cifra de categorie",
    [mod.bugetLuna(catMarfuri, 3, v).suma, mod.bugetLuna(catMarfuri, 3, v).din], [4500, "subconturi"]);

  // Golirea celulei o șterge, iar nivelul de deasupra redevine cel care contează.
  await cer("/buget/:an/categorie/:id", {
    metoda: "post", params: { an: String(AN), id: String(catMarfuri.id) },
    body: { ["v_607_3"]: "" },
  });
  v = await mod.valorileBuget(AN);
  egal("golind subcontul, cifra de categorie redevine cea care contează",
    [mod.bugetLuna(catMarfuri, 3, v).suma, mod.bugetLuna(catMarfuri, 3, v).din], [9000, "categorie"]);

  // Un subcont care nu aparține categoriei e ignorat, nu scris aiurea.
  await cer("/buget/:an/categorie/:id", {
    metoda: "post", params: { an: String(AN), id: String(catMarfuri.id) },
    body: { ["v_641_4"]: "1000" },
  });
  v = await mod.valorileBuget(AN);
  egal("un subcont străin de categorie nu se scrie", v.has(catMarfuri.id + "|641|4"), false);

  // „Împarte pe 12" întinde o sumă anuală egal pe luni, pe rândul de categorie.
  await cer("/buget/:an/categorie/:id", {
    metoda: "post", params: { an: String(AN), id: String(catMarfuri.id) },
    body: { actiune: "imparte", imparte: "120.000" },
  });
  v = await mod.valorileBuget(AN);
  egal("împărțirea pe 12 pune aceeași cifră pe fiecare lună",
    [mod.bugetLuna(catMarfuri, 1, v).suma, mod.bugetLuna(catMarfuri, 7, v).suma, mod.bugetLuna(catMarfuri, 12, v).suma],
    [10000, 10000, 10000]);
  const d10 = await mod.tabloul(AN);
  aproape("iar totalul anual al categoriei devine suma lor",
    d10.cheltuieli.find((x) => x.nume === "Mărfuri vândute").bugetat, 120000, 1);

  // --- pagina de categorie ----------------------------------------------------------
  const pc = await cer("/buget/:an/categorie/:id", { params: { an: String(AN), id: String(catMarfuri.id) } });
  const faraPc = pc.corp.replace(/<script[\s\S]*?<\/script>/g, "");
  if (pc.cod !== 200) rau("pagina de categorie nu se deschide", String(pc.cod));
  else if (/NaN|Infinity|undefined</.test(faraPc)) rau("NaN/undefined în pagina de categorie");
  else {
    const lipsa = ["Intră în buget", "Realizat", "Diferență", "ian", "dec", "Pe categorie", 'name="v_607_1"']
      .filter((x) => !faraPc.includes(x));
    if (lipsa.length) rau("lipsește din pagina de categorie", lipsa.join(", "));
    else ok("pagina de categorie arată lunile, subconturile și realizatul (" + pc.corp.length + " octeți)");
  }
  const pcg = await cer("/buget/:an/categorie/:id", { user: GABI, params: { an: String(AN), id: String(catMarfuri.id) } });
  egal("un agent nu vede pagina de categorie", pcg.cod, 403);

  // --- pagina -----------------------------------------------------------------------
  const p = await cer("/buget/:an", { params: { an: String(AN) } });
  const fara = p.corp.replace(/<script[\s\S]*?<\/script>/g, "");
  if (p.cod !== 200) rau("pagina nu se deschide", String(p.cod));
  else if (/NaN|Infinity|undefined</.test(fara)) rau("NaN/undefined în pagină");
  else {
    const lipsa = ["Buget " + AN, "Venituri", "Cheltuieli", "Mărfuri vândute", "Salarii", "Conturi neprinse",
      'name="crestere"', "Salvează bugetul"]
      .filter((x) => !fara.includes(x));
    if (lipsa.length) rau("lipsește din pagină", lipsa.join(", "));
    else ok("pagina se deschide curat (" + p.corp.length + " octeți)");
  }

  const pg = await cer("/buget/:an", { user: GABI, params: { an: String(AN) } });
  egal("un agent de vânzări nu vede bugetul", pg.cod, 403);

  // --- balanța trasă pe O LUNĂ, cu cifre cumulate -----------------------------------
  //
  // CE A PĂȚIT VALI, 01.12.2026: „La buget a dat ceva aberant când am apăsat
  // «pleacă de la 2026 anualizat»." Balanța de referință a lui 2026 era cea de
  // octombrie, trasă din Conta pe o lună („01.10 → 31.10"). Cifrele ei vin din
  // „Total sume", deci sunt cumulate de la 1 ianuarie — zece luni. Anualizarea
  // citea perioada din antet (o lună) și înmulțea cu 12 ÷ 1.
  const L_AN2 = 2094;
  for (const s of [
    `DELETE FROM buget_valori WHERE an = ${L_AN2}`,
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${L_AN2})`,
    `DELETE FROM buget_categorii WHERE an = ${L_AN2}`,
    // 2093, octombrie: „Rulaje perioadă" are doar luna (r_*), „Total sume" e
    // cumulat de la 1 ianuarie (ts_*). Venituri: 1.000.000 în zece luni, din
    // care 100.000 în octombrie. Clasele 6 și 7 se închid lunar: debit = credit.
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c) VALUES
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','607','Cheltuieli marfuri',0,0,60000,60000,600000,600000),
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','641','Salarii',0,0,20000,20000,200000,200000),
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','707','Venituri marfuri',0,0,100000,100000,1000000,1000000),
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','4111','Clienti',50000,0,119000,100000,1240000,1100000),
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','5121','Banca',10000,0,100000,90000,1010000,950000),
       ('TEST BUGET 2093 oct','2093-10-01','2093-10-31','121','Profit si pierdere',0,0,80000,100000,800000,1000000)`,
    // Soldul final al lui 121 = rezultatul celor zece luni (1.000.000 − 800.000).
    `UPDATE balante_snapshot SET sf_c = 200000 WHERE eticheta = 'TEST BUGET 2093 oct' AND cont = '121'`,
  ]) exec(s);
  const L_r93 = await mod.realizatPeCont("TEST BUGET 2093 oct");
  egal("balanța pe o lună: cifrele se iau din „Total sume”, deci sunt cele zece luni cumulate", [L_r93.get("707").val, L_r93.get("607").val, L_r93.dinTotalSume], [1000000, 600000, true]);
  egal("balanța doar cu „Rulaje perioadă” nu e socotită cumulată din Total sume", (await mod.realizatPeCont(E26)).dinTotalSume, false);
  const L_luni = (x) => Math.round(x * 10) / 10;
  egal("câte luni acoperă cifrele: zece (de la 1 ianuarie), nu una (antetul); balanța fără Total sume, exact perioada din antet", [L_luni(mod.luniBalanta({ de_la: "2093-10-01", pana: "2093-10-31", cumulat: L_r93 })), L_luni(mod.luniBalanta({ de_la: "2093-10-01", pana: "2093-10-31", cumulat: new Map() })), mod.luniBalanta(null)], [10, 1, 12]);
  const L_d9 = await mod.tabloul(L_AN2);
  egal("tabloul vede balanța de octombrie ca zece luni", [L_d9.balante.ante1 && L_d9.balante.ante1.eticheta, L_luni(L_d9.luniAnte1)], ["TEST BUGET 2093 oct", 10]);
  aproape("anualizarea: 1.000.000 în zece luni → 1.200.000 pe an, nu 12 milioane", L_d9.totaluri.venituri.ante1Anualizat, 1200000, 6000);
  aproape("…și cheltuielile: 800.000 → 960.000", L_d9.totaluri.cheltuieli.ante1Anualizat, 960000, 5000);
  await cer("/buget/:an/salveaza", { metoda: "post", params: { an: String(L_AN2) }, body: { prepopuleaza: "1", crestere: "10" } });
  const L_d10 = await mod.tabloul(L_AN2);
  aproape("butonul „Pornește de la … anualizat”, cu 10% creștere, scrie 1.320.000 la venituri", L_d10.totaluri.venituri.bugetat, 1320000, 7000);
  if (L_d10.totaluri.venituri.bugetat > 2000000) rau("bugetul prepopulat e aberant", String(L_d10.totaluri.venituri.bugetat));
  else ok("bugetul prepopulat nu mai e de douăsprezece ori mai mare");
  const L_p9 = await cer("/buget/:an", { params: { an: String(L_AN2) } });
  const L_t9 = L_p9.corp.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!/cifrele acoperă 10,0 luni, de la 01\.01\.2093 până la 31\.10\.2093 \(sunt cumulate, chiar dacă balanța e trasă pe o singură lună\)/.test(L_t9)) rau("pagina nu spune câte luni acoperă cifrele", (L_t9.match(/Anualizarea[^.]*\.[^.]*\./) || [""])[0]);
  else ok("pagina spune că cifrele acoperă zece luni, de la 1 ianuarie");
  if (L_p9.corp.includes("data-anualizare-nesigura")) rau("avertismentul de anualizare nesigură apare la zece luni");
  else ok("la zece luni nu apare avertismentul de anualizare nesigură");
  // În pagină trebuie să fie „\n" scris (două semne), nu un rând nou adevărat:
  // un rând nou în mijlocul unui text din onclick strică butonul.
  const L_onclick = (L_p9.corp.match(/name="prepopuleaza"[^>]*onclick="([^"]*)"/) || [])[1] || "";
  if (!L_onclick.includes("2093 anualizat, înainte de creștere:\\nvenituri 1.20") || /[\r\n]/.test(L_onclick)) rau("întrebarea de confirmare nu arată suma anualizată sau are un rând nou adevărat în ea", L_onclick.slice(0, 300));
  else ok("întrebarea de confirmare a butonului arată veniturile și cheltuielile anualizate");
  try { new Function(L_onclick.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")); ok("textul din onclick e JavaScript valid"); }
  catch (e) { rau("textul din onclick nu e JavaScript valid", e.message); }
  // O balanță care chiar acoperă doar două luni: anualizarea rămâne ×6, dar pagina avertizează.
  const L_AN3 = 2096;
  for (const s of [
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${L_AN3})`,
    `DELETE FROM buget_categorii WHERE an = ${L_AN3}`,
    `INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c) VALUES
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','607','Cheltuieli marfuri',0,0,60000,60000,120000,120000),
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','641','Salarii',0,0,20000,20000,40000,40000),
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','707','Venituri marfuri',0,0,100000,100000,200000,200000),
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','4111','Clienti',0,0,1,1,2,2),
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','5121','Banca',0,0,1,1,2,2),
       ('TEST BUGET 2095 feb','2095-02-01','2095-02-28','121','Profit',0,0,1,1,2,2)`,
  ]) exec(s);
  const L_d11 = await mod.tabloul(L_AN3);
  const L_p11 = await cer("/buget/:an", { params: { an: String(L_AN3) } });
  if (Math.abs(L_d11.luniAnte1 - 1.9) > 0.2 || !L_p11.corp.includes("data-anualizare-nesigura")) rau("două luni de cifre: lipsește avertismentul sau lunile sunt greșite", String(L_d11.luniAnte1));
  else ok("două luni de cifre: pagina avertizează că anualizarea e nesigură (×" + L_d11.factorAnte1.toFixed(1) + ")");
  for (const s of [
    `DELETE FROM buget_valori WHERE an IN (${L_AN2}, ${L_AN3})`,
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an IN (${L_AN2}, ${L_AN3}))`,
    `DELETE FROM buget_categorii WHERE an IN (${L_AN2}, ${L_AN3})`,
  ]) exec(s);

  // --- variația stocurilor (71x) se ia net; rezultatul se leagă cu 121 --------------
  //
  // Găsit pe 01.12.2026, pe cifrele lui Vali: pagina arăta rezultat 2026 de 6,99
  // milioane, contul 121 avea 2,01. 711 se creditează la intrarea produsului finit
  // în stoc și se debitează la ieșire; rulajul lui creditor e toată producția la
  // cost. În fixtură: producție 500.000, descărcare 460.000 → net 40.000. 609 e
  // cont de cheltuieli cu sold creditor (reduceri primite): scade costurile.
  //   rezultat = 1.000.000 + 40.000 − 600.000 + 10.000 − 200.000 = 250.000
  const V = (et, de, pana, r) => r.map((x) => `('${et}','${de}','${pana}','${x[0]}','${x[1]}',0,0,0,0,${x[2]},${x[3]},${x[4] || 0},${x[5] || 0})`).join(",");
  const COL = "(eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c)";
  const conturi71 = (profit, extra) => [
    ["707", "Venituri marfuri", 1000000, 1000000], ["711", "Variatia stocurilor", 500000, 500000],
    ["607", "Cheltuieli marfuri", 600000, 600000], ["609", "Reduceri primite", 10000, 10000],
    ["641", "Salarii", 200000, 200000], ["4111", "Clienti", 1, 1], ["5121", "Banca", 1, 1],
  ].concat(profit == null ? [["401", "Furnizori", 1, 1]] : [["121", "Profit si pierdere", 800000, 1050000, 0, profit]]).concat(extra || []);
  for (const s of [
    `INSERT INTO balante_snapshot ${COL} VALUES ${V("TEST BUGET 71 net", "2097-10-01", "2097-10-31", conturi71(250000))}`,
    `INSERT INTO balante_snapshot ${COL} VALUES ${V("TEST BUGET 71 fara 121", "2098-10-01", "2098-10-31", conturi71(null))}`,
    `INSERT INTO balante_snapshot ${COL} VALUES ${V("TEST BUGET 71 nepotrivit", "2099-10-01", "2099-10-31", conturi71(2000000))}`,
  ]) exec(s);
  const b71 = await mod.realizatPeCont("TEST BUGET 71 net");
  const sume = (h) => { let v = 0, c = 0; for (const x of h.values()) { if (x.fel === "venit") v += x.val; else c += x.val; } return [Math.round(v), Math.round(c), Math.round(v - c)]; };
  egal("711 intră net (40.000), nu la rulajul brut (500.000); brutul rămâne ținut minte", [Math.round(b71.get("711").val), b71.get("711").brut, b71.stocuri], [40000, 500000, { brut: 500000, net: 40000 }]);
  egal("609 (reduceri primite) scade cheltuielile, nu le mărește", b71.get("609").val, -10000);
  egal("venituri − cheltuieli = rezultatul din contul 121, la leu", [sume(b71), b71.rezultat121, b71.nepotrivire], [[1040000, 790000, 250000], 250000, 0]);
  const f71 = await mod.realizatPeCont("TEST BUGET 71 fara 121");
  egal("balanță fără contul 121: 711 rămâne la rulajul brut, fără nimic inventat", [f71.get("711").val, f71.get("711").brut, f71.stocuri, f71.rezultat121], [500000, undefined, null, null]);
  const n71 = await mod.realizatPeCont("TEST BUGET 71 nepotrivit");
  egal("rezultat în 121 care nu se poate explica prin stocuri (netul ar trece de brut): 711 rămâne brut și nepotrivirea se spune", [n71.get("711").val, n71.stocuri, n71.nepotrivire], [500000, null, 2000000 - (1000000 + 500000 - 790000)]);
  const s97 = await mod.snapshoturileAnului(2097);
  egal("alegerea balanței de referință compară rulajele brute (netul poate scădea de la o lună la alta)", [s97.bune.length, Math.round(s97.bune[0].total)], [1, 1000000 + 500000 + 600000 + 10000 + 200000]);
  const AN71 = 2098;
  for (const s of [
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${AN71})`,
    `DELETE FROM buget_categorii WHERE an = ${AN71}`,
  ]) exec(s);
  const d71 = await mod.tabloul(AN71);
  aproape("în tablou: rezultatul lui 2097 (venituri − cheltuieli) e cel din 121", d71.totaluri.venituri.ante1 - d71.totaluri.cheltuieli.ante1, 250000, 0.5);
  egal("categoria „Variația stocurilor” arată netul", Math.round(d71.venituri.find((x) => x.nume === "Variația stocurilor").ante1), 40000);
  const p71 = await cer("/buget/:an", { params: { an: String(AN71) } });
  const t71 = p71.corp.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!/Variația stocurilor \(conturile 71x\) e socotită net\./.test(t71) || !/2097 : rulaj brut 500\.000,00 lei, net 40\.000,00 lei, rezultat în 121 250\.000,00 lei/.test(t71)) rau("pagina nu explică variația stocurilor luată net", (t71.match(/Variația stocurilor \(conturile[^.]*\.[\s\S]{0,400}/) || [""])[0].slice(0, 400));
  else ok("pagina explică: rulaj brut, net și rezultatul din 121");
  if (/nu dau rezultatul din contul 121 pe\s+2097/.test(t71)) rau("apare avertismentul de nepotrivire deși 2097 se leagă");
  else ok("fără avertisment de nepotrivire când cifrele se leagă cu 121");
  const AN72 = 2100;
  for (const s of [
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${AN72})`,
    `DELETE FROM buget_categorii WHERE an = ${AN72}`,
  ]) exec(s);
  const p72 = await cer("/buget/:an", { params: { an: String(AN72) } });
  const t72 = p72.corp.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!/nu dau rezultatul din contul 121 pe 2099 \(diferență 1\.290\.000,00 lei; în 121: 2\.000\.000,00 lei\)/.test(t72)) rau("nepotrivirea cu 121 nu e spusă pe pagină", (t72.match(/nu dau rezultatul[\s\S]{0,200}/) || [""])[0]);
  else ok("când cifrele nu se leagă cu 121, pagina o spune cu suma");
  for (const s of [
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an IN (${AN71}, ${AN72}))`,
    `DELETE FROM buget_categorii WHERE an IN (${AN71}, ${AN72})`,
  ]) exec(s);

  // --- curățenie după noi ----------------------------------------------------------
  for (const s of [
    `DELETE FROM buget_valori WHERE an = ${AN}`,
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an = ${AN})`,
    `DELETE FROM buget_categorii WHERE an = ${AN}`,
    "DELETE FROM balante_snapshot WHERE eticheta LIKE 'TEST BUGET %'",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

  console.log("\n" + interogari + " interogări SQL reale.");
  console.log(rele ? rele + " probleme." : "Totul curat.");
  process.exit(rele ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.message); process.exit(1); });
