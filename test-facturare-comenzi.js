"use strict";
// Întrebarea de la facturare (total / parțial / alte comenzi ale clientului)
// și „Livrat cu aviz" pe pagina comenzii.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 04.12.2026:
//   „Când se livrează pe bază de aviz parțial să se scadă din total comandă și
//    să se poată factura parțialul dacă se vrea. Rămâne însă vizibil și
//    livrarea parțială și diferența de livrat."
//   „Din facturare, când facturezi o comandă să te întrebe dacă vrei să
//    facturezi total sau parțial și alte comenzi ale aceluiași client
//    realizate deja."
//
// CE APĂRĂ:
//   • pagina comenzii arată, pe produs, cât a plecat cu aviz și cât a rămas de
//     livrat, totalul comenzii scăzut cu ce s-a livrat, avizele și „livrare
//     parțială"; avizul anulat nu se numără;
//   • „Facturează" deschide întrebarea, nu naște factura pe loc;
//   • pe întrebare apar celelalte comenzi ale clientului cu marfă ieșită și
//     nefacturată — nu cele fără ieșire, nu ale altui agent, nu cele anulate;
//   • iese O factură, cu liniile comenzilor alese, la cantitățile scrise;
//     nu se poate factura mai mult decât a ieșit din depozit;
//   • comanda facturată până la capăt se leagă de factură, cea cu rest rămâne
//     deschisă; regula ieșirii din depozit se ține la validare pe fiecare.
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
const LA = require(path.join(RAD, "lib", "livrat-aviz.js"));
const FCm = require(path.join(RAD, "lib", "facturare-comenzi.js"));
const FIN = { id: 99211, nume: "Fctest Financiar", rol: "financiar" };
const AGENT = { id: 99212, nume: "Fctest Agent", rol: "vanzari" };
const P = 99221, FOLIE = 99241, BANDA = 99242;
const K1 = 99231, K2 = 99232, K3 = 99233, K4 = 99234, K5 = 99235;
const TOATE = [K1, K2, K3, K4, K5].join(",");
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 99211 AND 99219`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_comenzi WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`UPDATE comenzi SET factura_id = NULL WHERE id IN (${TOATE})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM avize WHERE serie = 'FCT-AV'`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE comanda_id IN (${TOATE}))`);
  q(`DELETE FROM ct_iesiri WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM ct_palet_linii WHERE produs_id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'FCT-PAL-%'`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${TOATE})`);
  q(`DELETE FROM comenzi WHERE id IN (${TOATE})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 99211 AND 99219`);
}
const comanda = (k) => q(`SELECT status, factura_id, decizie_agent, facturata_la FROM comenzi WHERE id = ${k}`)[0];
const linieK = (k, produs) => q(`SELECT id, cantitate_livrata FROM comenzi_linii WHERE comanda_id = ${k} AND produs_id = ${produs}`)[0];
const facturiP = () => q(`SELECT f.id, f.status, f.comanda_id, f.observatii FROM facturi f WHERE f.partener_id = ${P} AND f.activ = 1 ORDER BY f.id`);
const liniiF = (id) => q(`SELECT produs_id, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ${id} ORDER BY id`).map((l) => [Number(l.produs_id), Number(l.cantitate), Number(l.pret_unitar)]);
let PALET = 0;
function iese(k, produs, cantitate) {
  const id = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, partiala) VALUES (${PALET}, 'comanda', ${k}, '2026-12-04', 1) RETURNING id`));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um) VALUES (${id}, ${produs}, ${cantitate}, 'buc')`);
  return id;
}
function aviz(nr, k, linii, { anulat, sursa } = {}) {
  const id = Number(unul(`INSERT INTO avize (serie, numar, data, partener_id, comanda_id, sursa, anulat) VALUES ('FCT-AV', ${nr}, '2026-12-04', ${P}, ${k}, '${sursa || "depozit"}', ${anulat ? 1 : 0}) RETURNING id`));
  for (const [produs, den, c] of linii) q(`INSERT INTO avize_linii (aviz_id, produs_id, denumire, um, cantitate) VALUES (${id}, ${produs}, '${den}', 'buc', ${c})`);
  return id;
}

(async () => {
  console.log("── Livrat cu aviz: socoteala ────────────────────────────────");
  const L = [{ id: 11, produs_id: 1, denumire: "Folie", cantitate: 100, um: "buc", cantitate_livrata: 0, pret_unitar: 2 }, { id: 12, produs_id: 2, denumire: "Bandă", cantitate: 10, um: "buc", cantitate_livrata: 0, pret_unitar: 5 }];
  let s = LA.socoteste({ linii: L, avize: [{ id: 1, linii: [{ produs_id: 1, cantitate: 60, um: "buc" }] }] });
  egal("un aviz cu 60 din 100: livrat 60, rămas 40; banda neatinsă; livrare parțială", [s.linii.map((l) => [l.livrat, l.ramas]), s.partial, s.totLivrat], [[[60, 40], [0, 10]], true, false]);
  egal("…totalul comenzii scăzut cu ce s-a livrat", [s.valoare.comanda, s.valoare.livrat, s.valoare.ramas], [250, 120, 130]);
  s = LA.socoteste({ linii: L, avize: [{ id: 1, linii: [{ produs_id: 1, cantitate: 60, um: "buc" }] }, { id: 2, linii: [{ produs_id: 1, cantitate: 40, um: "buc" }, { produs_id: 2, cantitate: 10, um: "buc" }] }] });
  egal("două avize care duc tot: nu mai e parțială, rămas 0", [s.partial, s.totLivrat, s.valoare.ramas], [false, true, 0]);
  egal("cantitatea scrisă la facturare: „12,5”, „1.250,5”, gol", [FCm.numar("12,5"), FCm.numar("1.250,5"), FCm.numar(""), FCm.numar("abc")], [12.5, 1250.5, null, null]);
  const st = { linii: [{ id: 11, produs_id: 1, denumire: "Folie", comandat: 100, facturat: 0, facturabil: 60, pret_unitar: 2 }] };
  egal("nu se poate factura mai mult decât a ieșit: 90 scris, 60 ieșit → 60", FCm.alege([{ comanda: { id: 1 }, stare: st, principala: true }], { q_11: "90" })[0].linii[0].cantitate, 60);
  egal("…iar comanda nebifată nu intră", FCm.alege([{ comanda: { id: 1 }, stare: st, principala: false }], { q_11: "10" }).length, 0);

  console.log("\n── Pagina comenzii ──────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99211,'Fctest Financiar','f.fc@test.ro','x','y','financiar'), (99212,'Fctest Agent','a.fc@test.ro','x','y','vanzari'), (99214,'Fctest Agent Doi','b.fc@test.ro','x','y','vanzari')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Fctest Client SRL', 'RO992211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura, cota_tva) VALUES (${FOLIE}, 'Fctest Folie', 'buc', 21), (${BANDA}, 'Fctest Banda', 'buc', 21)`);
  PALET = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('FCT-PAL-1', ${FOLIE}, 900, 'buc', 'marfa', '2026-11-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${PALET}, ${FOLIE}, 900, 'buc'), (${PALET}, ${BANDA}, 200, 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data, livrare_partiala) VALUES
     (${K1}, 'FCT-1', ${P}, 99212, 99212, 'in_stoc_depozit', '2026-12-03', 'da'), (${K2}, 'FCT-2', ${P}, 99212, 99212, 'gata_livrare', '2026-12-02', 'nu'),
     (${K3}, 'FCT-3', ${P}, 99212, 99212, 'in_stoc_depozit', '2026-12-03', 'nu'), (${K4}, 'FCT-4', ${P}, 99214, 99214, 'gata_livrare', '2026-12-03', 'nu'),
     (${K5}, 'FCT-5', ${P}, 99212, 99212, 'anulata', '2026-12-03', 'nu')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 100, 2), (${K1}, ${BANDA}, 10, 5), (${K2}, ${FOLIE}, 50, 2), (${K3}, ${FOLIE}, 20, 2), (${K4}, ${FOLIE}, 30, 2), (${K5}, ${FOLIE}, 30, 2)`);
  iese(K1, FOLIE, 60); iese(K2, FOLIE, 50); iese(K4, FOLIE, 30); iese(K5, FOLIE, 30);
  const A1 = aviz(1, K1, [[FOLIE, "Fctest Folie", 60]]);
  aviz(2, K1, [[BANDA, "Fctest Banda", 10]], { anulat: true });

  let r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("comanda cu aviz parțial: „Livrat cu aviz”, cu „livrare parțială”", r.cod === 200 && r.corp.includes("data-livrat-aviz") && r.corp.includes("data-livrare-partiala"), r.cod + " " + (r.corp.match(/data-livrat-aviz[\s\S]{0,200}/) || ""));
  const bloc = (r.corp.match(/data-livrat-aviz[\s\S]*?<\/ul>/) || [""])[0].replace(/\s+/g, " ");
  bine("…totalul comenzii, cât a plecat cu aviz și cât a rămas de livrat (250 / 120 / 130)", /Total comandă 250,00[^·]*· livrat cu aviz 120,00[^·]*· <b>rămas de livrat 130,00/.test(bloc), (bloc.match(/data-total-ramas[^<]*<[^<]*<[^<]*/) || [bloc.slice(0, 300)])[0]);
  bine("…avizul apare cu ce a dus și cu legătură spre el; cel anulat nu", bloc.includes(`/avize/${A1}`) && bloc.includes("FCT-AV 1") && bloc.includes("Fctest Folie 60 buc") && !bloc.includes("FCT-AV 2"), bloc.slice(-400));
  bine("…și butonul de facturare duce la întrebare, nu naște factura", r.corp.includes(`href="/comenzi/${K1}/facturare" data-factureaza-livrat`) && !r.corp.includes(`action="/comenzi/${K1}/factureaza"`), "");
  r = await cer("get", `/comenzi/${K3}`, AGENT);
  bine("comanda fără niciun aviz n-are blocul", r.cod === 200 && !r.corp.includes("data-livrat-aviz"), r.cod);

  console.log("\n── Întrebarea de la facturare ───────────────────────────────");
  r = await cer("get", `/comenzi/${K1}/facturare`, AGENT);
  bine("„Facturează” deschide întrebarea: total sau parțial, cu cantități de scris", r.cod === 200 && r.corp.includes("data-intrebare-facturare") && r.corp.includes("Total sau parțial?") && r.corp.includes(`name="q_${linieK(K1, FOLIE).id}" value="60"`), r.cod);
  bine("…din comandă a ieșit doar o parte: spune că acum se poate doar parțial; banda neieșită n-are cantitate de scris", r.corp.includes("doar factură <b>parțială</b>") && !r.corp.includes(`name="q_${linieK(K1, BANDA).id}"`) && r.corp.includes("n-a ieșit din depozit"), "");
  bine("…apare cealaltă comandă a clientului cu marfă ieșită (FCT-2), cu bifă", r.corp.includes(`data-alta-comanda="${K2}"`) && r.corp.includes(`name="c_${K2}"`) && r.corp.includes("se poate factura toată"), "");
  bine("…nu apar: cea fără ieșire (FCT-3), a altui agent (FCT-4), cea anulată (FCT-5)", !r.corp.includes(`data-alta-comanda="${K3}"`) && !r.corp.includes(`data-alta-comanda="${K4}"`) && !r.corp.includes(`data-alta-comanda="${K5}"`), "");
  egal("…și doar deschizând pagina nu s-a făcut nicio factură", facturiP().length, 0);
  r = await cer("get", `/comenzi/${K3}/facturare`, AGENT);
  bine("comanda fără marfă ieșită: refuzată, cu ce e de scos", r.cod === 200 && r.corp.includes("data-refuz-iesire") && r.corp.includes("Nu se poate factura până nu iese marfa din depozit"), r.cod);
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: { paleti_mod: "fara", ["q_" + linieK(K1, FOLIE).id]: "0" } });
  bine("toate cantitățile 0: nicio factură, cu mesaj", /\/facturare\?eroare=/.test(unde(r)) && facturiP().length === 0, unde(r));

  console.log("\n── O factură din două comenzi ───────────────────────────────");
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: { paleti_mod: "fara", ["q_" + linieK(K1, FOLIE).id]: "40", ["c_" + K2]: "1", ["q_" + linieK(K2, FOLIE).id]: "50" } });
  let f = facturiP();
  egal("o singură factură ciornă, pornită din FCT-1", [f.length, f[0] && f[0].status, f[0] && Number(f[0].comanda_id), unde(r).split("?")[0] === `/facturi/${f[0] && f[0].id}`], [1, "ciorna", K1, true]);
  egal("…cu 40 de folie din FCT-1 (parțial, din 60 ieșite) și 50 din FCT-2 (total)", liniiF(f[0].id), [[FOLIE, 40, 2], [FOLIE, 50, 2]]);
  bine("…pe ea scrie comenzile și că e parțială", /Comenzi: FCT-1, FCT-2/.test(f[0].observatii) && /facturare parțială/.test(f[0].observatii), f[0].observatii);
  egal("FCT-1 rămâne deschisă, cu 40 facturate; FCT-2 e facturată până la capăt și legată de factură", [Number(linieK(K1, FOLIE).cantitate_livrata), comanda(K1).factura_id, comanda(K1).decizie_agent, Number(linieK(K2, FOLIE).cantitate_livrata), Number(comanda(K2).factura_id) === Number(f[0].id)], [40, null, "facturat_partial", 50, true]);
  egal("…și factura ține minte ambele comenzi", q(`SELECT comanda_id FROM facturi_comenzi WHERE factura_id = ${f[0].id} ORDER BY comanda_id`).map((x) => Number(x.comanda_id)), [K1, K2]);
  r = await cer("get", `/comenzi/${K2}`, AGENT);
  bine("pagina lui FCT-2 arată factura", r.cod === 200 && r.corp.includes(`href="/facturi/${f[0].id}"`), r.cod);
  r = await cer("post", `/facturi/${f[0].id}/valideaza`, FIN);
  egal("se validează, iar ambele comenzi sunt însemnate ca facturate", [facturiP()[0].status, Boolean(comanda(K1).facturata_la), Boolean(comanda(K2).facturata_la), comanda(K2).status], ["emisa", true, true, "facturata"]);

  console.log("\n── Restul, mai târziu ───────────────────────────────────────");
  r = await cer("get", `/comenzi/${K1}/facturare`, AGENT);
  bine("a doua oară: din FCT-1 se mai pot factura cele 20 ieșite și nefacturate; alte comenzi nu mai sunt", r.cod === 200 && r.corp.includes(`name="q_${linieK(K1, FOLIE).id}" value="20"`) && r.corp.includes("data-fara-alte-comenzi"), r.cod);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("pagina comenzii oferă „Facturează ce a mai ieșit”, lângă factura făcută", r.corp.includes(`href="/comenzi/${K1}/facturare" data-spre-facturare>Facturează ce a mai ieșit`) && r.corp.includes(`href="/facturi/${f[0].id}"`), "");
  const ies = iese(K1, FOLIE, 40);
  r = await cer("post", `/comenzi/${K1}/facturare`, AGENT, { body: { paleti_mod: "fara" } });
  f = facturiP();
  egal("fără nimic scris = tot ce se poate: 60 (20 + 40 ieșite acum); comanda rămâne deschisă pentru bandă", [f.length, liniiF(f[1].id), Number(linieK(K1, FOLIE).cantitate_livrata), comanda(K1).factura_id], [2, [[FOLIE, 60, 2]], 100, null]);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id = ${ies}`); q(`DELETE FROM ct_iesiri WHERE id = ${ies}`);
  r = await cer("post", `/facturi/${f[1].id}/valideaza`, FIN);
  bine("dacă ieșirea dispare între timp, factura nu se validează: marfă nescoasă din depozit", /N-am%20validat-o/.test(unde(r)) && facturiP()[1].status === "ciorna", unde(r).slice(0, 200));

  console.log("\n── Ciorna făcută pe tot, apoi „corectată” (08.12.2026) ─────────");
  // Ce s-a întâmplat pe viu: ciornă pe toată cantitatea, „Înapoi” în browser,
  // cantitatea schimbată la parțial și formularul trimis iar. ERP-ul ducea în
  // tăcere la factura veche, întreagă, care a plecat așa în SmartBill.
  iese(K3, FOLIE, 20);
  const l3 = () => Number(linieK(K3, FOLIE).cantitate_livrata);
  const fK3 = () => q(`SELECT f.id, f.status FROM facturi f WHERE f.partener_id = ${P} AND f.activ = 1 AND EXISTS (SELECT 1 FROM facturi_linii l WHERE l.factura_id = f.id AND l.comanda_linie_id = ${linieK(K3, FOLIE).id}) ORDER BY f.id`);
  r = await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "fara" } });
  let F3 = fK3()[0];
  bine("fără cantitate scrisă iese factura pe tot, iar pagina o spune: „TOT din comanda FCT-3”", F3 && F3.status === "ciorna" && /TOT%20din%20comanda%20FCT-3/.test(unde(r)) && l3() === 20 && Number(comanda(K3).factura_id) === Number(F3.id) && comanda(K3).status === "facturata", unde(r).slice(0, 200));
  r = await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "fara", ["q_" + linieK(K3, FOLIE).id]: "5" } });
  bine("formularul trimis a doua oară, cu 5: factura rămâne cea veche, dar ERP-ul spune că NU a aplicat cantitățile și arată „Refă ciorna”", unde(r).startsWith(`/facturi/${F3.id}?mesaj=`) && /NU%20AU%20FOST%20APLICATE/.test(unde(r)) && /Ref%C4%83%20ciorna/.test(unde(r)) && JSON.stringify(liniiF(F3.id)) === JSON.stringify([[FOLIE, 20, 2]]), unde(r).slice(0, 260));
  r = await cer("get", `/facturi/${F3.id}`, AGENT, { query: { mesaj: "x" } });
  bine("pe ciornă e butonul „Refă ciorna”, iar mesajul se vede", r.cod === 200 && r.corp.includes("data-reface-ciorna") && r.corp.includes("data-mesaj-factura"), r.cod);
  r = await cer("post", `/facturi/${F3.id}/reface`, { id: 99214, nume: "Fctest Agent Doi", rol: "vanzari" });
  bine("un alt agent nu poate reface ciorna altuia", /mesaj=/.test(unde(r)) && fK3().length === 1, unde(r).slice(0, 120));
  r = await cer("post", `/facturi/${F3.id}/reface`, AGENT);
  egal("„Refă ciorna”: factura dispare, comanda redevine facturabilă (nimic facturat, fără legătură, pe starea dinainte) și se ajunge iar la întrebare", [unde(r), fK3().length, l3(), comanda(K3).factura_id, comanda(K3).status], [`/comenzi/${K3}/facturare`, 0, 0, null, "in_stoc_depozit"]);
  r = await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "fara", ["q_" + linieK(K3, FOLIE).id]: "5" } });
  F3 = fK3()[0];
  bine("acum, cu 5 scris: factură parțială de 5, cu „PARȚIAL … rămân 15” în mesaj", F3 && JSON.stringify(liniiF(F3.id)) === JSON.stringify([[FOLIE, 5, 2]]) && /PAR%C8%9AIAL%20din%20comanda%20FCT-3/.test(unde(r)) && /r%C4%83m%C3%A2n%2015/.test(unde(r)) && l3() === 5 && comanda(K3).decizie_agent === "facturat_partial", unde(r).slice(0, 260));
  r = await cer("post", `/facturi/${F3.id}/sterge`, FIN);
  egal("ciorna ștearsă își redeschide comanda: nimic facturat, fără „facturat parțial”", [fK3().length, l3(), comanda(K3).decizie_agent, comanda(K3).factura_id], [0, 0, null, null]);
  await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "fara" } });
  F3 = fK3()[0];
  await cer("post", `/facturi/${F3.id}/valideaza`, FIN);
  r = await cer("post", `/facturi/${F3.id}/reface`, FIN);
  bine("o factură validată nu se mai reface de aici", /mesaj=/.test(unde(r)) && q(`SELECT status FROM facturi WHERE id = ${F3.id}`)[0].status === "emisa", unde(r).slice(0, 120));
  await cer("post", `/facturi/${F3.id}/anuleaza`, FIN);
  egal("factura anulată nu mai ține comanda facturată: comanda redevine facturabilă", [q(`SELECT status FROM facturi WHERE id = ${F3.id}`)[0].status, l3(), comanda(K3).factura_id, comanda(K3).status, (await IC.stare(K3)).cevaFacturabil], ["anulata", 0, null, "in_stoc_depozit", true]);
  egal("…dar factura anulată își păstrează comanda în istoric", Number(q(`SELECT comanda_id FROM facturi WHERE id = ${F3.id}`)[0].comanda_id), K3);
  await cer("post", `/comenzi/${K3}/facturare`, AGENT, { body: { paleti_mod: "fara", ["q_" + linieK(K3, FOLIE).id]: "7" } });
  await cer("post", `/facturi/${F3.id}/sterge`, FIN);
  egal("ștergerea facturii anulate nu mai scade nimic din ce s-a facturat după ea", l3(), 7);
  await cer("post", `/facturi/${fK3()[0].id}/sterge`, FIN);
  q(`UPDATE comenzi SET factura_id = 987654321 WHERE id = ${K3}`);
  r = await cer("get", `/comenzi/${K3}/facturare`, AGENT);
  egal("comanda rămasă legată de o factură care nu mai există se dezleagă singură", [unde(r), comanda(K3).factura_id], [`/comenzi/${K3}/facturare`, null]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
