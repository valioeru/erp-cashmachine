"use strict";
// GENERICUL DIN REȚETĂ E O CATEGORIE DE PRODUSE (lib/materie-generica.js).
//
// CE A CERUT VALI, 17.12.2026, după ce a văzut prima variantă (produs generic):
//   „Componenta să fie generică, nu produsul. Generic la rețete."
//   și a ales: „După categoria produsului".
//
// CE APĂRĂ:
//   • în rețetă se alege o CATEGORIE în loc de un produs; rândul o ține minte;
//   • categoria prea largă sau cu unități amestecate e refuzată, cu motivul;
//   • din clipa aceea, oricare produs din categorie cerut în producție se dă
//     FIFO din paleții tuturor produselor ei, oricare ar fi producătorul;
//   • costul e al loturilor scoase (prețul se fixează la ieșire);
//   • rândul scos din rețetă: categoria nu mai e interschimbabilă;
//   • nu se mai face niciun „produs generic" din paginile ERP-ului.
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
for (const m of ["depozit-livrari", "ct-park", "produse", "retete"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const ADMIN = { id: 99701, nume: "Rc Admin", rol: "admin" };
const DEP = { id: 99702, nume: "Rc Depozit", rol: "depozit" };
const F1 = 99711, F2 = 99712, CLIENT = 99713;
const A1 = 99721, A2 = 99722, B = 99723, FIN = 99724, U = 99725, V = 99726, FIN2 = 99727;
const CP = 99741;
const PRODUSE = [A1, A2, B, FIN, U, V, FIN2];
const CAT = "Rc Granulă LDPE MFI 2";
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'RCT-%' OR cod LIKE 'RT-RCT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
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
const randuri = (p) => q(`SELECT componenta_id, cantitate, categorie FROM retete_componente WHERE produs_id = ${p} ORDER BY id`).map((x) => [Number(x.componenta_id), Number(x.cantitate), x.categorie]);

(async () => {
  curata();
  for (const u of [ADMIN, DEP]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'rc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${F1}, 'Rc Exxon SRL', 'furnizor', 'RO99711'), (${F2}, 'Rc Sabic SRL', 'furnizor', 'RO99712'), (${CLIENT}, 'Rc Client SRL', 'client', 'RO99713')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, categorie) VALUES
      (${A1}, 'RC-A1', 'Rc LDPE LD105BR Exxon', 'kg', '${CAT}'), (${A2}, 'RC-A2', 'Rc LDPE 2102 Sabic', 'kg', '  rc granulă ldpe mfi 2 '),
      (${B}, 'RC-B', 'Rc LLDPE altă granulă', 'kg', 'Rc alta'), (${FIN}, 'RC-FIN', 'Rc sac 80 l', 'buc', NULL), (${FIN2}, 'RC-FIN2', 'Rc sac 120 l', 'buc', NULL),
      (${U}, 'RC-U', 'Rc tub', 'buc', 'Rc amestec'), (${V}, 'RC-V', 'Rc praf', 'kg', 'Rc amestec')`);
  let r;

  console.log("── Regula, fără bază ────────────────────────────────────────");
  const kg = (id) => ({ id, denumire: "P" + id, unitate_masura: "kg" });
  egal("merge: reprezentantul e produsul cu cel mai mic id; rețeta proprie nu se numără", [MG.verificaCategoria("X", [kg(7), kg(3), kg(5)], 3).reprezentant.id, MG.verificaCategoria("X", [kg(7), kg(3)], 0).reprezentant.id], [5, 3]);
  bine("categorie goală", /niciun produs/.test(MG.verificaCategoria("X", [], 0).eroare));
  bine("unități amestecate", /unități diferite/.test(MG.verificaCategoria("X", [kg(1), { id: 2, denumire: "B", unitate_masura: "buc" }], 0).eroare));
  bine("categorie prea largă", /prea largă/.test(MG.verificaCategoria("X", Array.from({ length: MG.MAX_CATEGORIE + 1 }, (_, i) => kg(i + 1)), 0).eroare));

  console.log("\n── În rețetă se alege categoria ─────────────────────────────");
  r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("fișa produsului: categoriile sunt primele în lista de componente", r.cod === 200 && r.corp.includes(`value="cat:${CAT}" data-optiune-categorie>CATEGORIE · ${CAT} — orice produs din ea, FIFO (2 produse)`) && r.corp.indexOf("data-optiune-categorie") < r.corp.indexOf(`<option value="${B}">`), r.cod);
  bine("…și nu mai e caseta „Materie generică” (genericul nu mai e un produs)", !r.corp.includes('id="generic"') && !r.corp.includes("data-generic-marcheaza"));
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:Rc amestec", cantitate: "1" } });
  bine("categoria cu unități amestecate e refuzată, cu motivul", /categorie_eroare=/.test(unde(r)) && /unit/.test(decodeURIComponent(unde(r))) && randuri(FIN).length === 0, unde(r));
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:" + CAT, cantitate: "0,02" } });
  egal("categoria aleasă: un rând, cu categoria scrisă pe el", [/categorie_ok=/.test(unde(r)), randuri(FIN)], [true, [[A1, 0.02, CAT]]]);
  r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("fișa arată rândul ca pe o categorie, cu produsele ei", r.corp.includes("data-componenta-categorie") && r.corp.includes("Rc LDPE LD105BR Exxon") && r.corp.includes("Rc LDPE 2102 Sabic"), r.cod);
  r = await cer("get", `/productie/retete/${FIN}`, ADMIN, { query: {} });
  bine("pagina rețetei la fel, și are categoriile în listă", r.cod === 200 && r.corp.includes("data-componenta-categorie") && r.corp.includes("data-optiune-categorie") && r.corp.includes("data-ajutor-categorie"), r.cod);
  r = await cer("post", `/productie/retete/${FIN2}/adauga`, ADMIN, { body: { componenta_id: "cat:" + CAT, cantitate: "0.03" } });
  egal("și din pagina rețetei se pune categoria", randuri(FIN2), [[A1, 0.03, CAT]]);
  r = await cer("post", `/productie/retete/${FIN2}/adauga`, ADMIN, { body: { componenta_id: "cat:Rc amestec", cantitate: "1" } });
  bine("…iar refuzul se vede acolo", /eroare=/.test(unde(r)) && randuri(FIN2).length === 1, unde(r));
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:" + CAT, cantitate: "0,025" } });
  egal("pusă a doua oară: același rând, cantitatea nouă", randuri(FIN), [[A1, 0.025, CAT]]);

  console.log("\n── Depozitul: orice produs din categorie, FIFO ──────────────");
  egal("produsele categoriei se țin locul unul altuia; cel din altă categorie rămâne singur", [(await MG.desfa([A1])).get(A1), (await MG.desfa([A2])).get(A2), (await MG.desfa([B])).get(B)], [[A1, A2], [A2, A1], [B]]);
  pal("RCT-E1", A1, 300, "2026-11-01", 6, F1);
  pal("RCT-S2", A2, 200, "2026-10-01", 5, F2);
  const st = await FC.stoculMateriei(A1);
  egal("stocul materiei: al întregii categorii", [st.cantitate, st.generica], [500, true]);
  // Costul din rețetă: lotul care urmează pe FIFO din toată categoria (Vali, 17.12.2026).
  const COST = require(path.join(RAD, "lib", "cost.js"));
  const colP = (id, c) => unul(`SELECT ${c} FROM produse WHERE id = ${id}`);
  await COST.recalculeazaRetete();
  egal("prețul de intrare al fiecărui produs e FIFO pe paleții lui", [Number(colP(A1, "pret_intrare")), Number(colP(A2, "pret_intrare"))], [6, 5]);
  egal("costul rețetei pe categorie: 0,025 kg × 5 lei (paletul Sabic, cel mai vechi din categorie), nu × 6 al produsului scris pe rând", Math.round(Number(colP(FIN, "cost_reteta")) * 1e6) / 1e6, 0.125);
  const det = await COST.detaliuReteta(FIN);
  bine("pagina rețetei spune de unde e prețul: categoria, FIFO, paletul", det.linii.length === 1 && det.linii[0].cost_unitar === 5 && /FIFO: paletul RCT-S2/.test(det.linii[0].temei), JSON.stringify(det.linii));
  const la1 = colP(FIN, "cost_reteta_la");
  q(`UPDATE produse SET cost_reteta_la = '2000-01-01 00:00:00' WHERE id = ${FIN}`);
  let rr = await COST.recalculeazaRetete();
  egal("recalcularea care nu schimbă nimic nu rescrie costul (data rămâne)", colP(FIN, "cost_reteta_la"), "2000-01-01 00:00:00");
  pal("RCT-V0", A1, 50, "2026-09-01", 9, F1); // intră un palet și mai vechi, la alt preț
  rr = await COST.recalculeazaRetete();
  egal("marfă nouă în depozit: costul rețetei se mișcă la recalculare (0,025 × 9) și data se schimbă", [Math.round(Number(colP(FIN, "cost_reteta")) * 1e6) / 1e6, colP(FIN, "cost_reteta_la") !== "2000-01-01 00:00:00", rr.schimbate >= 1], [0.225, true, true]);
  bine("recalcularea se poate cere din afară (server.js o cere după fiecare modificare)", typeof COST.cere === "function" && typeof COST.porneste === "function");
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod = 'RCT-V0')`); q(`DELETE FROM ct_paleti WHERE cod = 'RCT-V0'`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, produs_id, status, trimisa_productie_la, materie_produs_id, materie_cantitate) VALUES (${CP}, 'RC-CP1', 'Rc sac 80 l', '1000', 'buc', ${CLIENT}, ${FIN}, 'in_productie', '2026-12-16 08:00:00', ${A1}, '350 kg')`);
  let x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP);
  egal("la „De dat în producție”: cel mai vechi palet întâi, deși e de la alt producător", [x.materii[0].generica, x.materii[0].paleti.map((p) => p.cod), x.materii[0].peStoc], [true, ["RCT-S2", "RCT-E1"], 500]);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", DEP, { body: { comanda_productie_id: String(CP) } });
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP);
  egal("o apăsare scoate FIFO din ambele produse; „dat” se numără pe toată categoria", [/ok=/.test(unde(r)), x.materii[0].dat, x.materii[0].ramas], [true, 500, 0]);
  const cost = await CL.productie(CP);
  egal("prețul se fixează la ieșire: 200 × 5 + 300 × 6 = 2.800 lei", [cost.materie, cost.loturi.map((l) => [l.palet, l.pret]).sort()], [2800, [["RCT-E1", 6], ["RCT-S2", 5]]]);

  console.log("\n── Rândul scos ──────────────────────────────────────────────");
  q(`DELETE FROM retete_componente WHERE produs_id IN (${FIN}, ${FIN2})`);
  egal("fără nicio rețetă care să ceară categoria, produsele ei nu se mai înlocuiesc", (await MG.desfa([A1])).get(A1), [A1]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
