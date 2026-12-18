"use strict";
// Cartonul din calculatorul de cutii: din stoc (FIFO) sau din listele de prețuri. PostgreSQL real (5433).
//
// CEREREA LUI VALI, 16.12.2026: „Aici alege tipul de carton din stoc sau din lista de prețuri pe care o
// poți urca în Procurement. Funcție de tipul ăsta de carton fă calculul la cutie, sau de la cel din stoc
// după FIFO."
//
// CE APĂRĂ:
//   • FIFO: pentru câte plăci cere lotul, de la paletul intrat cel mai demult; media ponderată; ce nu
//     acoperă stocul, la prețul ultimului palet; paletul fără preț se sare; pe placă se împarte la aria
//     din denumire, pe m² direct; pe kg sau fără format nu apare.
//   • LISTE: cea mai nouă listă a furnizorului; în lei se împarte la curs; în USD nu apare.
//   • PAGINA: lista „Carton” cu cele două grupe; prețul ales intră în costul cutiei, cu explicația;
//     formatul plăcii vine din carton.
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
require(path.join(RAD, "modules", "cutii.js")).register(router);
function res() {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = (k, v) => { o.antet[k] = v; };
  o.end = (b) => { o.corp = b || ""; };
  return o;
}
const unde = (r) => String((r.antet && r.antet.Location) || "");
let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
async function cer(cale, user, query) {
  const r = res();
  await rute.get[cale]({ user, params: {}, query: query || {}, body: {}, res: r, req: { url: cale, method: "GET", headers: {} } });
  return r;
}
const CC = require(path.join(RAD, "lib", "carton-cutii.js"));
const r4 = (v) => Math.round(v * 1e4) / 1e4;

const BC = 98751, E = 98752, KG = 98753, FARA = 98754, FURN = 98761, FURN_USD = 98762;
const ADMIN = { id: 1, nume: "TCC Admin", rol: "admin", sectiuni: "" };
function curata() {
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'TCC-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'TCC-%'`);
  q(`DELETE FROM liste_preturi_linii WHERE lista_id IN (SELECT id FROM liste_preturi WHERE partener_id IN (${FURN}, ${FURN_USD}))`);
  q(`DELETE FROM liste_preturi WHERE partener_id IN (${FURN}, ${FURN_USD})`);
  q(`DELETE FROM parteneri WHERE id IN (${FURN}, ${FURN_USD})`);
  q(`DELETE FROM produse WHERE id IN (${BC}, ${E}, ${KG}, ${FARA})`);
}

(async () => {
  console.log("1. FIFO, fără bază");
  const g = CC.grupeazaStoc([
    { produs_id: 1, denumire: "Placa carton BC 2000x1000", um: "buc", cantitate: 1000, pret: 6, data_intrare: "2026-12-01", palet: "NOU" },
    { produs_id: 1, denumire: "Placa carton BC 2000x1000", um: "buc", cantitate: 1000, pret: 5, data_intrare: "2026-11-01", palet: "VECHI" },
    { produs_id: 2, denumire: "Carton ondulat E", um: "m2", cantitate: 500, pret: 2, data_intrare: "2026-11-05" },
    { produs_id: 3, denumire: "Carton ondulat B 2000x1000", um: "kg", cantitate: 500, pret: 4, data_intrare: "2026-11-05" },
    { produs_id: 4, denumire: "Placa carton C", um: "buc", cantitate: 50, pret: 3, data_intrare: "2026-11-05" },
    { produs_id: 5, denumire: "Folie stretch 17my", um: "kg", cantitate: 50, pret: 3 },
  ]);
  egal("din stoc apar doar cartoanele care se pot aduce la m² (pe placă cu format, sau pe m²)", g.map((x) => x.produs_id).sort(), [1, 2]);
  egal("…paleții, de la cel mai vechi", g.find((x) => x.produs_id === 1).paleti.map((p) => p.palet), ["VECHI", "NOU"]);
  const bc = g.find((x) => x.produs_id === 1);
  egal("1.500 de plăci (3.000 m²): 1.000 de pe cel vechi la 5 lei, 500 de pe cel nou la 6 → 5,3333 lei/placă = 2,6667 lei/m²", r4(CC.fifo(bc, 3000).pret_m2_lei), r4(16000 / 6000));
  egal("…doar 500 de plăci: tot de pe cel vechi, 2,5 lei/m²", r4(CC.fifo(bc, 1000).pret_m2_lei), 2.5);
  const peste = CC.fifo(bc, 5000);
  egal("peste stoc (2.500 de plăci): restul la prețul ultimului palet, și se știe cât a acoperit stocul", [r4(peste.pret_m2_lei), peste.acoperit_m2], [r4((1000 * 5 + 1000 * 6 + 500 * 6) / 5000), 4000]);
  const cuGol = CC.grupeazaStoc([
    { produs_id: 1, denumire: "Placa carton BC 2000x1000", um: "buc", cantitate: 1000, pret: null, data_intrare: "2026-10-01", palet: "FARA" },
    { produs_id: 1, denumire: "Placa carton BC 2000x1000", um: "buc", cantitate: 1000, pret: 5, data_intrare: "2026-11-01", palet: "VECHI" },
  ])[0];
  const fg = CC.fifo(cuGol, 1000);
  egal("paletul fără preț se sare (nu se ghicește) și se spune", [r4(fg.pret_m2_lei), fg.fara_pret_m2], [2.5, 1000]);
  egal("carton pe m²: prețul paletului e chiar pe m²", r4(CC.fifo(g.find((x) => x.produs_id === 2), 100).pret_m2_lei), 2);

  console.log("\n2. Pe bază și pe pagină");
  curata();
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${BC}, 'TCC-BC', 'TCC Placa carton BC 2007x996', 'buc', 1), (${E}, 'TCC-E', 'TCC Carton ondulat E', 'm2', 1), (${KG}, 'TCC-KG', 'TCC Carton ondulat B 2000x1000', 'kg', 1), (${FARA}, 'TCC-F', 'TCC Placa carton C', 'buc', 1)`);
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, data_intrare, pret_unitar) VALUES ('TCC-1', ${BC}, 1000, 'buc', '2026-11-01', 5), ('TCC-2', ${BC}, 1000, 'buc', '2026-12-01', 6), ('TCC-3', ${E}, 800, 'm2', '2026-11-20', 2.1), ('TCC-4', ${KG}, 300, 'kg', '2026-11-20', 4), ('TCC-5', ${FARA}, 30, 'buc', '2026-11-20', 3)`);
  q(`INSERT INTO parteneri (id, nume, tip) VALUES (${FURN}, 'TCC Furnizor Carton SRL', 'furnizor'), (${FURN_USD}, 'TCC Import USD', 'furnizor')`);
  q(`INSERT INTO liste_preturi (partener_id, nume, valabil_de_la, activa, creat_la) VALUES (${FURN}, 'Lista dec', '2026-12-01', 1, '2026-12-01'), (${FURN_USD}, 'Lista USD', '2026-12-01', 1, '2026-12-01')`);
  const L1 = Number(unul(`SELECT id FROM liste_preturi WHERE partener_id = ${FURN}`)), L2 = Number(unul(`SELECT id FROM liste_preturi WHERE partener_id = ${FURN_USD}`));
  q(`INSERT INTO liste_preturi_linii (lista_id, denumire, um, pret, moneda, e_carton, tip_carton, lungime_mm, latime_mm, pret_m2, ordine) VALUES (${L1}, 'Carton BC 2000x1000', 'm2', 2.625, 'RON', 1, 'BC', 2000, 1000, 2.625, 1), (${L1}, 'Carton E', '1000 m2', 450, 'EUR', 1, 'E', NULL, NULL, 0.45, 2), (${L2}, 'Carton B', 'm2', 0.4, 'USD', 1, 'B', NULL, NULL, 0.4, 1)`);
  const opt = await CC.optiuni(5.25);
  const s = (id) => opt.stoc.find((x) => x.cheie === "s" + id);
  egal("din stoc: placa BC (pe placă, cu format) și cartonul E (pe m²); nu cel pe kg, nici cel fără format", [Boolean(s(BC)), Boolean(s(E)), Boolean(s(KG)), Boolean(s(FARA))], [true, true, false, false]);
  egal("din liste: cele în lei și în euro; nu cel în USD", opt.liste.filter((x) => String(x.c.furnizor).startsWith("TCC")).map((x) => x.c.moneda).sort(), ["EUR", "RON"]);
  const lot = 1500, arie = (2007 * 996) / 1e6;
  const pa = CC.pretAles(opt, "s" + BC, { curs: 5.25, m2Lot: arie * lot });
  egal("placa BC din stoc, FIFO pe 1.500 de plăci → €/1000 m²", pa.pret_carton, Math.round(((1000 * 5 + 500 * 6) / 1500 / arie / 5.25) * 1000 * 100) / 100);
  bine("…cu formatul plăcii din denumire și explicația FIFO", pa.lungime_mm === 2007 && pa.latime_mm === 996 && /FIFO pe .* m² \(2 paleți, de la cel mai vechi\)/.test(pa.detalii), pa.detalii);
  const lr = opt.liste.find((x) => x.c.moneda === "RON" && String(x.c.furnizor).startsWith("TCC"));
  egal("din listă, în lei: 2,625 lei/m² la 5,25 → 500 €/1000 m²", CC.pretAles(opt, lr.cheie, { curs: 5.25, m2Lot: 1 }).pret_carton, 500);

  let pg = await cer("/calculator/cutii", ADMIN, {});
  bine("pagina are lista „Carton”, cu stocul și listele", pg.corp.includes('name="q_carton" data-carton-cutii') && pg.corp.includes('<optgroup label="Din stoc (FIFO)">') && pg.corp.includes('<optgroup label="Din listele de prețuri ale furnizorilor">') && pg.corp.includes(`value="s${BC}"`) && pg.corp.includes('data-lung="2007" data-lat="996"') && pg.corp.includes("TCC Furnizor Carton SRL"));
  bine("…fără carton ales, calculul rămâne pe prețul din asumpții", !pg.corp.includes("data-carton-ales"));
  const costCutie = (h) => Number(((h.match(/Cost \/ cutie[^<]*<\/span>\s*<strong>([\d.,]+) lei/) || [])[1] || "0").replace(/\./g, "").replace(",", "."));
  const curs = Number(unul("SELECT valoare FROM setari_app WHERE cheie = 'cutii_asumptii'") ? JSON.parse(unul("SELECT valoare FROM setari_app WHERE cheie = 'cutii_asumptii'")).curs || 5.25 : 5.25);
  const ieftin = await cer("/calculator/cutii", ADMIN, { q_carton: lr.cheie, q_lot: "1500" });
  const scump = await cer("/calculator/cutii", ADMIN, { q_carton: "s" + BC, q_lot: "1500" });
  bine("cu cartonul din listă: caseta spune ce carton și ce preț", ieftin.corp.includes("data-carton-ales") && ieftin.corp.includes("TCC Furnizor Carton SRL — Carton BC 2000x1000") && /din lista „Lista dec”/.test(ieftin.corp));
  bine("…iar formatul plăcii vine din listă (2000 × 1000)", ieftin.corp.includes('name="q_lung" value="2000"') && ieftin.corp.includes('name="q_lat" value="1000"'));
  bine("cu placa din stoc: FIFO, cu formatul ei", scump.corp.includes("din stoc — TCC Placa carton BC 2007x996") && scump.corp.includes('name="q_lung" value="2007"') && /FIFO pe/.test(scump.corp));
  bine("costul cutiei se schimbă după carton", costCutie(ieftin.corp) > 0 && costCutie(scump.corp) > 0 && costCutie(ieftin.corp) !== costCutie(scump.corp), [costCutie(ieftin.corp), costCutie(scump.corp), curs].join(" / "));
  const tot = await cer("/calculator/cutii", ADMIN, { q_carton: "s" + BC, q_lot: "5000" });
  bine("lot mai mare decât stocul: se spune că stocul nu ajunge", /stocul nu ajunge pentru lot/.test(tot.corp));
  const dimProprii = await cer("/calculator/cutii", ADMIN, { q_carton: "s" + BC, q_lung: "1500", q_lat: "800" });
  bine("dimensiunile scrise de om rămân ale lui", dimProprii.corp.includes('name="q_lung" value="1500"'));

  // Vali, 18.12.2026: „pe lângă cartonul selectat, să poți băga și un preț al plăcii manual".
  const placaCutie = (h) => Number(((h.match(/Placă \(carton\)<\/span>[\s\S]{0,120}?(\d[\d.]*,\d+|\d+)/) || [])[1] || "0").replace(/\./g, "").replace(",", "."));
  bine("pagina are câmpul „Preț placă, scris de mână”, cu moneda", pg.corp.includes('name="q_pret_placa" data-pret-placa') && pg.corp.includes('name="q_pret_moneda"') && !pg.corp.includes("data-pret-placa-manual"));
  const mEur = await cer("/calculator/cutii", ADMIN, { q_lung: "2000", q_lat: "1000", q_placi: "1", q_pret_placa: "1,2" });
  bine("1,2 €/placă pe o placă de 2 m²: caseta spune 600 €/1000 m²", mEur.corp.includes("data-pret-placa-manual") && /preț scris de mână[\s\S]{0,200}1,2 € \/ placă[\s\S]{0,80}600 €\/1000 m²/.test(mEur.corp), (mEur.corp.match(/data-pret-placa-manual[\s\S]{0,400}/) || [""])[0].replace(/\s+/g, " ").slice(0, 300));
  egal("…și cartonul din costul cutiei e exact prețul scris: 1,2 €/cutie", placaCutie(mEur.corp), 1.2);
  bine("…câmpul rămâne completat, ca linkul să țină calculul", /name="q_pret_placa"[^>]*value="1,2"/.test(mEur.corp));
  const mDoua = await cer("/calculator/cutii", ADMIN, { q_lung: "2000", q_lat: "1000", q_placi: "2", q_pret_placa: "1.2" });
  egal("două plăci pe cutie: 2,4 €/cutie", placaCutie(mDoua.corp), 2.4);
  const mLei = await cer("/calculator/cutii", ADMIN, { q_lung: "2000", q_lat: "1000", q_placi: "1", q_pret_placa: String(curs * 2).replace(".", ","), q_pret_moneda: "RON" });
  bine("în lei: se împarte la curs (2 € pe placă → 1.000 €/1000 m²)", mLei.corp.includes("lei / placă") && /÷ curs/.test(mLei.corp) && Math.abs(placaCutie(mLei.corp) - 2) < 0.0002, placaCutie(mLei.corp));
  const mPeste = await cer("/calculator/cutii", ADMIN, { q_carton: "s" + BC, q_lot: "1500", q_pret_placa: "0,5" });
  bine("cu un carton ales și preț de mână: câștigă prețul de mână, cartonul dă doar formatul", mPeste.corp.includes("data-pret-placa-manual") && !mPeste.corp.includes("data-carton-ales") && /dă doar formatul plăcii/.test(mPeste.corp) && mPeste.corp.includes('name="q_lung" value="2007"') && Math.abs(placaCutie(mPeste.corp) - 0.5) < 0.0002, placaCutie(mPeste.corp));
  bine("…iar costul cutiei diferă de cel cu prețul din stoc", costCutie(mPeste.corp) > 0 && costCutie(mPeste.corp) !== costCutie(scump.corp), [costCutie(mPeste.corp), costCutie(scump.corp)].join(" / "));
  const mZero = await cer("/calculator/cutii", ADMIN, { q_carton: "s" + BC, q_lot: "1500", q_pret_placa: "0" });
  bine("0 sau gol: rămâne prețul cartonului ales", !mZero.corp.includes("data-pret-placa-manual") && mZero.corp.includes("data-carton-ales") && costCutie(mZero.corp) === costCutie(scump.corp));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri` : "\nToate verificările trec.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
