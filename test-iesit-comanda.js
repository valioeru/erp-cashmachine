"use strict";
// Factura se face doar pentru marfa ieșită din depozit pe comandă.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026:
//   „Orice factură scade stocul din ERP pe produsul respectiv."
//   „Nu se poate factura nimic până nu iese marfa din depozit."
//   „Când marfa e scoasă din depozit pentru o comandă, cantitățile respective
//    sunt facturabile și apar ca gata de livrare."
//   „Când aleg să iasă pe comandă, să apară în listă doar comenzi noi sau doar
//    cele livrate parțial, practic ce nu e închis complet."
//
// CE APĂRĂ:
//   • fără ieșire din CT-Park pe comandă nu se face factură — nici întreagă,
//     nici parțială — și nu se validează una făcută înainte;
//   • ce a ieșit e facturabil: tot, dacă a ieșit tot; altfel doar cât a ieșit
//     și nu e încă facturat (o singură dată, nu de două ori);
//   • după ieșire, comanda apare „gata de livrare" (toată, sau doar produsele
//     ieșite) și agentul e anunțat;
//   • produsul care n-a stat niciodată în CT-Park (transport) nu cere ieșire;
//   • fără scutiri (Vali, 04.12.2026): comanda veche, deja livrată, cere și ea
//     ieșirea, iar factura fără comandă nu trece cu marfă de depozit pe ea;
//   • la ieșire se pot alege comenzile care nu sunt închise și cea livrată
//     care încă nu e facturată.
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
const CT = require(path.join(RAD, "modules", "ct-park.js"));
const FIN = { id: 99111, nume: "Ictest Financiar", rol: "financiar" };
const AGENT = { id: 99112, nume: "Ictest Agent", rol: "vanzari" };
const DEP = { id: 99113, nume: "Ictest Depozit", rol: "depozit" };
const P = 99121, FOLIE = 99141, BANDA = 99142, TRANSPORT = 99143;
const K1 = 99131, K2 = 99132, K3 = 99133, K4 = 99134;
const TOATE = [K1, K2, K3, K4].join(",");
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 99111 AND 99119`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${FOLIE}, ${BANDA}, ${TRANSPORT})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`UPDATE comenzi SET factura_id = NULL WHERE id IN (${TOATE})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE comanda_id IN (${TOATE}))`);
  q(`DELETE FROM ct_iesiri WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM ct_palet_linii WHERE produs_id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'ICT-PAL-%'`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi WHERE id IN (${TOATE})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA}, ${TRANSPORT})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 99111 AND 99119`);
}
const comanda = (k) => q(`SELECT status, factura_id FROM comenzi WHERE id = ${k}`)[0];
const facturi = (k) => q(`SELECT f.id, f.status, (SELECT COALESCE(SUM(cantitate), 0) FROM facturi_linii WHERE factura_id = f.id) AS cant, (SELECT COUNT(*) FROM facturi_linii WHERE factura_id = f.id) AS linii FROM facturi f WHERE f.comanda_id = ${k} AND f.activ = 1 ORDER BY f.id`);
let PALET = 0;
// O ieșire parțială de pe palet, scrisă cum o scrie CT-Park, pe comandă.
function iese(k, produs, cantitate, umI) {
  const id = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, partiala) VALUES (${PALET}, 'comanda', ${k}, '2026-12-03', 1) RETURNING id`));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um) VALUES (${id}, ${produs}, ${cantitate}, '${umI || "buc"}')`);
}

(async () => {
  console.log("── Socoteala ────────────────────────────────────────────────");
  const inStoc = new Set([1, 2]);
  const L = [{ id: 11, produs_id: 1, denumire: "Folie", cantitate: 100, um: "buc", cantitate_livrata: 0 }, { id: 12, produs_id: 2, denumire: "Bandă", cantitate: 12, um: "role", cantitate_livrata: 0 }, { id: 13, produs_id: 3, denumire: "Transport", cantitate: 1, um: "buc", cantitate_livrata: 0 }];
  const C = { status: "in_stoc_depozit", data: "2026-12-03" };
  let s = IC.socoteste({ comanda: C, linii: L, iesiri: [], inStoc });
  egal("nimic ieșit: nimic facturabil din produsele de stoc; transportul (niciodată în CT-Park) nu cere ieșire", [s.totScos, s.totFacturabil, s.cevaFacturabil, s.linii.map((l) => [l.cere, l.facturabil, l.deScos])], [false, false, false, [[true, 0, 100], [true, 0, 12], [false, 0, 0]]]);
  egal("…dar o comandă doar cu transport (nimic de scos din depozit) se poate factura", IC.socoteste({ comanda: C, linii: [L[2]], iesiri: [], inStoc }).totFacturabil, true);
  egal("…și mesajul spune ce e de scos", IC.ceLipseste(s), "Folie: nimic scos din 100 buc; Bandă: nimic scos din 12 role");
  s = IC.socoteste({ comanda: C, linii: L, iesiri: [{ produs_id: 1, cantitate: 60, um: "buc" }], inStoc });
  egal("60 din 100 ieșite: facturabil 60, de scos 40; comanda nu e încă facturabilă toată", [s.linii[0].facturabil, s.linii[0].deScos, s.totFacturabil, s.cevaFacturabil, s.cevaScos, IC.ceLipseste(s)], [60, 40, false, true, true, "Folie: mai sunt de scos 40 din 100 buc; Bandă: nimic scos din 12 role"]);
  s = IC.socoteste({ comanda: C, linii: L.map((l) => (l.id === 11 ? Object.assign({}, l, { cantitate_livrata: 60 }) : l)), iesiri: [{ produs_id: 1, cantitate: 60, um: "buc" }], inStoc });
  egal("ce a ieșit și e deja facturat nu se mai poate factura o dată", s.linii[0].facturabil, 0);
  s = IC.socoteste({ comanda: C, linii: L, iesiri: [{ produs_id: 1, cantitate: 130, um: "bucati" }, { produs_id: 2, cantitate: 55, um: "kg" }], inStoc });
  egal("a ieșit mai mult decât s-a comandat: facturabil rămâne cât e comanda; ieșirea în altă unitate (kg față de role) socotește produsul ieșit întreg", [s.linii[0].facturabil, s.linii[1].facturabil, s.linii[1].altaUnitate, s.totScos, s.totFacturabil], [100, 12, true, true, true]);
  s = IC.socoteste({ comanda: C, linii: [L[0], Object.assign({}, L[0], { id: 14, cantitate: 50 })], iesiri: [{ produs_id: 1, cantitate: 120, um: "buc" }], inStoc });
  egal("două rânduri cu același produs își împart ieșirea, în ordine", s.linii.map((l) => [l.iesit, l.deScos]), [[100, 0], [20, 30]]);
  // 04.12.2026 — fără scutiri: comanda veche, deja livrată, cere și ea ieșirea.
  s = IC.socoteste({ comanda: { status: "livrata", data: "2026-11-20" }, linii: L, iesiri: [], inStoc });
  egal("comanda de dinainte de regulă, deja livrată, NU mai e scutită: fără ieșire nu se facturează nimic din ea", [s.scutita, s.totFacturabil, s.cevaFacturabil, s.deScos.length], [false, false, false, 2]);
  egal("…ca și una veche care încă n-a plecat, sau una livrată scrisă după regulă", [IC.socoteste({ comanda: { status: "in_stoc_depozit", data: "2026-11-20" }, linii: L, iesiri: [], inStoc }).scutita, IC.socoteste({ comanda: { status: "livrata", data: "2026-12-03" }, linii: L, iesiri: [], inStoc }).scutita], [false, false]);

  console.log("\n── Fără ieșire nu se facturează ─────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99111,'Ictest Financiar','f.ic@test.ro','x','y','financiar'), (99112,'Ictest Agent','a.ic@test.ro','x','y','vanzari'), (99113,'Ictest Depozit','d.ic@test.ro','x','y','depozit')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Ictest Client SRL', 'RO991211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura, cota_tva) VALUES (${FOLIE}, 'Ictest Folie', 'buc', 21), (${BANDA}, 'Ictest Banda', 'buc', 21), (${TRANSPORT}, 'Ictest Transport', 'buc', 21)`);
  PALET = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('ICT-PAL-1', ${FOLIE}, 500, 'buc', 'marfa', '2026-11-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${PALET}, ${FOLIE}, 500, 'buc'), (${PALET}, ${BANDA}, 200, 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data, livrare_partiala) VALUES (${K1}, 'ICT-1', ${P}, ${AGENT.id}, ${AGENT.id}, 'in_stoc_depozit', '2026-12-03', 'nu'), (${K2}, 'ICT-2', ${P}, ${AGENT.id}, ${AGENT.id}, 'in_stoc_depozit', '2026-12-03', 'nu'), (${K3}, 'ICT-3', ${P}, ${AGENT.id}, ${AGENT.id}, 'livrata', '2026-11-20', 'nu'), (${K4}, 'ICT-4', ${P}, ${AGENT.id}, ${AGENT.id}, 'anulata', '2026-12-03', 'nu')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 100, 2), (${K1}, ${TRANSPORT}, 1, 50), (${K2}, ${FOLIE}, 100, 2), (${K2}, ${BANDA}, 10, 5), (${K3}, ${FOLIE}, 30, 2)`);

  let r = await cer("post", `/comenzi/${K1}/factureaza`, AGENT);
  bine("„Fă factura” pe o comandă a cărei marfă n-a ieșit: refuzată, cu ce e de scos și unde", r.cod === 200 && r.corp.includes("data-refuz-iesire") && r.corp.includes("Nu se poate factura până nu iese marfa din depozit. Ictest Folie: nimic scos din 100 buc.") && r.corp.includes(`/stocuri/ct-park/iesire?comanda_id=${K1}`) && !r.corp.includes("factureaza-partial"), r.corp.match(/data-refuz-iesire>[\s\S]{0,300}/));
  egal("…și nu s-a făcut nicio factură", [facturi(K1).length, comanda(K1).factura_id], [0, null]);
  r = await cer("post", `/comenzi/${K1}/factureaza-partial`, AGENT);
  bine("nici parțial: nimic ieșit, nimic de facturat — transportul nu pleacă singur pe factură înaintea mărfii", r.cod === 200 && r.corp.includes("data-refuz-iesire") && facturi(K1).length === 0, r.cod);

  console.log("\n── Marfa iese: gata de livrare și facturabilă ───────────────");
  iese(K1, FOLIE, 100);
  let d = await IC.dupaIesire(K1, DEP);
  egal("toată marfa comenzii a ieșit: comanda trece pe „gata de livrare”", [d.schimbat, d.tot, comanda(K1).status], [true, true, "gata_livrare"]);
  const an = q(`SELECT titlu, mesaj FROM anunturi_utilizator WHERE utilizator_id = ${AGENT.id} ORDER BY id`);
  egal("…iar agentul ei e anunțat că se poate factura", an.map((x) => [x.titlu, /se poate factura/.test(x.mesaj)]), [["Comanda ICT-1: gata de livrare", true]]);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("pagina comenzii arată ce a ieșit și ce e facturabil", r.cod === 200 && r.corp.includes("data-iesit-comanda") && r.corp.includes("Toată marfa a ieșit din depozit pe comanda asta."), r.cod);
  r = await cer("post", `/comenzi/${K1}/factureaza`, AGENT);
  let f = facturi(K1);
  egal("acum factura se face: ciornă, cu folia și transportul", [f.length, f[0] && f[0].status, f[0] && Number(f[0].linii), f[0] && Number(f[0].cant), unde(r) === `/facturi/${f[0] && f[0].id}`], [1, "ciorna", 2, 101, true]);
  r = await cer("post", `/facturi/${f[0].id}/valideaza`, FIN);
  egal("…și se validează", [facturi(K1)[0].status, comanda(K1).status], ["emisa", "facturata"]);

  iese(K2, FOLIE, 60);
  d = await IC.dupaIesire(K2, DEP);
  egal("a ieșit doar o parte din a doua comandă: comanda rămâne unde e, niciun produs nu e încă ieșit întreg", [d.tot, comanda(K2).status, q(`SELECT id, status_linie FROM comenzi_linii WHERE comanda_id = ${K2} ORDER BY id`).map((x) => x.status_linie)], [false, "in_stoc_depozit", [null, null]]);
  r = await cer("post", `/comenzi/${K2}/factureaza`, AGENT);
  bine("factura întreagă e refuzată, dar se oferă „Facturează ce a ieșit până acum”", r.corp.includes("mai sunt de scos 40 din 100 buc") && r.corp.includes("Ictest Banda: nimic scos din 10 buc") && r.corp.includes(`/comenzi/${K2}/factureaza-partial`) && facturi(K2).length === 0);
  r = await cer("post", `/comenzi/${K2}/factureaza-partial`, AGENT);
  f = facturi(K2);
  egal("facturarea a ce a ieșit: 60 de bucăți de folie, atât (deși clientul n-a acceptat livrare parțială — marfa a plecat deja)", [f.length, Number(f[0].cant), Number(f[0].linii), Number(unul(`SELECT cantitate_livrata FROM comenzi_linii WHERE comanda_id = ${K2} AND produs_id = ${FOLIE}`))], [1, 60, 1, 60]);
  r = await cer("post", `/comenzi/${K2}/factureaza-partial`, AGENT);
  bine("a doua oară nu mai e nimic de facturat: ce a ieșit e deja facturat", facturi(K2).length === 1 && r.corp.includes("data-refuz-iesire"));
  iese(K2, FOLIE, 40);
  d = await IC.dupaIesire(K2, DEP);
  egal("restul foliei iese: folia apare „gata de livrare” pe produs; comanda încă așteaptă banda", [comanda(K2).status, q(`SELECT id, status_linie FROM comenzi_linii WHERE comanda_id = ${K2} ORDER BY id`).map((x) => x.status_linie)], ["in_stoc_depozit", ["gata_livrare", null]]);
  iese(K2, BANDA, 10);
  d = await IC.dupaIesire(K2, DEP);
  egal("iese și banda: toată comanda e „gata de livrare”, iar produsele merg din nou cu ea", [comanda(K2).status, q(`SELECT id, status_linie FROM comenzi_linii WHERE comanda_id = ${K2} ORDER BY id`).map((x) => x.status_linie)], ["gata_livrare", [null, null]]);
  r = await cer("post", `/comenzi/${K2}/factureaza-partial`, AGENT);
  f = facturi(K2);
  egal("…și restul se facturează: 40 de folie + 10 de bandă, nimic de două ori", [f.length, Number(f[1].cant), Number(f[1].linii)], [2, 50, 2]);

  // Marfa recepționată, încă nepusă pe raft, e tot marfă de depozit (22.12.2026).
  {
    const PX = Number(q("INSERT INTO produse (denumire, cod, unitate_masura, pret_vanzare) VALUES ('ICT Recepționat nepus', 'ICT-REC-NEPUS', 'rola', 5) RETURNING id")[0].id);
    egal("produsul care n-a fost niciodată în depozit nu cere ieșire", (await IC.produseDinStoc([PX])).has(PX), false);
    const RX = Number(q("INSERT INTO receptii (numar, sursa, stare) VALUES ('ICT-REC-X', 'furnizor', 'finalizata') RETURNING id")[0].id);
    q(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, stare) VALUES (${RX}, ${PX}, 60, 60, 'rola', 'primita')`);
    egal("…dar recepționat și încă nepus pe raft, cere: nu se mai facturează fără ieșire", (await IC.produseDinStoc([PX])).has(PX), true);
    q(`DELETE FROM receptii WHERE id = ${RX}`);
    q(`DELETE FROM produse WHERE id = ${PX}`);
  }

  console.log("\n── Validarea ────────────────────────────────────────────────");
  q(`UPDATE comenzi SET status = 'in_stoc_depozit' WHERE id = ${K4}`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K4}, ${FOLIE}, 20, 2)`);
  const fv = Number(unul(`INSERT INTO facturi (partener_id, comanda_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ) VALUES (${P}, ${K4}, 'vanzare', 'ICT', 'ciorna', '2026-12-03', ${AGENT.id}, ${AGENT.id}, 1) RETURNING id`));
  q(`UPDATE comenzi SET factura_id = ${fv} WHERE id = ${K4}`);
  r = await cer("post", `/facturi/${fv}/valideaza`, FIN);
  egal("o ciornă făcută înainte ca marfa să iasă nu se validează, cu același mesaj", [unul(`SELECT status FROM facturi WHERE id = ${fv}`), /N-am validat-o\. Nu se poate factura până nu iese marfa din depozit\. Ictest Folie: nimic scos din 20 buc/.test(decodeURIComponent(unde(r)))], ["ciorna", true]);
  iese(K4, FOLIE, 20);
  await cer("post", `/facturi/${fv}/valideaza`, FIN);
  egal("după ce marfa iese, se validează", unul(`SELECT status FROM facturi WHERE id = ${fv}`), "emisa");

  console.log("\n── Comanda veche și lista de la ieșire ──────────────────────");
  // 04.12.2026 (Vali: „nu mai lăsa să se factureze marfa nescoasă din depozit").
  r = await cer("post", `/comenzi/${K3}/factureaza`, AGENT);
  bine("comanda de dinainte de regulă, deja livrată, nu se mai facturează fără ieșire scrisă pe ea", facturi(K3).length === 0 && r.corp.includes("data-refuz-iesire") && r.corp.includes("Ictest Folie: nimic scos din 30 buc"), r.corp.slice(0, 300));
  q(`UPDATE comenzi SET status = 'anulata' WHERE id = ${K4}`);
  let lista = (await CT.comenziDeschise()).map((c) => Number(c.id)).filter((x) => [K1, K2, K3, K4].includes(x)).sort();
  egal("la ieșire se aleg comenzile neînchise și cea livrată dar încă nefacturată — nu cea anulată", lista, [K1, K2, K3]);
  iese(K3, FOLIE, 30);
  r = await cer("post", `/comenzi/${K3}/factureaza`, AGENT);
  egal("după ce i se scrie ieșirea, comanda veche se facturează", [facturi(K3).length, facturi(K3)[0] && Number(facturi(K3)[0].cant)], [1, 30]);
  await cer("post", `/facturi/${facturi(K3)[0].id}/valideaza`, FIN);
  lista = (await CT.comenziDeschise()).map((c) => Number(c.id)).filter((x) => [K1, K2, K3, K4].includes(x)).sort();
  egal("…iar odată facturată toată, comanda livrată iese din lista de la ieșire", [facturi(K3)[0].status, lista], ["emisa", [K1, K2]]);

  console.log("\n── Factura fără comandă ─────────────────────────────────────");
  const directe = () => q(`SELECT f.id, f.status FROM facturi f WHERE f.partener_id = ${P} AND f.comanda_id IS NULL ORDER BY f.id`);
  r = await cer("post", "/facturi", FIN, { body: { partener_id: String(P), "produs_id[]": [String(FOLIE), String(TRANSPORT)], "denumire[]": ["", "Transport"], "cantitate[]": ["5", "1"], "pret_unitar[]": ["2", "50"], "cota_tva[]": ["21", "21"] } });
  bine("„Factură nouă” cu marfă de depozit pe ea nu se emite: e trimisă la comandă, cu produsul pe nume", directe().length === 0 && /\/facturi\/nou\?eroare=/.test(unde(r)) && /Nu se poate factura până nu iese marfa din depozit\. Factura asta nu e făcută dintr-o comandă.*Ictest Folie \(5\)/.test(decodeURIComponent(unde(r))) && !/Transport \(/.test(decodeURIComponent(unde(r))), unde(r));
  r = await cer("post", "/facturi", FIN, { body: { partener_id: String(P), "produs_id[]": [String(TRANSPORT), ""], "denumire[]": ["Transport", "Manoperă"], "cantitate[]": ["1", "2"], "pret_unitar[]": ["50", "10"], "cota_tva[]": ["21", "21"] } });
  egal("fără marfă de depozit (transport, linie liberă) se emite ca până acum", directe().map((x) => x.status), ["emisa"]);
  const fd = Number(unul(`INSERT INTO facturi (partener_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ) VALUES (${P}, 'vanzare', 'ICT', 'ciorna', '2026-12-04', ${AGENT.id}, ${AGENT.id}, 1) RETURNING id`));
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${fd}, ${BANDA}, 'Ictest Banda', 3, 5, 21)`);
  r = await cer("post", `/facturi/${fd}/valideaza`, FIN);
  egal("o ciornă fără comandă, cu marfă de depozit, nu se validează", [unul(`SELECT status FROM facturi WHERE id = ${fd}`), /N-am validat-o\. Nu se poate factura până nu iese marfa din depozit\. Factura asta nu e făcută dintr-o comandă.*Ictest Banda \(3\)/.test(decodeURIComponent(unde(r)))], ["ciorna", true]);
  q(`UPDATE facturi_linii SET produs_id = ${TRANSPORT}, denumire = 'Transport' WHERE factura_id = ${fd}`);
  await cer("post", `/facturi/${fd}/valideaza`, FIN);
  egal("…dar una doar cu servicii se validează", unul(`SELECT status FROM facturi WHERE id = ${fd}`), "emisa");

  console.log("\n── Factura fără descărcare de stoc (discount și altele) ─────");
  const corp = (extra) => ({ body: Object.assign({ partener_id: String(P), "produs_id[]": [String(FOLIE)], "denumire[]": ["Discount Ictest Folie"], "cantitate[]": ["-1"], "pret_unitar[]": ["30"], "cota_tva[]": ["21"] }, extra) });
  const cate = directe().length;
  r = await cer("get", "/facturi/nou", FIN);
  bine("financiarul vede bifa „Factură fără descărcare de stoc”, cu fel și motiv", /data-fara-stoc/.test(r.corp) && r.corp.includes('name="fara_stoc_fel"') && r.corp.includes('name="fara_stoc_motiv"'));
  r = await cer("get", "/facturi/nou", AGENT);
  bine("agentul n-o vede", !/data-fara-stoc/.test(r.corp));
  r = await cer("post", "/facturi", AGENT, corp({ fara_stoc: "1", fara_stoc_fel: "discount", fara_stoc_motiv: "discount de volum" }));
  bine("…și nici n-o poate trimite de mână", directe().length === cate && /doar financiarul/.test(decodeURIComponent(unde(r))));
  r = await cer("post", "/facturi", FIN, corp({ fara_stoc: "1", fara_stoc_fel: "discount", fara_stoc_motiv: "" }));
  bine("fără motiv nu se emite", directe().length === cate && /Scrie pe scurt de ce/.test(decodeURIComponent(unde(r))));
  const miscariInainte = Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${FOLIE}`));
  r = await cer("post", "/facturi", FIN, corp({ fara_stoc: "1", fara_stoc_fel: "discount", fara_stoc_motiv: "discount 3% pentru volumul din noiembrie" }));
  const fdisc = q(`SELECT f.id, f.status, f.fara_stoc, f.fara_stoc_fel, f.fara_stoc_motiv, f.fara_stoc_de FROM facturi f WHERE f.partener_id = ${P} AND f.comanda_id IS NULL ORDER BY f.id DESC LIMIT 1`)[0];
  egal("cu bifă, fel și motiv: se emite chiar cu produs de depozit, cu ce s-a bifat scris pe ea", [directe().length, fdisc.status, Number(fdisc.fara_stoc), fdisc.fara_stoc_fel, fdisc.fara_stoc_motiv, fdisc.fara_stoc_de], [cate + 1, "emisa", 1, "discount", "discount 3% pentru volumul din noiembrie", FIN.nume]);
  egal("…cu linia pe minus și fără nicio mișcare de stoc", [q(`SELECT cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ${fdisc.id}`).map((l) => [Number(l.cantitate), Number(l.pret_unitar)]), Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${FOLIE}`))], [[[-1, 30]], miscariInainte]);
  r = await cer("get", `/facturi/${fdisc.id}`, FIN);
  bine("pagina facturii spune că e fără descărcare de stoc, cu motivul", /data-factura-fara-stoc/.test(r.corp) && r.corp.includes("discount 3% pentru volumul din noiembrie"));
  const fc = Number(unul(`INSERT INTO facturi (partener_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ, fara_stoc, fara_stoc_fel, fara_stoc_motiv) VALUES (${P}, 'vanzare', 'ICT', 'ciorna', '2026-12-17', ${AGENT.id}, ${AGENT.id}, 1, 1, 'diferenta_pret', 'diferență de preț') RETURNING id`));
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${fc}, ${BANDA}, 'Ictest Banda', 3, 0.5, 21)`);
  const mb = Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${BANDA}`));
  await cer("post", `/facturi/${fc}/valideaza`, FIN);
  egal("o ciornă fără descărcare de stoc se validează fără ieșire din depozit și nu mișcă stocul", [unul(`SELECT status FROM facturi WHERE id = ${fc}`), Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${BANDA}`))], ["emisa", mb]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
