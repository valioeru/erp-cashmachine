"use strict";
// Recuperarea ieșirilor din depozit pentru marfa deja facturată.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „ok, scoate tu marfa din depozit pentru toate
// facturile făcute din ERP și de pe rafturi etc."
//
// CE APĂRĂ:
//   • de scos = facturat − ce a ieșit deja pe comandă; niciodată mai mult;
//   • marfa se ia de pe paleții cei mai vechi, iar două comenzi nu primesc
//     aceeași bucată;
//   • ce nu e pe stoc, ce e în altă unitate și ce nu stă în CT-Park nu se atinge;
//   • scoaterea scrie ieșiri adevărate pe comandă, marcate, fără aviz și fără
//     anunțuri, iar a doua oară nu mai are ce scoate;
//   • factura ciornă nevalidată și cea anulată nu intră;
//   • pagina e doar a administratorului și nu scoate nimic până nu se apasă.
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
for (const m of ["recuperare-iesiri"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const RI = require(path.join(RAD, "lib", "recuperare-iesiri.js"));
const WH = require(path.join(RAD, "modules", "warehouse.js"));
const ADMIN = { id: 99411, nume: "Ritest Admin", rol: "admin" };
const P = 99421, FOLIE = 99441, BANDA = 99442, TRANSPORT = 99443, K1 = 99431, K2 = 99432, K3 = 99433;
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id = 99411`);
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id IN (${K1}, ${K2}, ${K3}))`);
  q(`DELETE FROM avize WHERE comanda_id IN (${K1}, ${K2}, ${K3})`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE p.cod LIKE 'RIT-%')`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'RIT-%')`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'RIT-%')`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'RIT-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'RIT-%'`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1}, ${K2}, ${K3})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1}, ${K2}, ${K3})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA}, ${TRANSPORT})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id = 99411`);
}

(async () => {
  console.log("── Planul ───────────────────────────────────────────────────");
  const inStoc = new Set([1, 2]);
  const paleti = [{ linie_id: 12, palet_id: 2, cod: "NOU", produs_id: 1, cantitate: 100, um: "buc", data_intrare: "2026-11-10" }, { linie_id: 11, palet_id: 1, cod: "VECHI", produs_id: 1, cantitate: 30, um: "buc", data_intrare: "2026-10-01" }, { linie_id: 13, palet_id: 3, cod: "KG", produs_id: 2, cantitate: 500, um: "kg", data_intrare: "2026-10-01" }];
  const f = (c, p, cant, um) => ({ comanda_id: c, numar: "C" + c, client: "X", produs_id: p, denumire: "P" + p, um, cantitate: cant, facturi: "F" });
  let pl = RI.plan({ facturate: [f(1, 1, 50, "buc"), f(2, 1, 90, "buc"), f(3, 2, 10, "role"), f(4, 9, 1, "buc"), f(5, 1, 20, "buc")], iesite: new Map([["5:1", [{ cantitate: 20, um: "buc" }]]]), paleti, inStoc });
  const dupa = (c) => pl.find((r) => r.comanda_id === c);
  egal("50 facturate, nimic ieșit: se iau 30 de pe paletul vechi și 20 de pe cel nou", [dupa(1).stare, dupa(1).deScos, dupa(1).dePe.map((d) => [d.cod, d.cantitate])], ["de_scos", 50, [["VECHI", 30], ["NOU", 20]]]);
  egal("a doua comandă nu primește aceeași marfă: din 90 mai sunt doar 80 pe paleți, 10 lipsesc", [dupa(2).stare, dupa(2).deScos, dupa(2).lipsa, dupa(2).dePe.map((d) => [d.cod, d.cantitate])], ["partial", 80, 10, [["NOU", 80]]]);
  egal("factură în role, palet în kg: nu se atinge, se spune de ce", [dupa(3).stare, dupa(3).dePe.length, /kg.*role/.test(dupa(3).nota)], ["alta_unitate", 0, true]);
  egal("transportul (niciodată în CT-Park) și comanda deja ieșită nu au nimic de scos", [dupa(4).stare, dupa(5).stare, dupa(5).deScos], ["nu_e_in_depozit", "gata", 0]);
  egal("numărătoarea de sus", RI.rezumat(pl), { total: 5, deScos: 1, partial: 1, faraStoc: 0, altaUnitate: 1, gata: 1, nuInDepozit: 1, comenzi: 2 });
  pl = RI.plan({ facturate: [f(1, 1, 50, "buc")], iesite: new Map([["1:1", [{ cantitate: 35, um: "bucati" }]]]), paleti: [], inStoc });
  egal("ieșit în parte (35 din 50) și nimic pe paleți: mai sunt 15 de scos, dar nu e de unde", [pl[0].iesit, pl[0].stare, pl[0].deScos], [35, "fara_stoc", 0]);

  console.log("\n── Pe site ──────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99411,'Ritest Admin','a.ri@test.ro','x','y','admin')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Ritest Client SRL', 'RO994211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${FOLIE}, 'Ritest Folie', 'buc'), (${BANDA}, 'Ritest Banda', 'buc'), (${TRANSPORT}, 'Ritest Transport', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, data) VALUES (${K1}, 'RIT-1', ${P}, 'livrata', '2026-11-20'), (${K2}, 'RIT-2', ${P}, 'livrata', '2026-11-21'), (${K3}, 'RIT-3', ${P}, 'livrata', '2026-11-22')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 40, 2), (${K1}, ${TRANSPORT}, 1, 50), (${K2}, ${FOLIE}, 25, 2), (${K3}, ${BANDA}, 5, 3)`);
  const pal = (cod, produs, cant, ziua) => { const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('${cod}', ${produs}, ${cant}, 'buc', 'marfa', '${ziua}') RETURNING id`)); q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, produs_text) VALUES (${id}, ${produs}, ${cant}, 'buc', 'Ritest')`); return id; };
  const p1 = pal("RIT-PAL-VECHI", FOLIE, 30, "2026-10-01"), p2 = pal("RIT-PAL-NOU", FOLIE, 100, "2026-11-10"); pal("RIT-PAL-BANDA", BANDA, 50, "2026-11-01");
  const fact = (k, status, linii, sb) => { const id = Number(unul(`INSERT INTO facturi (partener_id, comanda_id, directie, serie, numar, status, data_emiterii, activ${sb ? ", smartbill_serie, smartbill_numar" : ""}) VALUES (${P}, ${k}, 'vanzare', 'RIT', ${k}, '${status}', '2026-11-25', 1${sb ? ", 'CSHM', '" + sb + "'" : ""}) RETURNING id`)); for (const [pr, c] of linii) q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, ${pr}, 'x', ${c}, 1, 21)`); return id; };
  fact(K1, "emisa", [[FOLIE, 40], [TRANSPORT, 1]]);
  fact(K2, "ciorna", [[FOLIE, 25]], "3418");       // ciornă plecată deja în SmartBill: contează
  fact(K3, "ciorna", [[BANDA, 5]]);                 // ciornă simplă: nu contează
  const ale = async () => (await RI.citeste()).filter((r) => [K1, K2, K3].includes(r.comanda_id));
  let plan = await ale();
  egal("planul de pe baza adevărată: folia celor două comenzi facturate, de pe paleții vechi întâi; transportul nu; ciorna simplă nu", plan.map((r) => [r.numar, r.denumire, r.stare, r.deScos, r.dePe.map((d) => d.cod + ":" + d.cantitate).join("+")]), [["RIT-1", "Ritest Folie", "de_scos", 40, "RIT-PAL-VECHI:30+RIT-PAL-NOU:10"], ["RIT-1", "Ritest Transport", "nu_e_in_depozit", 0, ""], ["RIT-2", "Ritest Folie", "de_scos", 25, "RIT-PAL-NOU:25"]]);

  let r = await cer("get", "/admin/date/iesiri-din-facturi", ADMIN);
  bine("pagina arată rândurile, cu factura, paleții și butonul — și nu scoate nimic doar pentru că a fost deschisă", r.cod === 200 && r.corp.includes("RIT-1") && r.corp.includes("RIT-PAL-VECHI: 30") && r.corp.includes("CSHM 3418") && r.corp.includes("data-aplica-recuperare") && !r.corp.includes("Ritest Transport") && (await WH.stocPeProduse()).get(FOLIE) === 130, r.cod);
  egal("un agent n-o poate deschide și nu poate apăsa butonul", [(await cer("get", "/admin/date/iesiri-din-facturi", { id: 5, rol: "vanzari" })).cod, unde(await cer("post", "/admin/date/iesiri-din-facturi/aplica", { id: 5, rol: "vanzari" }, { body: { cheie: `${K1}:${FOLIE}` } })), (await WH.stocPeProduse()).get(FOLIE)], [403, "/", 130]);
  r = await cer("post", "/admin/date/iesiri-din-facturi/aplica", ADMIN, { body: {} });
  bine("fără niciun rând bifat nu se întâmplă nimic", /eroare=/.test(unde(r)) && (await WH.stocPeProduse()).get(FOLIE) === 130);

  r = await cer("post", "/admin/date/iesiri-din-facturi/aplica", ADMIN, { body: { cheie: [`${K1}:${FOLIE}`, `${K1}:${TRANSPORT}`, "x:y"] } });
  egal("scoaterea pentru prima comandă: 40 de bucăți ies, stocul scade de la 130 la 90", [/2 ieșiri scrise/.test(decodeURIComponent(unde(r))), (await WH.stocPeProduse()).get(FOLIE)], [true, 90]);
  egal("…paletul vechi s-a golit și a ieșit din depozit; de pe cel nou au plecat 10", [Boolean(unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${p1}`)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE palet_id = ${p2}`))], [true, 90]);
  const ies = q(`SELECT i.destinatie, i.comanda_id, i.observatii, i.aviz_id, i.creat_de, il.cantitate FROM ct_iesiri i JOIN ct_iesiri_linii il ON il.iesire_id = i.id WHERE i.comanda_id = ${K1} ORDER BY i.id`);
  egal("…ieșirile sunt scrise pe comandă, marcate ca recuperare, pe numele celui care a apăsat, fără aviz", ies.map((x) => [x.destinatie, Number(x.cantitate), x.observatii.startsWith(RI.PREFIX) && x.observatii.includes("RIT " + K1), x.aviz_id, x.creat_de]), [["comanda", 30, true, null, "Ritest Admin"], ["comanda", 10, true, null, "Ritest Admin"]]);
  egal("…fără niciun aviz emis și fără niciun anunț", [Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K1}`)), Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = 99411`))], [0, 0]);
  plan = await ale();
  egal("după scoatere, comanda aceea apare „ieșit deja”; cealaltă a rămas de scos", plan.filter((x) => x.denumire === "Ritest Folie").map((x) => [x.numar, x.stare, x.iesit, x.deScos]), [["RIT-1", "gata", 40, 0], ["RIT-2", "de_scos", 0, 25]]);
  r = await cer("post", "/admin/date/iesiri-din-facturi/aplica", ADMIN, { body: { cheie: `${K1}:${FOLIE}` } });
  egal("apăsat a doua oară pe același rând: nu mai scoate nimic", [/0 ieșiri scrise/.test(decodeURIComponent(unde(r))), (await WH.stocPeProduse()).get(FOLIE)], [true, 90]);
  await cer("post", "/admin/date/iesiri-din-facturi/aplica", ADMIN, { body: { cheie: `${K2}:${FOLIE}` } });
  egal("și a doua comandă: 25 ies, rămân 65; banda (ciornă nevalidată) e neatinsă", [(await WH.stocPeProduse()).get(FOLIE), (await WH.stocPeProduse()).get(BANDA)], [65, 50]);
  r = await cer("get", "/admin/date/iesiri-din-facturi", ADMIN);
  bine("pagina nu mai are nimic de scos pentru ele", !r.corp.includes("RIT-PAL-NOU:") && !/RIT-[12]<\/a>/.test(r.corp), (r.corp.match(/data-rezumat-recuperare[\s\S]{0,200}/) || [])[0]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
