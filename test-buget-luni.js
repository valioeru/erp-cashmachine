"use strict";
// Bugetul pe luni: bugetat față de realizat, cash flow, ipoteze și sugestii
// (Vali, 08.12.2026; lib/buget-luni.js, modules/buget-luni.js).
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
const modL = require(path.join(RAD, "modules", "buget-luni.js"));
const BL = require(path.join(RAD, "lib", "buget-luni.js"));
const rute = { get: {}, post: {} };
const R = { get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; }, post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; } };
mod.register(R); modL.register(R);
const res = () => { const o = { cod: 0, antet: null, corp: "" }; o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; }; o.setHeader = () => {}; o.end = (b) => { o.corp = b || ""; }; return o; };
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
function egal(eticheta, avut, asteptat) { const a = JSON.stringify(avut), b = JSON.stringify(asteptat); if (a !== b) rau(eticheta, "am " + a + ", așteptam " + b); else ok(eticheta + " = " + b); }
const bine = (e, c, d) => (c ? ok(e) : rau(e, d));

const AN = 2095, P = 2094, ET = "TEST BLUNI";
const curata = () => {
  for (const s of [
    `DELETE FROM buget_ipoteze WHERE an = ${AN}`,
    `DELETE FROM buget_valori WHERE an = ${AN}`,
    `DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an IN (${AN}, ${P}))`,
    `DELETE FROM buget_categorii WHERE an IN (${AN}, ${P})`,
    `DELETE FROM balante_snapshot WHERE eticheta LIKE '${ET}%'`,
  ]) exec(s);
};
const bal = (et, de, pana, randuri) => exec(`INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c, sf_d, sf_c) VALUES ` +
  randuri.map(([c, d, cr, sfd]) => `('${ET} ${et}','${de}','${pana}','${c}','x',${d},${cr},${sfd || 0},0)`).join(","));

(async () => {
  curata();
  // Categoriile anului de test, cu conturile lor.
  const CAT = [["venit", "Vanzari", ["707"]], ["venit", "Active vandute", ["7583"]], ["cheltuiala", "Marfuri", ["607"]], ["cheltuiala", "Salarii", ["641"]],
    ["cheltuiala", "Chirii", ["6123"]], ["cheltuiala", "Dobanzi", ["666"]], ["cheltuiala", "Amortizare", ["6811"]]];
  const id = {};
  CAT.forEach(([fel, nume, conturi], k) => {
    id[nume] = Number(q(`INSERT INTO buget_categorii (an, fel, nume, ordine) VALUES (${AN}, '${fel}', '${nume}', ${k}) RETURNING id`)[0].id);
    for (const c of conturi) exec(`INSERT INTO buget_conturi (categorie_id, cont) VALUES (${id[nume]}, '${c}')`);
  });
  const pune = (nume, f) => { for (let l = 1; l <= 12; l++) exec(`INSERT INTO buget_valori (an, luna, categorie_id, cont, suma) VALUES (${AN}, ${l}, ${id[nume]}, NULL, ${f(l)})`); };
  pune("Vanzari", (l) => (l === 2 ? 120000 : 100000));
  pune("Active vandute", () => 0);
  pune("Marfuri", (l) => (l === 2 ? 72000 : 60000));
  pune("Salarii", () => 10000);
  pune("Chirii", () => 5000);
  pune("Dobanzi", () => 1000);
  pune("Amortizare", () => 2000);
  // Anul dinainte: octombrie, noiembrie, decembrie (cumulate) — baza decalajelor.
  bal("p10", `${P}-01-01`, `${P}-10-31`, [["707", 900000, 900000], ["607", 540000, 540000], ["641", 100000, 100000], ["6123", 50000, 50000], ["666", 10000, 10000], ["6811", 20000, 20000]]);
  bal("p11", `${P}-01-01`, `${P}-11-30`, [["707", 1000000, 1000000], ["607", 600000, 600000], ["641", 110000, 110000], ["6123", 55000, 55000], ["666", 11000, 11000], ["6811", 22000, 22000]]);
  bal("p12", `${P}-01-01`, `${P}-12-31`, [["707", 1100000, 1100000], ["607", 660000, 660000], ["641", 120000, 120000], ["6123", 60000, 60000], ["666", 12000, 12000], ["6811", 24000, 24000]]);

  console.log("── Fără nicio lună realizată ────────────────────────────────");
  let sit = await BL.situatia(AN);
  egal("nicio lună cu balanță", [sit.ultimaLuna, sit.acoperite.some(Boolean)], [0, false]);
  egal("bugetul lunii vine din ce e scris pe luni", [sit.tot.venit.bug[0], sit.tot.venit.bug[1], sit.tot.cheltuiala.bug[0], sit.tot.rezultat.bug[0]], [100000, 120000, 78000, 22000]);
  egal("realizatul e necunoscut, nu zero", sit.tot.venit.real[0], null);
  egal("tipul liniilor, după conturi", sit.linii.map((x) => x.tip + "/" + x.natura), ["venit/vanzari", "venit/active", "variabil/alte", "fix/personal", "fix/chirii", "fix/dobanzi", "fix/amortizare"]);
  let cf = await BL.cashflow(AN, sit);
  egal("cash flow ianuarie: încasez noiembrie, plătesc marfa din noiembrie, restul în lună; amortizarea nu intră",
    [cf.randuri.incasari[0], cf.randuri.furnizori[0], cf.randuri.personal[0], cf.randuri.chirii[0], cf.randuri.dobanzi[0], cf.randuri.exploatare[0], cf.randuri.sfarsit[0]],
    [100000, -60000, -10000, -5000, -1000, 24000, 24000]);
  egal("cash flow martie: încasez ianuarie din buget; aprilie: februarie", [cf.randuri.incasari[2], cf.randuri.incasari[3], cf.randuri.furnizori[3]], [100000, 120000, -72000]);
  let s = BL.sugestii(sit, 0, cf);
  bine("fără realizat, sugestiile judecă planul și spun că lipsesc balanțele", s.pe === "plan" && s.deFacut.some((t) => /nicio lună cu balanță/.test(t)) && s.bine.length > 0, JSON.stringify(s));
  let r = await cer("/buget/:an/luni", { params: { an: String(AN) } });
  bine("pagina pe luni: tabelul lunii, tot anul, sugestii pe plan, submeniul", r.cod === 200 && r.corp.includes('data-tabel-luna="1"') && r.corp.includes("data-tabel-an") && r.corp.includes('data-sugestii="plan"') && r.corp.includes("data-subnav-buget") && r.corp.includes("Ce merge bine") && r.corp.includes("Ce trebuie făcut mai bine"), r.cod);
  r = await cer("/buget/:an/luni", { params: { an: String(AN) }, user: GABI });
  egal("doar administratorul vede bugetul pe luni", r.cod, 403);
  r = await cer("/buget/:an", { params: { an: String(AN) } });
  bine("pagina pe categorii are submeniul nou", r.corp.includes("data-subnav-buget") && r.corp.includes(`/buget/${AN}/cashflow`), r.cod);

  console.log("── Ianuarie și februarie realizate ──────────────────────────");
  bal("a01", `${AN}-01-01`, `${AN}-01-31`, [["707", 110000, 110000], ["607", 70000, 70000], ["641", 10000, 10000], ["6123", 6000, 6000], ["666", 1000, 1000], ["6811", 2000, 2000], ["5121", 0, 0, 30000], ["1621", 3000, 0]]);
  bal("a02", `${AN}-01-01`, `${AN}-02-28`, [["707", 220000, 220000], ["607", 130000, 130000], ["641", 20000, 20000], ["6123", 11000, 11000], ["666", 2000, 2000], ["6811", 4000, 4000], ["5121", 0, 0, 25000], ["1621", 6000, 0], ["167", 1500, 0]]);
  sit = await BL.situatia(AN);
  egal("ultima lună cu balanță e februarie", sit.ultimaLuna, 2);
  egal("realizat ianuarie și februarie (luna = diferența dintre balanțele cumulate)", [sit.tot.venit.real[0], sit.tot.venit.real[1], sit.tot.cheltuiala.real[0], sit.tot.cheltuiala.real[1], sit.tot.venit.real[2]], [110000, 110000, 89000, 78000, null]);
  let v = BL.variatie("venit", sit.tot.venit.bug[0], sit.tot.venit.real[0]);
  egal("venituri ianuarie: +10.000 lei, +10%, în favoare", [v.abs, Math.round(v.pct * 1000) / 1000, v.bun], [10000, 0.1, true]);
  const chirii = sit.linii.find((x) => x.nume === "Chirii");
  v = BL.variatie("cheltuiala", chirii.bug[0], chirii.real[0]);
  egal("chirii ianuarie: +1.000 lei, +20%, împotrivă", [v.abs, Math.round(v.pct * 1000) / 1000, v.bun], [1000, 0.2, false]);
  v = BL.variatie("venit", sit.tot.venit.bug[1], sit.tot.venit.real[1]);
  egal("venituri februarie: −10.000 lei, împotrivă", [v.abs, v.bun], [-10000, false]);
  const cu = BL.cumulat(sit.tot.rezultat, 2, sit.acoperite);
  egal("rezultat cumulat ianuarie–februarie: bugetat 52.000, realizat 53.000", [cu.bug, cu.real], [52000, 53000]);
  cf = await BL.cashflow(AN, sit);
  egal("din balanță: numerarul la sfârșit de lună și ratele plătite (162 + 167)", [cf.realizat.numerar.slice(0, 3), cf.realizat.rate.slice(0, 3)], [[30000, 25000, null], [3000, 4500, null]]);
  s = BL.sugestii(sit, 1, cf);
  bine("ianuarie: la «bine» veniturile peste buget; la «de făcut» chiria fixă peste buget și variabilele 63,6% față de 60,0%",
    s.pe === "realizat" && s.bine.some((t) => /Veniturile din ianuarie/.test(t)) && s.deFacut.some((t) => /Chirii \(cheltuială fixă\): peste buget cu 1\.000,00 lei/.test(t)) && s.deFacut.some((t) => /63,6% din venituri, față de 60,0%/.test(t)), JSON.stringify(s));
  s = BL.sugestii(sit, 2, cf);
  bine("februarie: veniturile sub buget sunt la «de făcut»; cumulatul peste buget e la «bine»", s.deFacut.some((t) => /Veniturile din februarie/.test(t)) && s.bine.some((t) => /De la începutul anului, rezultatul e peste buget cu 1\.000,00 lei/.test(t)), JSON.stringify(s));
  r = await cer("/buget/:an/luni", { params: { an: String(AN) } });
  bine("pagina se deschide pe ultima lună cu balanță, cu sugestii pe realizat și diferențe colorate", r.corp.includes('data-tabel-luna="2"') && r.corp.includes('data-sugestii="realizat"') && r.corp.includes('class="rau"') && r.corp.includes('class="bun"') && r.corp.includes("cumulat ianuarie–februarie"), r.cod);
  r = await cer("/buget/:an/luni", { params: { an: String(AN) }, query: { luna: "1" } });
  bine("luna se poate alege; ianuarie arată +10,0% la venituri", r.corp.includes('data-tabel-luna="1"') && r.corp.includes("+10,0%") && r.corp.includes("+20,0%"), r.cod);
  r = await cer("/buget/:an/luni", { params: { an: String(AN) }, query: { luna: "5" } });
  bine("o lună fără balanță spune că realizatul e necunoscut", r.corp.includes("n-are balanță încărcată") && r.corp.includes('data-sugestii="plan"'), r.cod);

  // Rândul „Pe categorie" din pagina categoriei (v___<luna>) trebuie să se salveze:
  // până pe 08.12.2026 nu se salva deloc.
  r = await cer("/buget/:an/categorie/:id", { metoda: "post", params: { an: String(AN), id: String(id.Dobanzi) }, body: { v___7: "1.234,56", v___8: "" } });
  egal("cifra scrisă pe categorie, pe o lună, se salvează (și golul o șterge)", q(`SELECT luna, cont, suma FROM buget_valori WHERE an = ${AN} AND categorie_id = ${id.Dobanzi} AND luna IN (7, 8) ORDER BY luna`).map((x) => [Number(x.luna), x.cont, Number(x.suma)]), [[7, null, 1234.56]]);
  exec(`UPDATE buget_valori SET suma = 1000 WHERE an = ${AN} AND categorie_id = ${id.Dobanzi} AND luna = 7`);
  exec(`INSERT INTO buget_valori (an, luna, categorie_id, cont, suma) VALUES (${AN}, 8, ${id.Dobanzi}, NULL, 1000)`);

  console.log("── Ipoteze și cash flow ─────────────────────────────────────");
  r = await cer("/buget/:an/ipoteze", { metoda: "post", params: { an: String(AN) }, body: { inapoi: "cashflow", termen_clienti: "1", termen_furnizori: "2", numerar_initial: "10.000".replace(".", ""), rata_credite: "2000", rata_leasing: "500", investitii_3: "7000" } });
  bine("ipotezele se salvează și întorc la cash flow", /\/cashflow\?salvat=1$/.test(String(r.antet && r.antet.Location)), JSON.stringify(r.antet));
  cf = await BL.cashflow(AN, sit);
  egal("cu clienții la o lună: ianuarie încasează decembrie; ratele și numerarul de pornire intră", [cf.tc, cf.randuri.incasari[0], cf.randuri.incasari[1], cf.randuri.rateCredite[0], cf.randuri.rateLeasing[0], cf.randuri.inceput[0], cf.randuri.sfarsit[0], cf.randuri.investitii[2]], [1, 100000, 100000, -2000, -500, 10000, 31500, -7000]);
  r = await cer("/buget/:an/cashflow", { params: { an: String(AN) } });
  bine("pagina de cash flow: bugetat, realizat din balanță, formularul de ipoteze", r.cod === 200 && r.corp.includes("data-cashflow") && r.corp.includes("NUMERAR LA SFÂRȘITUL LUNII") && r.corp.includes("Rate plătite — realizat") && r.corp.includes("data-ipoteze-cf") && r.corp.includes('name="rata_credite" value="2000"'), r.cod);
  r = await cer("/buget/:an/ipoteze", { metoda: "post", params: { an: String(AN) }, body: { tipuri: "1", ["tip_" + id.Chirii]: "variabil", ["nota_" + id.Chirii]: "se dublează din iunie", note: "Buget de test" } });
  sit = await BL.situatia(AN);
  egal("tipul și nota unei linii se pot schimba", [sit.linii.find((x) => x.nume === "Chirii").tip, sit.linii.find((x) => x.nume === "Chirii").nota], ["variabil", "se dublează din iunie"]);
  r = await cer("/buget/:an/ipoteze", { params: { an: String(AN) } });
  bine("pagina de ipoteze: nota, sezonalitatea anului dinainte, tipurile", r.cod === 200 && r.corp.includes("Buget de test") && r.corp.includes("data-sezonalitate") && r.corp.includes("data-ipoteze-tip") && r.corp.includes("se dublează din iunie"), r.cod);
  r = await cer("/buget/:an/ipoteze", { metoda: "post", params: { an: String(AN) }, body: {}, user: GABI });
  egal("doar administratorul schimbă ipotezele", r.cod, 403);

  curata();
  console.log(rele ? rele + " probleme." : "Totul curat.");
  process.exit(rele ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (_) {} process.exit(1); });
