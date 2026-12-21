"use strict";
// Depozit: de dat în producție, întoarce restul; mesaj pop-up de la admin (Vali, 10.12.2026).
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
for (const m of ["depozit-livrari", "ct-park", "anunturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const DP = require(path.join(RAD, "lib", "de-dat-productie.js"));
const CL = require(path.join(RAD, "lib", "cost-loturi.js"));
const ADMIN = { id: 99801, nume: "Dp Admin", rol: "admin" };
const DEP = { id: 99802, nume: "Dp Depozit", rol: "depozit" };
const COLEG = { id: 99803, nume: "Dp Coleg", rol: "vanzari" };
const PCL = 99811, MP = 99821, CP1 = 99841;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'DPT-%' OR cod LIKE 'RT-DPT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM cereri_materie_prima WHERE produs_id = ${MP}`);
  q(`DELETE FROM comenzi_productie WHERE id IN (${CP1}, 99842)`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${DEP.id},${COLEG.id})`);
  q(`DELETE FROM produse WHERE id = ${MP}`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${DEP.id},${COLEG.id})`);
}
const pal = (cod, c, zi) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar) VALUES ('${cod}', ${MP}, 'Dp granulă', ${c}, ${c}, 'kg', '${zi}', 'LOT-${cod}', 4) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${MP}, 'Dp granulă', ${c}, 'kg', 'LOT-${cod}', 4)`);
  return id;
};

(async () => {
  curata();
  for (const u of [ADMIN, DEP, COLEG]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'dp${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Dp Client SRL', 'client', 'RO99811')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${MP}, 'DP-MP', 'Dp granulă', 'kg')`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, status, trimisa_productie_la, materie_produs_id, materie_cantitate) VALUES (${CP1}, 'DP-CP1', 'Dp pungă', '1000', 'buc', ${PCL}, 'in_productie', '2026-12-09 08:00:00', ${MP}, '350 kg')`);
  const A = pal("DPT-A", 500, "2026-10-01");
  pal("DPT-B", 300, "2026-11-01");
  q(`INSERT INTO cereri_materie_prima (produs_id, cantitate, um, termen_cerut, status, cerut_de, creata_la) VALUES (${MP}, 75, 'kg', '2026-12-12', 'ceruta', 'Dp Producție', '2026-12-10 09:00:00')`);
  let r;

  console.log("\n── Cantitatea cerută ───────────────────────────────────────");
  egal("„350 kg” e o cantitate; „70%” și textul liber nu", [DP.cantitateCeruta("350 kg"), DP.cantitateCeruta("1.250,5kg") === null, DP.cantitateCeruta("70%"), DP.cantitateCeruta("cât e nevoie")], [{ numar: 350, um: "kg" }, true, null, null]);
  let x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP1);
  egal("comanda de producție: cerut 350 kg, dat 0, de dat 350, paleții cei mai vechi întâi", [x.materii[0].cantitate, x.materii[0].dat, x.materii[0].ramas, x.materii[0].paleti.map((p) => p.cod), x.deDat], ["350 kg", 0, 350, ["DPT-A", "DPT-B"], true]);

  console.log("\n── Pagina De livrat ────────────────────────────────────────");
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("secțiunea portocalie „De dat în producție”, cu cantitatea cerută și paleții", r.cod === 200 && r.corp.includes(`data-de-dat-productie="${CP1}"`) && r.corp.includes("DE DAT ÎN PRODUCȚIE") && />350 kg</.test(r.corp) && r.corp.includes(`comanda_productie_id=${CP1}&palet=${A}`), r.cod);
  bine("și cererea de materie primă a producției, cu 75 kg", r.corp.includes("data-cereri-materie") && r.corp.includes("Dp Producție") && /75 kg/.test(r.corp));

  egal("recomandarea pe FIFO: paletul cel mai vechi, întreg, acoperă cei 350 kg", [x.materii[0].recomandare.paleti.map((p) => p.cod), x.materii[0].recomandare.total], [["DPT-A"], 500]);
  bine("pagina spune ce scoate butonul, înainte de apăsare", r.corp.includes("data-scoate-fifo") && r.corp.includes("data-recomandare-fifo") && /Recomandat pe FIFO[^<]*<\/b> DPT-A/.test(r.corp));

  console.log("\n── Dat și întors ───────────────────────────────────────────");
  await cer("post", "/stocuri/ct-park/iesire", DEP, { body: { paleti: [String(A)], destinatie: "productie", comanda_productie_id: String(CP1) } });
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP1);
  egal("s-a dat paletul întreg, 500 kg: dat 500, nimic de dat", [x.materii[0].dat, x.materii[0].ramas, x.deDat], [500, 0, false]);
  const ies = Number(unul(`SELECT id FROM ct_iesiri WHERE palet_id = ${A}`));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", COLEG, { body: { iesire_id: String(ies), cantitate: "150" } });
  bine("restul nu-l întoarce un agent", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ct_paleti WHERE neconform_din_iesire = ${ies}`)) === 0);
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(ies), cantitate: "600" } });
  bine("mai mult decât s-a dat: refuz", /eroare=/.test(unde(r)));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(ies), cantitate: "150" } });
  const rt = q(`SELECT cod, cantitate, lot, pret_unitar, neconform, data_iesire FROM ct_paleti WHERE neconform_din_iesire = ${ies}`)[0];
  bine("150 kg s-au întors pe un palet nou, marfă bună, cu același lot și preț", /ok=/.test(unde(r)) && rt && rt.cod === "RT-DPT-A-1" && Number(rt.cantitate) === 150 && rt.lot === "LOT-DPT-A" && Number(rt.pret_unitar) === 4 && Number(rt.neconform) === 0 && rt.data_iesire === null, unde(r) + JSON.stringify(rt || null));
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP1);
  egal("pe comandă rămân date 350 kg, cât s-a cerut", [x.materii[0].dat, x.materii[0].ramas], [350, 0]);
  egal("costul comenzii de producție: 350 kg × 4 = 1.400 lei", (await CL.productie(CP1)).materie, 1400);
  bine("paletul întors nu apare la neconforme", !(await require(path.join(RAD, "lib", "neconform.js")).lista()).some((p) => p.cod === "RT-DPT-A-1"));

  console.log("\n── O apăsare scoate pe FIFO ────────────────────────────────");
  const CP2 = 99842;
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, partener_id, status, trimisa_productie_la, materie_produs_id, materie_cantitate) VALUES (${CP2}, 'DP-CP2', 'Dp sac', '500', 'buc', ${PCL}, 'in_productie', '2026-12-14 08:00:00', ${MP}, '5 role')`);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", DEP, { body: { comanda_productie_id: String(CP2) } });
  bine("cerut în role, pe palet în kg: nu ghicește, trimite la ales de mână", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ct_iesiri WHERE comanda_productie_id = ${CP2}`)) === 0, unde(r));
  q(`UPDATE comenzi_productie SET materie_cantitate = '400 kg' WHERE id = ${CP2}`);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", COLEG, { body: { comanda_productie_id: String(CP2) } });
  bine("un agent nu scoate marfă", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ct_iesiri WHERE comanda_productie_id = ${CP2}`)) === 0);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", DEP, { body: { comanda_productie_id: String(CP2) } });
  const scosi = q(`SELECT p.cod, p.cantitate, p.data_iesire FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE i.comanda_productie_id = ${CP2} ORDER BY p.cod`);
  egal("400 kg cerute: ies paleții întregi rămași (300 + 150), legați de comandă", [scosi.map((p) => p.cod), scosi.every((p) => p.data_iesire), /ok=/.test(unde(r)) && /etichete=\d/.test(unde(r))], [["DPT-B", "RT-DPT-A-1"], true, true]);
  x = (await DP.lista()).comenzi.find((c) => Number(c.cp.id) === CP2);
  egal("pe comandă: dat 450, nimic de dat, nimic de recomandat", [x.materii[0].dat, x.materii[0].ramas, x.materii[0].recomandare.paleti.length], [450, 0, 0]);
  r = await cer("post", "/depozit/de-livrat/scoate-productie", DEP, { body: { comanda_productie_id: String(CP2) } });
  bine("a doua apăsare nu mai scoate nimic", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ct_iesiri WHERE comanda_productie_id = ${CP2}`)) === 2);

  console.log("\n── Rămas din producție, după ce comanda s-a terminat ───────");
  // Vali, 17.12.2026: „După ce s-a produs și rămâne marfă nu dă să bagi înapoi marfa… înainte mergea."
  // „Întoarce" era doar pe cardul comenzii, iar cardul dispare când producția termină comanda.
  egal("cât comanda e în lucru, ieșirile ei stau pe card, nu în lista de rest", (await DP.deIntors(14, (await DP.lista()).comenzi.map((c) => c.cp.id))).filter((d) => d.productie_id === CP2).length, 0);
  q(`UPDATE comenzi_productie SET status = 'finalizata' WHERE id = ${CP2}`);
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("comanda terminată nu mai are card…", !r.corp.includes(`data-de-dat-productie="${CP2}"`));
  const iesB = Number(unul(`SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE i.comanda_productie_id = ${CP2} AND p.cod = 'DPT-B'`));
  bine("…dar ieșirile ei sunt în „Rămas din producție”, cu „Întoarce”", r.corp.includes("data-rest-productie") && r.corp.includes(`data-intoarce-rest-terminat="${iesB}"`) && /DP-CP2<\/a> <span class="badge gri">terminată<\/span>/.test(r.corp), r.cod);
  let rest = await DP.deIntors(14, (await DP.lista()).comenzi.map((c) => c.cp.id));
  egal("lista: cei doi paleți dați pe comanda terminată, cu cât se mai poate întoarce", rest.filter((d) => d.productie_id === CP2).map((d) => [d.cod, d.ramas, d.terminata]).sort(), [["DPT-B", 300, true], ["RT-DPT-A-1", 150, true]]);
  bine("ieșirile comenzii în lucru rămân pe cardul ei", !rest.some((d) => d.productie_id === CP1) && r.corp.includes(`data-de-dat-productie="${CP1}"`));
  r = await cer("get", "/depozit/de-livrat", COLEG, { query: {} });
  bine("un agent nu vede lista de rest", !r.corp.includes("data-rest-productie"));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", COLEG, { body: { iesire_id: String(iesB), cantitate: "40", inapoi: "rest" } });
  bine("…și nu întoarce nimic", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM ct_paleti WHERE neconform_din_iesire = ${iesB}`)) === 0);
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(iesB), cantitate: "301", inapoi: "rest", rest_zile: "14" } });
  bine("peste cât s-a dat: refuz, înapoi la lista de rest", /eroare=/.test(unde(r)) && /#rest-productie$/.test(unde(r)), unde(r));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(iesB), cantitate: "40", inapoi: "rest", rest_zile: "45" } });
  const rtB = q(`SELECT cod, cantitate, lot, pret_unitar, neconform, data_iesire FROM ct_paleti WHERE neconform_din_iesire = ${iesB}`)[0];
  bine("40 kg se întorc de pe comanda terminată: palet nou, marfă bună, același lot și preț", /ok=/.test(unde(r)) && rtB && rtB.cod === "RT-DPT-B-1" && Number(rtB.cantitate) === 40 && rtB.lot === "LOT-DPT-B" && Number(rtB.pret_unitar) === 4 && Number(rtB.neconform) === 0 && rtB.data_iesire === null, unde(r) + JSON.stringify(rtB || null));
  bine("…și te întorci la lista de rest, cu aceeași fereastră de zile", /rest_zile=45#rest-productie$/.test(unde(r)), unde(r));
  rest = await DP.deIntors(14, []);
  egal("după întoarcere rândul iese din lista de rest (Vali, 21.12.2026)", rest.filter((d) => d.iesire_id === iesB).length, 0);
  bine("…și mesajul o spune", /R%C3%A2ndul%20a%20ie%C8%99it%20din%20list%C4%83/.test(unde(r)), unde(r));
  egal("costul comenzii terminate scade cu ce s-a întors: (150 + 260) × 4 = 1.640 lei", (await CL.productie(CP2)).materie, 1640);
  bine("paletul întors așteaptă raftul în Intrare marfă", (await require(path.join(RAD, "lib", "ct-scaner.js")).faraLoc("toate")).some((p) => p.cod === "RT-DPT-B-1"));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(iesB), cantitate: "260", inapoi: "rest" } });
  bine("întors tot: ieșirea iese din listă", /ok=/.test(unde(r)) && !(await DP.deIntors(14, [])).some((d) => d.iesire_id === iesB));
  // Vali, 18.12.2026: „dacă pun cantitate 0 întoarsă, adică am folosit tot, și dau întoarcere, nu dispare din listă".
  const iesA = Number(unul(`SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE i.comanda_productie_id = ${CP2} AND p.cod = 'RT-DPT-A-1'`));
  bine("ieșirea cealaltă e încă în listă, cu 150 de întors", (await DP.deIntors(14, [])).some((d) => d.iesire_id === iesA && d.ramas === 150));
  const paletiInainte = Number(unul("SELECT COUNT(*) FROM ct_paleti"));
  const costInainte = (await CL.productie(CP2)).materie;
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", COLEG, { body: { iesire_id: String(iesA), cantitate: "0", inapoi: "rest" } });
  bine("un agent nu închide restul cu 0", /eroare=/.test(unde(r)) && (await DP.deIntors(14, [])).some((d) => d.iesire_id === iesA));
  r = await cer("post", "/depozit/de-livrat/intoarce-rest", DEP, { body: { iesire_id: String(iesA), cantitate: "0", inapoi: "rest", rest_zile: "14" } });
  bine("cu 0 (s-a folosit tot): fără eroare, înapoi la lista de rest", /ok=/.test(unde(r)) && /folosit%20tot/.test(unde(r)) && /rest_zile=14#rest-productie$/.test(unde(r)), unde(r));
  bine("…rândul iese din listă", !(await DP.deIntors(14, [])).some((d) => d.iesire_id === iesA) && !(await DP.deIntors(45, [])).some((d) => d.iesire_id === iesA));
  egal("…fără palet nou și fără schimbare de cost", [Number(unul("SELECT COUNT(*) FROM ct_paleti")) - paletiInainte, (await CL.productie(CP2)).materie], [0, costInainte]);
  egal("…cu cine și când a închis", q(`SELECT rest_inchis_de, rest_inchis_la IS NOT NULL AS pus FROM ct_iesiri WHERE id = ${iesA}`).map((x) => [x.rest_inchis_de, x.pus]), [["Dp Depozit", "t"]]);
  bine("…iar marfă neconformă se mai poate întoarce din ea", (await require(path.join(RAD, "lib", "neconform.js")).iesiriProductie(45)).some((x) => Number(x.id) === iesA));
  egal("„0,0” și „0.000” sunt tot zero; „0,5” și gol nu", ["0,0", "0.000", " 0 ", "0,5", "", "10"].map(require(path.join(RAD, "lib", "neconform.js")).eZero), [true, true, true, false, false, false]);
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("pagina spune ce face 0", r.corp.includes("scrie <b>0</b>") && !r.corp.includes(`data-intoarce-rest-terminat="${iesA}"`));
  // Pe cardul unei comenzi în lucru: rândul rămâne (e istoricul a ce s-a dat), dar fără „Întoarce".
  q(`UPDATE comenzi_productie SET status = 'in_lucru', finalizata_etape_la = NULL WHERE id = ${CP2}`);
  r = await cer("get", "/depozit/de-livrat", DEP, { query: {} });
  bine("pe cardul comenzii în lucru, ieșirea închisă arată „folosit tot”", r.corp.includes(`data-de-dat-productie="${CP2}"`) && r.corp.includes("data-rest-inchis"), r.corp.includes("data-rest-inchis"));
  q(`UPDATE comenzi_productie SET status = 'finalizata' WHERE id = ${CP2}`);
  q(`UPDATE ct_iesiri SET data = '2026-10-01' WHERE comanda_productie_id = ${CP2}`);
  bine("ieșirile mai vechi de 14 zile nu mai sunt în lista scurtă", !(await DP.deIntors(14, [])).some((d) => d.productie_id === CP2));
  r = await cer("get", "/depozit/de-livrat", DEP, { query: { rest_zile: "45" } });
  bine("pagina are și fereastra de 45 de zile", r.corp.includes("în ultimele 45 zile") && r.corp.includes("data-rest-productie"));

  console.log("\n── Mesaje între colegi ─────────────────────────────────────");
  r = await cer("get", "/notificari/mesaj", COLEG, { query: {} });
  bine("orice om are pagina de mesaj: colegii de bifat, „tuturor” și emoticoanele", r.cod === 200 && r.corp.includes("data-trimite-mesaj") && r.corp.includes(`name="catre" value="${DEP.id}"`) && !r.corp.includes(`name="catre" value="${COLEG.id}"`) && r.corp.includes('name="toti"') && r.corp.includes('data-emoticon="😛"'), r.cod);
  bine("butonul „Trimite mesaj” e sus, pe orice pagină", r.corp.includes("data-trimite-mesaj-buton"));
  r = await cer("post", "/notificari/trimite", COLEG, { body: { mesaj: "salut" } });
  bine("fără destinatar: refuz", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${DEP.id})`)) === 0, unde(r));
  r = await cer("post", "/notificari/trimite", ADMIN, { body: { catre: String(COLEG.id), mesaj: "Nu se aprobă 😛" } });
  const an = q(`SELECT titlu, mesaj, de_la, legatura FROM anunturi_utilizator WHERE utilizator_id = ${COLEG.id}`)[0];
  bine("unui singur coleg: mesajul ajunge cu numele celui care l-a scris și cu „Răspunde”", /ok=trimis/.test(unde(r)) && an && an.titlu === "Mesaj de la Dp Admin" && an.mesaj === "Nu se aprobă 😛" && Number(an.de_la) === ADMIN.id && an.legatura === `/notificari/mesaj?catre=${ADMIN.id}`, unde(r) + JSON.stringify(an || null));
  egal("ceilalți n-au primit nimic", Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${DEP.id}`)), 0);
  r = await cer("post", "/notificari/trimite", COLEG, { body: { catre: [String(ADMIN.id), String(DEP.id)], mesaj: "am înțeles 👍" } });
  egal("mai multora: câte un mesaj la fiecare, nu și la sine", [Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${ADMIN.id} AND mesaj = 'am înțeles 👍'`)), Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${DEP.id} AND mesaj = 'am înțeles 👍'`)), Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${COLEG.id} AND mesaj = 'am înțeles 👍'`))], [1, 1, 0]);
  const inainte = Number(unul("SELECT COUNT(*) FROM anunturi_utilizator WHERE mesaj = 'test către toți — de șters'"));
  egal("(niciun mesaj de test către toți nu se trimite: ar ajunge și la oamenii adevărați din bază)", inainte, 0);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
