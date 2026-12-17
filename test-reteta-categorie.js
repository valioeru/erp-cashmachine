"use strict";
// RÂNDUL DE REȚETĂ PUS PE O CATEGORIE DE MATERII (lib/materie-generica.js, lib/necesar-sugerat.js).
//
// CE A CERUT VALI, 17.12.2026 (varianta a treia): „Tu trebuie să dai categorii definite de noi, băgăm în ele
// diverse materii prime care pot fi interschimbabile, iar la rețetă aleg ce e în stoc sau ce aleg eu dacă sunt
// mai multe."
//
// CE APĂRĂ:
//   • în rețetă se alege o categorie definită, cu materii în ea; rândul o ține minte;
//   • pe comanda de producție, rândul arată materiile categoriei: una singură pe stoc → e propusă ea;
//     mai multe pe stoc → alege omul, iar „Cere tot" sare rândul și o spune; niciuna pe stoc → tot omul alege;
//   • depozitul dă materia aleasă, nu „orice din categorie";
//   • costul din rețetă ia cel mai vechi palet din categorie și se recalculează când intră marfă.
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
for (const m of ["depozit-livrari", "ct-park", "produse", "retete", "productie"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const CM = require(path.join(RAD, "lib", "categorii-materii.js"));
const NS = require(path.join(RAD, "lib", "necesar-sugerat.js"));
const DP = require(path.join(RAD, "lib", "de-dat-productie.js"));
const FC = require(path.join(RAD, "lib", "furnizor-comanda.js"));
const COST = require(path.join(RAD, "lib", "cost.js"));
const ADMIN = { id: 99701, nume: "Rc Admin", rol: "admin" };
const F1 = 99711, F2 = 99712, CLIENT = 99713;
const A1 = 99721, A2 = 99722, B = 99723, FIN = 99724, A3 = 99725;
const CP = 99741;
const PRODUSE = [A1, A2, B, FIN, A3];
const CAT = "Rctest Granulă LDPE MFI 2";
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
  q(`DELETE FROM categorii_materii_prime WHERE nume LIKE 'Rctest%'`);
  q(`DELETE FROM parteneri WHERE id IN (${F1}, ${F2}, ${CLIENT})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const pal = (cod, produs, c, zi, pret, furnizor) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, furnizor_id, categorie) VALUES ('${cod}', ${produs}, ${c}, ${c}, 'kg', '${zi}', 'LOT-${cod}', ${pret}, ${furnizor}, 'materie primă') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um, lot, pret_unitar, pret_sursa) VALUES (${id}, ${produs}, ${c}, 'kg', 'LOT-${cod}', ${pret}, 'scris la intrare')`);
  return id;
};
const scoatePal = (cod) => { q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod = '${cod}')`); q(`DELETE FROM ct_paleti WHERE cod = '${cod}'`); };
const colP = (id, c) => unul(`SELECT ${c} FROM produse WHERE id = ${id}`);
const randuri = (p) => q(`SELECT componenta_id, cantitate, categorie FROM retete_componente WHERE produs_id = ${p} ORDER BY id`).map((x) => [Number(x.componenta_id), Number(x.cantitate), x.categorie]);

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, 'Rc Admin', 'rc@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${F1}, 'Rc Exxon SRL', 'furnizor', 'RO99711'), (${F2}, 'Rc Sabic SRL', 'furnizor', 'RO99712'), (${CLIENT}, 'Rc Client SRL', 'client', 'RO99713')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, gestiune) VALUES
      (${A1}, 'RC-A1', 'Rc LDPE LD105BR Exxon', 'kg', 'Materie prima'), (${A2}, 'RC-A2', 'Rc LDPE 2102 Sabic', 'kg', 'Materie prima'), (${A3}, 'RC-A3', 'Rc LDPE Borealis', 'kg', 'Materie prima'),
      (${B}, 'RC-B', 'Rc LLDPE altă granulă', 'kg', 'Materie prima'), (${FIN}, 'RC-FIN', 'Rc sac 80 l', 'buc', NULL)`);
  let r;

  console.log("── Categoria și rețeta ──────────────────────────────────────");
  r = await CM.adauga(CAT, ADMIN);
  r = await CM.pune([A1, A2, A3], CAT, ADMIN);
  egal("categoria făcută de om, cu trei materii", [r.ok, r.puse, (await MG.produseleCategoriei(CAT)).map((m) => Number(m.id)).sort()], [true, 3, [A1, A2, A3]]);
  egal("regula, fără bază: reprezentantul; unități amestecate; prea largă", [MG.verificaCategoria("X", [{ id: 7, unitate_masura: "kg" }, { id: 3, unitate_masura: "kg" }], 0).reprezentant.id, /unități diferite/.test(MG.verificaCategoria("X", [{ id: 1, unitate_masura: "kg" }, { id: 2, unitate_masura: "buc" }], 0).eroare), /prea largă/.test(MG.verificaCategoria("X", Array.from({ length: MG.MAX_CATEGORIE + 1 }, (_, i) => ({ id: i + 1, unitate_masura: "kg" })), 0).eroare)], [3, true, true]);
  {
    // Categoriile se văd și se schimbă și de pe fișa produsului (Vali, 17.12.2026).
    let rp = await cer("get", `/produse/${B}`, ADMIN, { query: {} });
    bine("fișa unei materii fără categorie: caseta „Categoria de materie primă”, cu categoriile făcute în listă", rp.cod === 200 && /id="categorie-materie"/.test(rp.corp) && /data-categorie-materie=""/.test(rp.corp) && rp.corp.includes(`>${CAT} (3)</option>`) && rp.corp.includes("în nicio categorie"));
    rp = await cer("post", `/produse/${B}/categorie-materie`, ADMIN, { body: { categorie: CAT } });
    egal("pusă în categorie de pe fișă", [colP(B, "categorie_materie"), /catm_ok=/.test(unde(rp))], [CAT, true]);
    rp = await cer("get", `/produse/${B}`, ADMIN, { query: {} });
    bine("…fișa arată categoria ei și butonul de scos", rp.corp.includes(`Acum: <strong>${CAT}</strong>`) && rp.corp.includes("Scoate din categorie"));
    rp = await cer("post", `/produse/${B}/categorie-materie`, ADMIN, { body: { scoate: "1" } });
    egal("scoasă din categorie de pe fișă", [colP(B, "categorie_materie") || null, /catm_ok=/.test(unde(rp))], [null, true]);
    rp = await cer("post", `/produse/${B}/categorie-materie`, ADMIN, { body: { categorie: "Nu există" } });
    bine("o categorie care nu e făcută e refuzată, cu mesaj", /catm_eroare=/.test(unde(rp)) && !(colP(B, "categorie_materie") || ""));
  }
  r = await cer("post", `/productie/retete/${FIN}/adauga`, ADMIN, { body: { componenta_id: "cat:" + CAT, cantitate: "0,025" } });
  egal("categoria pusă în rețetă din pagina rețetei", randuri(FIN), [[A1, 0.025, CAT]]);
  r = await cer("get", `/productie/retete/${FIN}`, ADMIN, { query: {} });
  bine("pagina rețetei: rândul e o categorie, cu materiile ei, și spune că materia se alege la producție", r.cod === 200 && r.corp.includes("data-componenta-categorie") && r.corp.includes("Rc LDPE 2102 Sabic") && r.corp.includes("materia se alege la producție") && r.corp.includes("data-optiune-categorie"), r.cod);
  egal("depozitul nu mai dă singur „orice din categorie”: un produs rămâne el însuși", [(await MG.desfa([A1])).get(A1), (await FC.stoculMateriei(A1)).generica], [[A1], false]);

  console.log("\n── Pe comanda de producție: ce e pe stoc, sau alegi tu ──────");
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, produs_id, status) VALUES (${CP}, 'RC-CP1', 'Rc sac 80 l', '1000', 'buc', ${CLIENT}, ${FIN}, 'in_productie')`);
  const cp = () => q(`SELECT * FROM comenzi_productie WHERE id = ${CP}`)[0];
  let s = (await NS.pentru(cp())).find((x) => x.categorie === CAT);
  egal("nimic pe stoc: rândul arată cele trei materii și cere alegerea omului", [s.variante.length, s.deAles, s.motivAles], [3, true, "nicio materie din categorie nu e pe stoc"]);
  pal("RCT-S2", A2, 200, "2026-10-01", 5, F2);
  s = (await NS.pentru(cp())).find((x) => x.categorie === CAT);
  egal("o singură materie pe stoc: e propusă ea, cu cantitatea din rețetă (0,025 × 1000 + 10%)", [s.produs_id, s.deAles, s.sugerat, s.variante[0].produs_id], [A2, false, 27.5, A2]);
  pal("RCT-E1", A1, 300, "2026-11-01", 6, F1);
  s = (await NS.pentru(cp())).find((x) => x.categorie === CAT);
  egal("două pe stoc: alege omul; în listă întâi cele de pe stoc, cea mai veche marfă prima, apoi cea fără stoc", [s.deAles, s.motivAles, s.variante.map((v) => v.produs_id), s.produs_id], [true, "2 materii din categorie sunt pe stoc", [A2, A1, A3], A2]);
  r = await cer("get", `/productie/${CP}`, ADMIN, { query: {} });
  bine("pagina comenzii: „Categoria … — alege tu materia”, cu materiile și stocul lor în listă", r.cod === 200 && r.corp.includes("data-materie-din-categorie") && r.corp.includes("data-de-ales") && /Rc LDPE 2102 Sabic[^<]*pe stoc 200/.test(r.corp) && /Rc LDPE Borealis[^<]*nu e pe stoc/.test(r.corp), r.cod);
  let rt = await NS.cereTot(CP, ADMIN);
  egal("„Cere tot” nu alege în locul omului: sare rândul și spune categoria", [rt.adaugate, rt.deAles], [0, [CAT]]);
  r = await cer("post", `/productie/${CP}/materie`, ADMIN, { body: { materie_produs_id: String(A1), cantitate: "27,5 kg", inapoi: `/productie/${CP}` } });
  const puse = (await FC.materiileComenzii(cp())).map((m) => Number(m.produs_id));
  egal("omul alege materia mai nouă (Exxon): pe comandă e exact ea", puse, [A1]);
  egal("…iar rândul categoriei nu mai e propus", (await NS.pentru(cp())).filter((x) => x.categorie === CAT && !(x.grup || []).some((id) => puse.includes(id))).length, 0);
  q(`UPDATE comenzi_productie SET trimisa_productie_la = '2026-12-16 08:00:00' WHERE id = ${CP}`);
  const x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP);
  egal("depozitul vede doar paleții materiei alese, nu și pe ai celeilalte din categorie", [x.materii[0].generica, x.materii[0].paleti.map((p) => p.cod)], [false, ["RCT-E1"]]);

  console.log("\n── Costul din rețetă ────────────────────────────────────────");
  await COST.recalculeazaRetete();
  egal("prețul fiecărei materii e FIFO pe paleții ei", [Number(colP(A1, "pret_intrare")), Number(colP(A2, "pret_intrare"))], [6, 5]);
  egal("costul rețetei pe categorie: 0,025 kg × 5 lei (cel mai vechi palet din categorie)", Math.round(Number(colP(FIN, "cost_reteta")) * 1e6) / 1e6, 0.125);
  const det = await COST.detaliuReteta(FIN);
  bine("pagina rețetei spune de unde e prețul: categoria, FIFO, paletul", det.linii.length === 1 && det.linii[0].cost_unitar === 5 && /FIFO: paletul RCT-S2/.test(det.linii[0].temei), JSON.stringify(det.linii));
  q(`UPDATE produse SET cost_reteta_la = '2000-01-01 00:00:00' WHERE id = ${FIN}`);
  let rr = await COST.recalculeazaRetete();
  egal("recalcularea care nu schimbă nimic nu rescrie costul", colP(FIN, "cost_reteta_la"), "2000-01-01 00:00:00");
  pal("RCT-V0", A3, 50, "2026-09-01", 9, F1);
  rr = await COST.recalculeazaRetete();
  egal("marfă nouă în depozit, și mai veche: costul se mișcă (0,025 × 9)", [Math.round(Number(colP(FIN, "cost_reteta")) * 1e6) / 1e6, colP(FIN, "cost_reteta_la") !== "2000-01-01 00:00:00", rr.schimbate >= 1], [0.225, true, true]);
  bine("recalcularea se poate cere din afară (server.js o cere după fiecare modificare)", typeof COST.cere === "function" && typeof COST.porneste === "function");
  scoatePal("RCT-V0");

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
