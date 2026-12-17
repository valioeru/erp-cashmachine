"use strict";
// Paleții de lemn la facturare: îi recuperăm, îi facturăm (și de care) sau fără.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 17.12.2026:
//   „La facturare să întrebe dacă facturează palet și de care sau dacă recuperăm
//    paleții; în cazul în care se facturează, se scad din stoc paleții."
//   „Și se adaugă linie separată pe factură, iar paleții îi luăm din stoc cu
//    marjă peste de 20%."
//
// CE APĂRĂ:
//   • pagina de facturare întreabă de paleți; fără răspuns nu iese factura;
//   • „facturăm" cere tipul și bucățile; prețul = prețul FIFO din CT-Park + 20%;
//     tipul fără preț de intrare cere prețul scris de om;
//   • pe ciornă intră un rând separat; stocul NU se mișcă până la validare;
//   • la validare paleții ies FIFO din CT-Park, fără aviz, și nu se numără ca
//     marfă ieșită pe comandă; dacă lipsesc, ies câți sunt și validarea o spune;
//   • „recuperăm" și „fără" nu pun nimic pe factură, dar rămân scrise pe ea;
//   • ciorna refăcută își uită paleții.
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
for (const m of ["comenzi", "facturi", "warehouse"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const PF = require(path.join(RAD, "lib", "paleti-factura.js"));
const FIN = { id: 99311, nume: "Pftest Financiar", rol: "financiar" };
const AGENT = { id: 99312, nume: "Pftest Agent", rol: "vanzari" };
const P = 99321, MARFA = 99341, LEMN = 99342, LEMN2 = 99343;
const K1 = 99331, K2 = 99332, K3 = 99333;
const TOATE = [K1, K2, K3].join(",");
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 99311 AND 99319`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${MARFA}, ${LEMN}, ${LEMN2})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_comenzi WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM facturi_paleti WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`UPDATE comenzi SET factura_id = NULL WHERE id IN (${TOATE})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id IN (${TOATE}))`);
  q(`DELETE FROM avize WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE comanda_id IN (${TOATE}))`);
  q(`DELETE FROM ct_iesiri WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM ct_palet_linii WHERE produs_id IN (${MARFA}, ${LEMN}, ${LEMN2})`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'PFT-PAL-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'PFT-PAL-%'`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi WHERE id IN (${TOATE})`);
  q(`DELETE FROM produse WHERE id IN (${MARFA}, ${LEMN}, ${LEMN2})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 99311 AND 99319`);
}
const linieK = (k) => q(`SELECT id FROM comenzi_linii WHERE comanda_id = ${k} AND produs_id = ${MARFA}`)[0];
const facturiP = () => q(`SELECT f.id, f.status, f.comanda_id, f.paleti_mod FROM facturi f WHERE f.partener_id = ${P} AND f.activ = 1 ORDER BY f.id`);
const liniiF = (id) => q(`SELECT produs_id, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ${id} ORDER BY id`).map((l) => [Number(l.produs_id), Number(l.cantitate), Number(l.pret_unitar)]);
const stocLemn = () => Number(unul(`SELECT COALESCE(SUM(pl.cantitate), 0) FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id WHERE p.data_iesire IS NULL AND pl.produs_id = ${LEMN}`));
let PALET = 0;
function iese(k, cantitate) {
  const id = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, partiala) VALUES (${PALET}, 'comanda', ${k}, '2026-12-16', 1) RETURNING id`));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um) VALUES (${id}, ${MARFA}, ${cantitate}, 'buc')`);
}

(async () => {
  console.log("── Socoteala ────────────────────────────────────────────────");
  egal("prețul din stoc + 20%", [PF.cuMarja(15), PF.cuMarja(18.49), PF.MARJA], [18, 22.19, 20]);
  egal("fără răspuns: se cere", Boolean(PF.eroare(PF.citeste({}), [])), true);
  egal("„recuperăm” și „fără”: în regulă, fără rânduri", [PF.eroare(PF.citeste({ paleti_mod: "recuperam", paleti_tip_1: "5", paleti_buc_1: "3" }), []), PF.citeste({ paleti_mod: "recuperam", paleti_tip_1: "5", paleti_buc_1: "3" }).randuri.length, PF.eroare(PF.citeste({ paleti_mod: "fara" }), [])], ["", 0, ""]);
  const T = [{ id: 5, denumire: "Euro", cost: 15, pret: 18, cota_tva: 21 }, { id: 6, denumire: "Atipic", cost: 0, pret: 0, cota_tva: 21 }];
  bine("„facturăm” fără tip: se cere tipul", /alege tipul/.test(PF.eroare(PF.citeste({ paleti_mod: "facturam" }), T)));
  bine("tip fără bucăți: se cer bucățile", /câte bucăți/.test(PF.eroare(PF.citeste({ paleti_mod: "facturam", paleti_tip_1: "5" }), T)));
  bine("tip fără preț de intrare: se cere prețul", /Scrie prețul/.test(PF.eroare(PF.citeste({ paleti_mod: "facturam", paleti_tip_1: "6", paleti_buc_1: "2" }), T)));
  let c = PF.citeste({ paleti_mod: "facturam", paleti_tip_1: "5", paleti_buc_1: "4", paleti_pret_1: "1", paleti_tip_2: "6", paleti_buc_2: "2", paleti_pret_2: "12,5" });
  egal("prețul socotit de ERP nu se poate scrie de mână; cel lipsă îl scrie omul", [PF.eroare(c, T), c.randuri.map((r) => [r.produs_id, r.cantitate, r.pret, r.cost])], ["", [[5, 4, 18, 15], [6, 2, 12.5, 0]]]);
  bine("același tip de două ori: se refuză", /de două ori/.test(PF.eroare(PF.citeste({ paleti_mod: "facturam", paleti_tip_1: "5", paleti_buc_1: "1", paleti_tip_2: "5", paleti_buc_2: "1" }), T)));

  console.log("\n── Pagina de facturare ──────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99311,'Pftest Financiar','f.pf@test.ro','x','y','financiar'), (99312,'Pftest Agent','a.pf@test.ro','x','y','vanzari')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Pftest Client SRL', 'RO993211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura, cota_tva) VALUES (${MARFA}, 'Pftest Folie', 'buc', 21)`);
  q(`INSERT INTO produse (id, denumire, unitate_masura, cota_tva, categorie, pret_intrare) VALUES (${LEMN}, 'Pftest Palet Euro', 'buc', 21, 'Paleti lemn', 30), (${LEMN2}, 'Pftest Palet atipic', 'buc', 21, 'Paleti lemn', NULL)`);
  PALET = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('PFT-PAL-1', ${MARFA}, 900, 'buc', 'marfa', '2026-11-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${PALET}, ${MARFA}, 900, 'buc')`);
  const PA = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('PFT-PAL-A', ${LEMN}, 3, 'buc', 'marfa', '2026-11-05') RETURNING id`));
  const PB = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('PFT-PAL-B', ${LEMN}, 10, 'buc', 'marfa', '2026-12-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, pret_unitar) VALUES (${PA}, ${LEMN}, 'Pftest Palet Euro', 3, 'buc', 15), (${PB}, ${LEMN}, 'Pftest Palet Euro', 10, 'buc', 18)`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data, livrare_partiala) VALUES
     (${K1}, 'PFT-1', ${P}, 99312, 99312, 'in_stoc_depozit', '2026-12-16', 'nu'), (${K2}, 'PFT-2', ${P}, 99312, 99312, 'in_stoc_depozit', '2026-12-16', 'nu'), (${K3}, 'PFT-3', ${P}, 99312, 99312, 'in_stoc_depozit', '2026-12-16', 'nu')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${MARFA}, 100, 2), (${K2}, ${MARFA}, 50, 2), (${K3}, ${MARFA}, 20, 2)`);
  iese(K1, 100); iese(K2, 50); iese(K3, 20);

  const tip = await PF.tipuri();
  const tE = tip.find((t) => t.id === LEMN), tA = tip.find((t) => t.id === LEMN2);
  egal("tipul cu stoc: 13 în CT-Park, costul celui mai vechi palet (15, nu ultimul preț de intrare 30), vânzare 18", [tE.stoc, tE.cost, tE.pret, tE.dinStoc], [13, 15, 18, true]);
  egal("tipul fără stoc și fără preț: 0, fără preț", [tA.stoc, tA.pret], [0, 0]);
  let r = await cer("get", `/comenzi/${K1}/facturare`, AGENT);
  bine("pagina de facturare întreabă de paleți, cu cele trei răspunsuri și tipurile", r.cod === 200 && r.corp.includes("data-paleti-facturare") && r.corp.includes('value="recuperam"') && r.corp.includes('value="facturam"') && r.corp.includes('value="fara"') && r.corp.includes("Pftest Palet Euro") && r.corp.includes("18,00 lei/buc"), r.cod);
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: {} });
  bine("fără răspuns la paleți: nicio factură, cu mesaj", /\/facturare\?eroare=/.test(unde(r)) && /pale/.test(decodeURIComponent(unde(r))) && facturiP().length === 0, unde(r));
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: { paleti_mod: "facturam", paleti_tip_1: String(LEMN2), paleti_buc_1: "2" } });
  bine("tip fără preț și fără preț scris: nicio factură; ce s-a ales rămâne în formular", /eroare=/.test(unde(r)) && unde(r).includes("paleti_tip_1=" + LEMN2) && facturiP().length === 0, unde(r));

  console.log("\n── Paleți facturați ─────────────────────────────────────────");
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: { paleti_mod: "facturam", paleti_tip_1: String(LEMN), paleti_buc_1: "5" } });
  let f = facturiP();
  egal("factura ciornă are marfa și, pe rând separat, 5 paleți la 18 lei", [f.length, f[0] && f[0].paleti_mod, f[0] && liniiF(f[0].id)], [1, "facturam", [[MARFA, 100, 2], [LEMN, 5, 18]]]);
  bine("…și mesajul o spune", /pale%C8%9Bi%20factura%C8%9Bi/.test(unde(r)), unde(r).slice(0, 300));
  egal("stocul din CT-Park nu se mișcă la ciornă", stocLemn(), 13);
  r = await cer("get", `/facturi/${f[0].id}`, FIN);
  bine("pagina facturii arată paleții", r.cod === 200 && r.corp.includes("data-paleti-factura") && r.corp.includes("5 × Pftest Palet Euro"), r.cod);
  r = await cer("post", `/facturi/${f[0].id}/valideaza`, FIN);
  egal("la validare ies FIFO: paletul vechi (3) pleacă tot, din cel nou 2; rămân 8", [facturiP()[0].status, stocLemn(), Boolean(unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${PA}`)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE palet_id = ${PB}`))], ["emisa", 8, true, 8]);
  egal("…ieșirile poartă factura, sunt pe comandă și n-au aviz", q(`SELECT COUNT(*) AS n, COUNT(aviz_id) AS a, MIN(comanda_id) AS c FROM ct_iesiri WHERE paleti_factura_id = ${f[0].id}`).map((x) => [Number(x.n), Number(x.a), Number(x.c)])[0], [2, 0, K1]);
  egal("…niciun aviz nou pe comandă", Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K1}`)), 0);
  const s1 = await IC.stare(K1);
  egal("paleții nu se numără ca marfă ieșită pe comandă", [s1.linii.length, s1.linii[0].iesit], [1, 100]);
  egal("…și „Stocuri inventar” a scăzut cu 5", Number(unul(`SELECT COALESCE(SUM(cantitate), 0) FROM miscari_stoc WHERE produs_id = ${LEMN} AND tip = 'iesire'`)), 5);
  egal("pe factură rămâne scris cât s-a scos", q(`SELECT cantitate, scazut, cost_unitar FROM facturi_paleti WHERE factura_id = ${f[0].id}`).map((x) => [Number(x.cantitate), Number(x.scazut), Number(x.cost_unitar)]), [[5, 5, 15]]);
  bine("mesajul validării spune că au ieșit din CT-Park", /au%20ie%C8%99it%20din%20CT-Park/.test(unde(r)), unde(r).slice(0, 300));

  console.log("\n── Recuperăm ────────────────────────────────────────────────");
  r = await cer("post", `/comenzi/${K2}/facturare`, AGENT, { body: { paleti_mod: "recuperam", paleti_tip_1: String(LEMN), paleti_buc_1: "4" } });
  f = facturiP();
  egal("„recuperăm”: doar marfa pe factură, răspunsul scris pe ea", [f.length, f[1].paleti_mod, liniiF(f[1].id)], [2, "recuperam", [[MARFA, 50, 2]]]);
  r = await cer("get", `/facturi/${f[1].id}`, FIN);
  bine("pagina facturii: „Paleții se recuperează”", r.corp.includes("Paleții se recuperează"), r.cod);
  await cer("post", `/facturi/${f[1].id}/valideaza`, FIN);
  egal("la validare stocul de paleți rămâne neatins", stocLemn(), 8);

  console.log("\n── Mai mulți paleți decât în CT-Park; ciorna refăcută ───────");
  r = await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "facturam", paleti_tip_1: String(LEMN), paleti_buc_1: "20", paleti_tip_2: String(LEMN2), paleti_buc_2: "1", paleti_pret_2: "12,5" } });
  f = facturiP();
  egal("20 de paleți la 21,60 (cel mai vechi rămas e la 18) și unul atipic la prețul scris", liniiF(f[2].id), [[MARFA, 20, 2], [LEMN, 20, 21.6], [LEMN2, 1, 12.5]]);
  r = await cer("post", `/facturi/${f[2].id}/reface`, AGENT);
  egal("„Refă ciorna”: paleții ciornei se uită", [facturiP().length, Number(unul(`SELECT COUNT(*) FROM facturi_paleti WHERE comanda_id = ${K3}`)), stocLemn()], [2, 0, 8]);
  r = await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "facturam", paleti_tip_1: String(LEMN), paleti_buc_1: "20" } });
  f = facturiP();
  r = await cer("post", `/facturi/${f[2].id}/valideaza`, FIN);
  egal("validarea nu se oprește: ies cei 8 care sunt, iar 12 lipsă sunt spuși", [facturiP()[2].status, stocLemn(), /12%20%C3%97%20Pftest%20Palet%20Euro/.test(unde(r))], ["emisa", 0, true]);
  egal("…pe factură: 20 facturați, 8 scoși", q(`SELECT cantitate, scazut FROM facturi_paleti WHERE factura_id = ${f[2].id}`).map((x) => [Number(x.cantitate), Number(x.scazut)]), [[20, 8]]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
