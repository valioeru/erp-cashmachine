"use strict";
// MATERIA GENERICĂ ÎN REȚETE (lib/materie-generica.js).
//
// CE A CERUT VALI, 17.12.2026, cu poza rețetei:
//   „La rețetă, aici să alegi generic «granulă LDPE cu un MFI» ceva și el să ia
//    FIFO de la orice producător; prețul exact însă se fixează când iese marfa
//    din depozit și se știe exact prețul ei de la acel furnizor, FIFO."
//
// CE APĂRĂ:
//   • CINE POATE FI GENERIC și cine îi poate ține locul: nu produsul cu marfă
//     pe stoc, nu el însuși, nu alt generic, nu un produs în altă unitate, nu
//     unul care ține deja locul altuia.
//   • DEPOZITUL, la „De dat în producție": pentru materia generică vede paleții
//     tuturor produselor care îi țin locul, într-o singură coadă FIFO (cel mai
//     vechi întâi, oricare ar fi producătorul), cu produsul și furnizorul scrise.
//   • O APĂSARE scoate paleții cei mai vechi, din produse diferite.
//   • „DAT" se numără pe generic, oricare produs a ieșit; restul se întoarce.
//   • PREȚUL SE FIXEAZĂ LA IEȘIRE: costul comenzii de producție e al loturilor
//     scoase, fiecare cu prețul lui.
//   • PÂNĂ ATUNCI, costul din rețetă ia prețul lotului care urmează pe FIFO.
//   • STOCUL materiei generice e al produselor care îi țin locul.
//   • CE SĂ CEARĂ PRODUCȚIA: consumul de data trecută, din oricare membru, e
//     consumul genericului; membrii nu apar ca „folosit, dar nu e în rețetă".
//
// Pe PostgreSQL real (port 5433), prin psql.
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
for (const m of ["depozit-livrari", "ct-park", "produse"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const MG = require(path.join(RAD, "lib", "materie-generica.js"));
const DP = require(path.join(RAD, "lib", "de-dat-productie.js"));
const CL = require(path.join(RAD, "lib", "cost-loturi.js"));
const FC = require(path.join(RAD, "lib", "furnizor-comanda.js"));
const COST = require(path.join(RAD, "lib", "cost.js"));
const NS = require(path.join(RAD, "lib", "necesar-sugerat.js"));
const ADMIN = { id: 99601, nume: "Mg Admin", rol: "admin" };
const DEP = { id: 99602, nume: "Mg Depozit", rol: "depozit" };
const F1 = 99611, F2 = 99612, CLIENT = 99613;
const GEN = 99621, M1 = 99622, M2 = 99623, ALT = 99624, FIN = 99625, BUC = 99626, GEN2 = 99627;
const CPG = 99641, CPG2 = 99642;
const PRODUSE = [GEN, M1, M2, ALT, FIN, BUC, GEN2];
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'MGT-%' OR cod LIKE 'RT-MGT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id IN (${CPG}, ${CPG2})`);
  q(`DELETE FROM comenzi_productie WHERE id IN (${CPG}, ${CPG2})`);
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM produse WHERE id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM parteneri WHERE id IN (${F1}, ${F2}, ${CLIENT})`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${DEP.id})`);
}
const pal = (cod, produs, c, zi, pret, furnizor) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, furnizor_id, categorie) VALUES ('${cod}', ${produs}, ${c}, ${c}, 'kg', '${zi}', 'LOT-${cod}', ${pret}, ${furnizor}, 'materie primă') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, lot, pret_unitar, pret_sursa) VALUES (${id}, ${produs}, ${c}, 'kg', 'LOT-${cod}', ${pret}, 'scris la intrare')`);
  return id;
};
const col = (id, c) => unul(`SELECT ${c} FROM produse WHERE id = ${id}`);

(async () => {
  curata();
  for (const u of [ADMIN, DEP]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'mg${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${F1}, 'Mg Exxon SRL', 'furnizor', 'RO99611'), (${F2}, 'Mg Sabic SRL', 'furnizor', 'RO99612'), (${CLIENT}, 'Mg Client SRL', 'client', 'RO99613')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES
      (${GEN}, 'MG-GEN', 'Mg Granulă LDPE MFI 2', 'kg'), (${M1}, 'MG-M1', 'Mg LDPE LD105BR Exxon', 'kg'), (${M2}, 'MG-M2', 'Mg LDPE 2102 Sabic', 'kg'),
      (${ALT}, 'MG-ALT', 'Mg LLDPE altă granulă', 'kg'), (${FIN}, 'MG-FIN', 'Mg sac 80 l', 'buc'), (${BUC}, 'MG-BUC', 'Mg tub carton', 'buc'), (${GEN2}, 'MG-GEN2', 'Mg Granulă HDPE', 'kg')`);
  let r;

  console.log("\n── Cine poate fi generic și cine îi ține locul ─────────────");
  const g = { id: 1, denumire: "G", e_generic: 1, generic_id: null, unitate_masura: "kg" };
  const m = { id: 2, denumire: "M", e_generic: 0, generic_id: null, unitate_masura: "KG." };
  egal("regula, fără bază: merge; nu el însuși; nu nemarcat; nu alt generic; nu altă unitate; nu de două ori; nu luat de altul",
    [MG.verifica(g, m).ok, !!MG.verifica(g, g).eroare, !!MG.verifica(Object.assign({}, g, { e_generic: 0 }), m).eroare, !!MG.verifica(g, Object.assign({}, m, { e_generic: 1 })).eroare,
      !!MG.verifica(g, m, true).eroare, !!MG.verifica(g, Object.assign({}, m, { unitate_masura: "buc" })).eroare, !!MG.verifica(g, Object.assign({}, m, { generic_id: 1 })).eroare, !!MG.verifica(g, Object.assign({}, m, { generic_id: 7 })).eroare],
    [true, true, true, true, true, true, true, true]);
  const P2 = pal("MGT-S2", M2, 200, "2026-10-01", 5, F2); // cel mai vechi, de la alt producător
  const P1 = pal("MGT-E1", M1, 300, "2026-11-01", 6, F1);
  r = await cer("post", `/produse/${M1}/generic`, ADMIN, { body: { e_generic: "1" } });
  bine("produsul cu marfă pe stoc nu devine generic", /generic_eroare=/.test(unde(r)) && Number(col(M1, "e_generic")) === 0, unde(r));
  r = await cer("post", `/produse/${GEN}/generic/membru`, ADMIN, { body: { membru_id: String(M1) } });
  bine("la un produs nemarcat nu se adaugă membri", /generic_eroare=/.test(unde(r)) && col(M1, "generic_id") === null);
  r = await cer("post", `/produse/${GEN}/generic`, ADMIN, { body: { e_generic: "1" } });
  bine("produsul fără stoc devine materie generică", /generic_ok=/.test(unde(r)) && Number(col(GEN, "e_generic")) === 1, unde(r));
  await cer("post", `/produse/${GEN2}/generic`, ADMIN, { body: { e_generic: "1" } });
  r = await cer("post", `/produse/${GEN}/generic/membru`, ADMIN, { body: { membru_id: String(M1) } });
  bine("un produs concret îi ține locul", /generic_ok=/.test(unde(r)) && Number(col(M1, "generic_id")) === GEN, unde(r));
  r = await cer("post", `/produse/${M2}/generic/apartine`, ADMIN, { body: { generic_id: String(GEN) } });
  bine("…și se poate lega și de pe fișa produsului concret", /generic_ok=/.test(unde(r)) && Number(col(M2, "generic_id")) === GEN, unde(r));
  r = await cer("post", `/produse/${GEN}/generic/membru`, ADMIN, { body: { membru_id: String(M1) } });
  bine("același produs nu intră de două ori", /generic_eroare=/.test(unde(r)));
  r = await cer("post", `/produse/${GEN2}/generic/membru`, ADMIN, { body: { membru_id: String(M1) } });
  bine("produsul care ține locul unui generic nu-l ține și pe al altuia", /generic_eroare=/.test(unde(r)) && Number(col(M1, "generic_id")) === GEN);
  r = await cer("post", `/produse/${GEN}/generic/membru`, ADMIN, { body: { membru_id: String(BUC) } });
  bine("altă unitate (buc față de kg): refuz", /generic_eroare=/.test(unde(r)) && col(BUC, "generic_id") === null, unde(r));
  r = await cer("post", `/produse/${GEN}/generic/membru`, ADMIN, { body: { membru_id: String(GEN2) } });
  bine("un generic nu ține locul altui generic", /generic_eroare=/.test(unde(r)) && col(GEN2, "generic_id") === null);
  r = await cer("post", `/produse/${M1}/generic`, ADMIN, { body: { e_generic: "1" } });
  bine("un membru nu devine generic", /generic_eroare=/.test(unde(r)) && Number(col(M1, "e_generic")) === 0);
  r = await cer("post", `/produse/${GEN}/generic`, ADMIN, { body: { e_generic: "0" } });
  bine("genericul cu membri nu se demarchează", /generic_eroare=/.test(unde(r)) && Number(col(GEN, "e_generic")) === 1);
  egal("harta: genericul → membrii lui", [...(await MG.harta()).get(GEN)].sort(), [M1, M2]);
  egal("desfăcut: genericul cu membrii, produsul obișnuit singur", [(await MG.desfa([GEN, ALT])).get(GEN).slice().sort(), (await MG.desfa([GEN, ALT])).get(ALT)], [[GEN, M1, M2], [ALT]]);

  console.log("\n── Fișa produsului ─────────────────────────────────────────");
  r = await cer("get", `/produse/${GEN}`, ADMIN, { query: {} });
  bine("fișa genericului arată produsele care îi țin locul, cu stocul lor", r.cod === 200 && r.corp.includes("data-generic-da") && r.corp.includes("Mg LDPE LD105BR Exxon") && r.corp.includes("Mg LDPE 2102 Sabic") && /300 kg/.test(r.corp) && /200 kg/.test(r.corp), r.cod);
  r = await cer("get", `/produse/${M1}`, ADMIN, { query: {} });
  bine("fișa membrului spune ce generic ține", r.cod === 200 && r.corp.includes("data-generic-membru") && r.corp.includes("Mg Granulă LDPE MFI 2"), r.cod);
  r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("în lista de componente, genericele sunt primele și marcate", r.cod === 200 && /<option value="99621">GENERIC · MG-GEN - Mg Granulă LDPE MFI 2 \(FIFO, orice producător\)<\/option>/.test(r.corp) && r.corp.indexOf('value="' + GEN + '">GENERIC') < r.corp.indexOf('value="' + ALT + '"'), r.cod);

  console.log("\n── Stocul și costul din rețetă, înainte să iasă marfa ──────");
  const st = await FC.stoculMateriei(GEN);
  egal("stocul genericului e al membrilor: 500 kg pe 2 paleți, de la ambii producători", [st.cantitate, st.paleti, st.generica, st.furnizori.split(", ").sort()], [500, 2, true, ["Mg Exxon SRL", "Mg Sabic SRL"]]);
  egal("produsul obișnuit: neschimbat", [(await FC.stoculMateriei(M1)).cantitate, (await FC.stoculMateriei(M1)).generica], [300, false]);
  egal("lotul care urmează pe FIFO, fără bază: cel mai vechi de pe stoc; fără stoc, ultima intrare",
    [MG.urmatorulLot([2, 3], [{ produs_id: 2, cantitate: 5, pret_unitar: 6, cod: "N", data_intrare: "2026-11-01" }, { produs_id: 3, cantitate: 5, pret_unitar: 5, cod: "V", data_intrare: "2026-10-01" }, { produs_id: 9, cantitate: 5, pret_unitar: 1, cod: "X", data_intrare: "2026-01-01" }]).cod,
      MG.urmatorulLot([2, 3], [{ produs_id: 2, cantitate: 0, pret_unitar: 6, cod: "N", data_intrare: "2026-11-01", data_iesire: "2026-11-05" }, { produs_id: 3, cantitate: 0, pret_unitar: 5, cod: "V", data_intrare: "2026-10-01", data_iesire: "2026-10-05" }]).cod,
      MG.urmatorulLot([2, 3], [])],
    ["V", "N", null]);
  q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${FIN}, ${GEN}, 0.02)`);
  await COST.recalculeazaRetete();
  egal("prețul de intrare al genericului: al lotului care urmează pe FIFO (5 lei, paletul Sabic)", [Number(col(GEN, "pret_intrare")), /MGT-S2/.test(col(GEN, "pret_intrare_sursa") || "")], [5, true]);
  egal("costul din rețetă al sacului: 0,02 kg × 5 = 0,10 lei", Math.round(Number(col(FIN, "cost_reteta")) * 10000) / 10000, 0.1);
  egal("membrii își păstrează prețul lor", [Number(col(M1, "pret_intrare")), Number(col(M2, "pret_intrare"))], [6, 5]);

  console.log("\n── Depozitul: o singură coadă FIFO, de la orice producător ──");
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, produs_id, status, trimisa_productie_la, materie_produs_id, materie_cantitate) VALUES (${CPG}, 'MG-CP1', 'Mg sac 80 l', '1000', 'buc', ${CLIENT}, ${FIN}, 'in_productie', '2026-12-16 08:00:00', ${GEN}, '350 kg')`);
  let x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CPG);
  egal("materia e generică: cerut 350, dat 0, paleții ambilor producători, cel mai vechi întâi", [x.materii[0].generica, x.materii[0].ramas, x.materii[0].dat, x.materii[0].paleti.map((p) => p.cod), x.materii[0].peStoc], [true, 350, 0, ["MGT-S2", "MGT-E1"], 500]);
  egal("recomandarea: paletul Sabic (200) nu ajunge, se ia și cel Exxon (300)", [x.materii[0].recomandare.paleti.map((p) => p.cod), x.materii[0].recomandare.total], [["MGT-S2", "MGT-E1"], 500]);
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("pagina: materia e marcată generică, iar sub fiecare palet scrie produsul și producătorul", r.corp.includes("data-materie-generica") && /data-palet-generic[^>]*>Mg LDPE 2102 Sabic · Mg Sabic SRL</.test(r.corp) && /data-palet-generic[^>]*>Mg LDPE LD105BR Exxon · Mg Exxon SRL</.test(r.corp), r.cod);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", DEP, { body: { comanda_productie_id: String(CPG) } });
  const scosi = q(`SELECT p.cod, p.data_iesire FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE i.comanda_productie_id = ${CPG} ORDER BY p.cod`);
  egal("o apăsare scoate paleții cei mai vechi, din produse diferite, legați de comandă", [scosi.map((p) => p.cod), scosi.every((p) => p.data_iesire), /ok=/.test(unde(r))], [["MGT-E1", "MGT-S2"], true, true]);
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CPG);
  egal("„dat” se numără pe generic: 500 din două produse, nimic de dat", [x.materii[0].dat, x.materii[0].ramas, x.deDat], [500, 0, false]);

  console.log("\n── Prețul se fixează la ieșire, de pe lotul scos ───────────");
  let cost = await CL.productie(CPG);
  egal("costul comenzii: 200 kg × 5 + 300 kg × 6 = 2.800 lei", [cost.materie, cost.loturi.map((l) => [l.palet, l.pret, l.furnizor]).sort()], [2800, [["MGT-E1", 6, "Mg Exxon SRL"], ["MGT-S2", 5, "Mg Sabic SRL"]]]);
  const iesE = Number(unul(`SELECT id FROM ct_iesiri WHERE palet_id = ${P1}`));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(iesE), cantitate: "150" } });
  const rt = q(`SELECT cod, produs_id, pret_unitar FROM ct_paleti WHERE neconform_din_iesire = ${iesE}`)[0];
  bine("restul se întoarce pe produsul din care a ieșit, la prețul lui", /ok=/.test(unde(r)) && rt && Number(rt.produs_id) === M1 && Number(rt.pret_unitar) === 6, JSON.stringify(rt || null));
  cost = await CL.productie(CPG);
  egal("costul scade cu ce s-a întors: 2.800 − 150 × 6 = 1.900 lei", cost.materie, 1900);
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CPG);
  egal("pe comandă rămân date 350 kg, cât s-a cerut", [x.materii[0].dat, x.materii[0].ramas], [350, 0]);
  await COST.recalculeazaRetete();
  egal("după ieșire, următorul lot pe FIFO e restul întors (6 lei): rețeta îl urmează", [Number(col(GEN, "pret_intrare")), Math.round(Number(col(FIN, "cost_reteta")) * 10000) / 10000], [6, 0.12]);

  console.log("\n── Ce să ceară producția data viitoare ─────────────────────");
  q(`UPDATE comenzi_productie SET status = 'finalizata' WHERE id = ${CPG}`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, produs_id, status) VALUES (${CPG2}, 'MG-CP2', 'Mg sac 80 l', '2000', 'buc', ${CLIENT}, ${FIN}, 'noua')`);
  const cp2 = q(`SELECT * FROM comenzi_productie WHERE id = ${CPG2}`)[0];
  const sug = await NS.pentru(cp2);
  egal("propunerea e pe generic, din consumul de data trecută al membrilor: 350 kg la 1.000 buc → 700 la 2.000, plus 10% = 770", sug.map((s) => [s.produs_id, s.sugerat, s.sursa, s.in_reteta]), [[GEN, 770, "istoric", true]]);
  bine("membrii nu apar ca „folosit, dar nu e în rețetă”", !sug.some((s) => s.produs_id === M1 || s.produs_id === M2));

  console.log("\n── Scoaterea unui membru ───────────────────────────────────");
  r = await cer("post", `/produse/${GEN}/generic/membru/${M2}/scoate`, ADMIN, { body: {} });
  bine("produsul scos nu mai ține locul genericului", /generic_ok=/.test(unde(r)) && col(M2, "generic_id") === null);
  egal("…și stocul lui nu mai e al genericului", (await FC.stoculMateriei(GEN)).cantitate, 150);
  r = await cer("post", `/produse/${GEN}/generic/membru/${M2}/scoate`, ADMIN, { body: {} });
  bine("a doua oară: nu mai e trecut", /generic_eroare=/.test(unde(r)));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
