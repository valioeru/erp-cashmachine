"use strict";
// Ieșirea pe comandă: lista se strânge la paleții cu produsele comenzii și se
// ia de pe fiecare exact cât s-a scris; restul rămâne pe palet (Vali, 03.12.2026).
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

const CT = require(path.join(RAD, "modules", "ct-park.js"));
const WH = require(path.join(RAD, "modules", "warehouse.js"));
const OM = { id: 99511, nume: "Ipctest Depozit", rol: "depozit" };
const P = 99521, FOLIE = 99541, BANDA = 99542, ALT = 99543, K1 = 99531, K2 = 99532;
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id = 99511`);
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id IN (${K1}, ${K2}))`);
  q(`DELETE FROM avize WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE p.cod LIKE 'IPC-%')`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'IPC-%')`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'IPC-%')`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'IPC-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'IPC-%'`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1}, ${K2})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA}, ${ALT})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id = 99511`);
}

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99511,'Ipctest Depozit','d.ipc@test.ro','x','y','depozit')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Ipctest Client SRL', 'RO995211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${FOLIE}, 'Ipctest Folie', 'buc'), (${BANDA}, 'Ipctest Banda', 'buc'), (${ALT}, 'Ipctest Altceva', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, data) VALUES (${K1}, 'IPC-1', ${P}, 'confirmata', '2026-12-01'), (${K2}, 'IPC-2', ${P}, 'confirmata', '2026-12-02')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 140, 2), (${K1}, ${BANDA}, 20, 3), (${K2}, ${FOLIE}, 10, 2)`);
  const pal = (cod, produs, cant, ziua) => { const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('${cod}', ${produs}, ${cant}, 'buc', 'marfa', '${ziua}') RETURNING id`)); const l = Number(unul(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, produs_text) VALUES (${id}, ${produs}, ${cant}, 'buc', 'Ipctest') RETURNING id`)); return { id, l }; };
  const vechi = pal("IPC-VECHI", FOLIE, 100, "2026-10-01"), nou = pal("IPC-NOU", FOLIE, 100, "2026-11-10"), banda = pal("IPC-BANDA", BANDA, 50, "2026-11-01"), alt = pal("IPC-ALT", ALT, 70, "2026-09-01");

  console.log("── Lista filtrată ───────────────────────────────────────────");
  const x = await CT.ceSeIaPeComanda(K1);
  egal("doar paleții cu produsele comenzii, cei mai vechi întâi, cu exact cât cere comanda: 100 de pe cel vechi, 40 de pe cel nou, 20 de bandă", x.randuri.map((r) => [r.cod, r.propus]), [["IPC-BANDA", 20], ["IPC-VECHI", 100], ["IPC-NOU", 40]]);
  let r = await cer("get", "/stocuri/ct-park/iesire", OM, { query: { destinatie: "comanda", comanda_id: String(K1) } });
  bine("pagina cu comanda aleasă arată paleții ei și nu pe cel cu altă marfă", r.cod === 200 && r.corp.includes("IPC-VECHI") && r.corp.includes("IPC-NOU") && r.corp.includes("IPC-BANDA") && !r.corp.includes("IPC-ALT") && r.corp.includes(`data-iesire-pe-comanda="${K1}"`), r.cod);
  bine("…cu câmpul de cantitate completat (40 pe paletul nou) și semnul că e ieșire pe comandă", r.corp.includes(`name="ia_${nou.id}_${nou.l}" value="40"`) && r.corp.includes('name="pe_comanda" value="1"') && r.corp.includes("Scoate marfa și fă avizul"), "");
  bine("…cu alegerea firmei care emite avizul (Cash Machine implicit) și fără avize de completat încă", r.corp.includes("data-camp-aviz") && r.corp.includes('name="firma" value="cm" checked') && r.corp.includes('name="firma" value="wa"') && !r.corp.includes("data-aviz-existent"));
  r = await cer("get", "/stocuri/ct-park/iesire", OM, { query: { destinatie: "comanda", comanda_id: String(K1), toti: "1" } });
  bine("„arată toți paleții” aduce lista întreagă, ca înainte", r.corp.includes("IPC-ALT") && !r.corp.includes('data-iesire-pe-comanda="'), "");
  r = await cer("get", "/stocuri/ct-park/iesire", OM, { query: {} });
  bine("fără comandă aleasă pagina e cea de până acum", r.corp.includes("IPC-ALT") && !r.corp.includes('data-iesire-pe-comanda="') && r.corp.includes("tipărește etichetele"), "");

  console.log("\n── Scoaterea ────────────────────────────────────────────────");
  const corp = (extra) => Object.assign({ destinatie: "comanda", pe_comanda: "1", comanda_id: String(K1) }, extra);
  r = await cer("post", "/stocuri/ct-park/iesire", OM, { body: corp({ paleti: [String(nou.id)], [`ia_${nou.id}_${nou.l}`]: "150" }) });
  egal("mai mult decât e pe palet: refuzat, nimic scos", [/eroare=/.test(unde(r)) && /comanda_id=/.test(unde(r)), (await WH.stocPeProduse()).get(FOLIE)], [true, 200]);
  r = await cer("post", "/stocuri/ct-park/iesire", OM, { body: corp({ paleti: [String(nou.id)] }) });
  egal("bifat fără cantitate: refuzat, nimic scos", [/eroare=/.test(unde(r)), (await WH.stocPeProduse()).get(FOLIE)], [true, 200]);

  r = await cer("post", "/stocuri/ct-park/iesire", OM, { body: corp({ paleti: [String(vechi.id), String(nou.id), String(banda.id)], [`ia_${vechi.id}_${vechi.l}`]: "100", [`ia_${nou.id}_${nou.l}`]: "40", [`ia_${banda.id}_${banda.l}`]: "20", [`ia_${alt.id}_${alt.l}`]: "70", firma: "wa" }) });
  bine("scoaterea duce la aviz", /^\/stocuri\/ct-park\/aviz\/\d+\?paleti=/.test(unde(r)), unde(r));
  egal("paletul vechi, golit, a ieșit din depozit; cel nou a rămas cu 60, banda cu 30; paletul nebifat e neatins", [Boolean(unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${vechi.id}`)), unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${nou.id}`), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE id = ${nou.l}`)), Number(unul(`SELECT cantitate FROM ct_paleti WHERE id = ${nou.id}`)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE id = ${banda.l}`)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE id = ${alt.l}`))], [true, null, 60, 60, 30, 70]);
  const avize = q(`SELECT id FROM avize WHERE comanda_id = ${K1}`);
  const linii = q(`SELECT cantitate FROM avize_linii WHERE aviz_id = ${avize[0] ? avize[0].id : 0} ORDER BY cantitate`);
  egal("un singur aviz pentru tot: 20 de bandă și 140 de folie (cele două paleți adunați)", [avize.length, linii.map((l) => Number(l.cantitate))], [1, [20, 140]]);
  egal("…emis de firma aleasă la ieșire (Warehouse All)", unul(`SELECT firma FROM avize WHERE id = ${avize[0].id}`), "wa");
  egal("toate cele trei ieșiri poartă avizul și comanda", q(`SELECT i.aviz_id, i.comanda_id, i.partiala FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE p.cod LIKE 'IPC-%' ORDER BY i.id`).map((i) => [Number(i.aviz_id) === Number(avize[0].id), Number(i.comanda_id), Number(i.partiala)]), [[true, K1, 0], [true, K1, 1], [true, K1, 1]]);
  egal("comanda, cu toată marfa ieșită, a trecut pe gata de livrare", unul(`SELECT status FROM comenzi WHERE id = ${K1}`), "gata_livrare");
  const y = await CT.ceSeIaPeComanda(K1);
    egal("deschisă din nou (acum e „gata de livrare”), comanda își vede tot paleții, dar nu mai propune nimic de luat", y.randuri.map((r) => [r.cod, r.propus]), [["IPC-BANDA", 0], ["IPC-NOU", 0]]);

  // A doua comandă a aceluiași client pleacă pe același aviz (Vali, 16.12.2026: „poți combina o parte
  // dintr-o comandă cu o parte din alta").
  r = await cer("get", "/stocuri/ct-park/iesire", OM, { query: { destinatie: "comanda", comanda_id: String(K2) } });
  bine("la a doua comandă a clientului se poate alege avizul deja emis", r.corp.includes("data-aviz-existent") && r.corp.includes(`<option value="${avize[0].id}">avizul deja emis`) && r.corp.includes("comanda IPC-1"));
  r = await cer("post", "/stocuri/ct-park/iesire", OM, { body: { destinatie: "comanda", pe_comanda: "1", comanda_id: String(K2), paleti: [String(nou.id)], [`ia_${nou.id}_${nou.l}`]: "10", aviz_existent: String(avize[0].id) } });
  egal("a doua comandă ia 10 de pe același palet: rămân 50, paletul stă pe loc", [/aviz\//.test(unde(r)), Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE id = ${nou.l}`)), unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${nou.id}`)], [true, 50, null]);
  egal("…pe același aviz, fără număr nou: rândul ei separat, cu comanda ei, iar în cap ambele comenzi", [unde(r).startsWith(`/stocuri/ct-park/aviz/${avize[0].id}?`), q(`SELECT cantitate, comanda_id FROM avize_linii WHERE aviz_id = ${avize[0].id} ORDER BY id`).map((l) => [Number(l.cantitate), Number(l.comanda_id)]), unul(`SELECT comanda_numar FROM avize WHERE id = ${avize[0].id}`), Number(unul(`SELECT COUNT(*) FROM avize WHERE comanda_id = ${K2}`))], [true, [[140, K1], [20, K1], [10, K2]], "IPC-1, IPC-2", 0]);
  egal("…și ieșirea comenzii a doua poartă avizul comun", Number(unul(`SELECT aviz_id FROM ct_iesiri WHERE comanda_id = ${K2} ORDER BY id DESC LIMIT 1`)), Number(avize[0].id));
  const LA = require(path.join(RAD, "lib", "livrat-aviz.js"));
  egal("livrat cu aviz, pe fiecare comandă din avizul comun", [(await LA.stare(K1)).linii.map((l) => [l.livrat, l.ramas]), (await LA.stare(K2)).linii.map((l) => [l.livrat, l.ramas])], [[[140, 0], [20, 0]], [[10, 0]]]);

  r = await cer("post", "/stocuri/ct-park/iesire", OM, { body: { destinatie: "productie", paleti: [String(alt.id)] } });
  egal("ieșirea obișnuită, cu paletul întreg, merge ca înainte", [/etichete\?paleti=/.test(unde(r)), Boolean(unul(`SELECT data_iesire FROM ct_paleti WHERE id = ${alt.id}`))], [true, true]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
