"use strict";
// De unde se livrează comanda (depozit / producție) și lista „De livrat".
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 03.12.2026: „Pune lista de comenzi noi, simplificată, la
// secțiunea Depozit, să ia marfa din depozit pentru livrare. Decizia de unde
// se livrează, depozit sau producție, o ia un admin. Depozitul doar ia marfa
// și o scoate spre livrare, generează aviz etc."
//
// CE APĂRĂ:
//   • doar administratorul hotărăște; depozitul și agentul nu pot;
//   • „spre depozit" nu cere nimic producției și pune comanda în lista depozitului;
//   • „spre producție" cere tot ce n-a ieșit, o cerere pe linie, cu termen;
//     fără termen nu se scrie nimic; a doua apăsare nu cere a doua oară;
//   • „mixt" cere doar ce nu e pe stoc;
//   • comanda „spre producție" ajunge în lista depozitului abia când marfa a intrat;
//   • lista arată cât e de scos, de pe ce palet, și dispare ce a ieșit deja.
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
for (const m of ["depozit-livrari"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const IN = require(path.join(RAD, "lib", "indrumare-comanda.js"));
const ADMIN = { id: 99511, nume: "Intest Admin", rol: "admin" };
const DEPOZIT = { id: 99512, nume: "Intest Depozit", rol: "depozit" };
const AGENT = { id: 99513, nume: "Intest Agent", rol: "vanzari" };
const P = 99521, FOLIE = 99541, BANDA = 99542, K1 = 99531, K2 = 99532, K3 = 99533, K4 = 99534;
const KS = [K1, K2, K3, K4].join(",");
const poimaine = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (99511, 99512, 99513)`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${KS})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM aprovizionari WHERE comanda_id IN (${KS})`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${KS})`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE p.cod LIKE 'INT-%')`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'INT-%')`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'INT-%')`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'INT-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'INT-%'`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${KS})`);
  q(`DELETE FROM comenzi WHERE id IN (${KS})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id IN (99511, 99512, 99513)`);
}

(async () => {
  console.log("── Ce se cere producției ────────────────────────────────────");
  const linii = [{ id: 1, produs_id: 10, cantitate: 100, um: "buc", iesit: 20, disponibil: 30 }, { id: 2, produs_id: 11, cantitate: 5, um: "kg", iesit: 0, disponibil: 50 }];
  egal("spre depozit: nimic", IN.deCerut("depozit", linii, []), []);
  egal("spre producție: tot ce n-a ieșit, pe fiecare linie", IN.deCerut("productie", linii, []).map((x) => [x.linie_id, x.cantitate, x.um]), [[1, 80, "buc"], [2, 5, "kg"]]);
  egal("mixt: doar ce nu e pe stoc (80 rămase, 30 pe stoc → 50); linia acoperită nu se cere", IN.deCerut("mixt", linii, []).map((x) => [x.linie_id, x.cantitate]), [[1, 50]]);
  egal("ce e deja cerut și neînchis se scade", IN.deCerut("productie", linii, [{ linie_id: 1, cantitate: 80 }, { linie_id: 2, cantitate: 2 }]).map((x) => [x.linie_id, x.cantitate]), [[2, 3]]);
  egal("o valoare necunoscută nu e nicio hotărâre", [IN.varianta("altceva"), IN.varianta(" Depozit "), IN.deCerut("x", linii, [])], ["", "depozit", []]);

  console.log("\n── Pe site ──────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99511,'Intest Admin','a.in@test.ro','x','y','admin'), (99512,'Intest Depozit','d.in@test.ro','x','y','depozit'), (99513,'Intest Agent','v.in@test.ro','x','y','vanzari')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Intest Client SRL', 'RO995211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${FOLIE}, 'Intest Folie', 'buc'), (${BANDA}, 'Intest Banda', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, data, data_livrare_ceruta) VALUES (${K1}, 'INT-1', ${P}, 'noua', '2026-12-03', '${poimaine}'), (${K2}, 'INT-2', ${P}, 'noua', '2026-12-03', '${poimaine}'), (${K3}, 'INT-3', ${P}, 'noua', '2026-12-03', NULL), (${K4}, 'INT-4', ${P}, 'livrata', '2026-12-03', '${poimaine}')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${FOLIE}, 40, 2), (${K2}, ${FOLIE}, 500, 2), (${K2}, ${BANDA}, 10, 3), (${K3}, ${BANDA}, 7, 3), (${K4}, ${FOLIE}, 1, 2)`);
  const pal = (cod, produs, cant, ziua) => { const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('${cod}', ${produs}, ${cant}, 'buc', 'marfa', '${ziua}') RETURNING id`)); q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${id}, ${produs}, ${cant}, 'buc')`); return id; };
  const p1 = pal("INT-PAL-VECHI", FOLIE, 30, "2026-10-01"); pal("INT-PAL-NOU", FOLIE, 100, "2026-11-10");
  const ind = (k) => unul(`SELECT COALESCE(indrumare, '-') FROM comenzi WHERE id = ${k}`);
  const cereri = (k) => q(`SELECT linie_id, cantitate, sursa, status, termen_cerut FROM aprovizionari WHERE comanda_id = ${k} ORDER BY id`);

  let r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("înainte de orice hotărâre lista depozitului nu are comenzile, iar depozitul nu vede „De îndrumat”", r.cod === 200 && !r.corp.includes("INT-1") && !r.corp.includes("De îndrumat"), r.corp.slice(0, 200));
  r = await cer("get", "/depozit/de-livrat", ADMIN);
  bine("adminul vede comenzile deschise la „De îndrumat”, cu cele trei butoane; cea livrată nu", ["INT-1", "INT-2", "INT-3", 'data-indrumeaza="depozit"', 'data-indrumeaza="productie"', 'data-indrumeaza="mixt"'].every((x) => r.corp.includes(x)) && !r.corp.includes("INT-4"));

  for (const u of [DEPOZIT, AGENT]) await cer("post", `/comenzi/${K1}/indrumare`, u, { body: { indrumare: "depozit" } });
  egal("depozitul și agentul nu pot hotărî", ind(K1), "-");
  r = await cer("post", `/comenzi/${K1}/indrumare`, ADMIN, { body: { indrumare: "prostii" } });
  egal("o hotărâre necunoscută nu se scrie", [ind(K1), /eroare=/.test(unde(r))], ["-", true]);
  r = await cer("post", `/comenzi/${K4}/indrumare`, ADMIN, { body: { indrumare: "depozit" } });
  egal("comanda livrată nu se mai îndrumă", [ind(K4), /eroare=/.test(unde(r))], ["-", true]);

  r = await cer("post", `/comenzi/${K1}/indrumare`, ADMIN, { body: { indrumare: "depozit", inapoi: "/depozit/de-livrat#de-indrumat" } });
  egal("spre depozit: se scrie cine și când, nu se cere nimic producției, iar adminul se întoarce în listă", [ind(K1), unul(`SELECT indrumare_de FROM comenzi WHERE id = ${K1}`), cereri(K1).length, unde(r).startsWith("/depozit/de-livrat?ok=")], ["depozit", "Intest Admin", 0, true]);
  egal("…și rămâne în istoricul comenzii", q(`SELECT ce, vechi, nou FROM comenzi_istoric WHERE comanda_id = ${K1}`).map((x) => [x.ce, x.vechi, x.nou]), [["De unde se livrează", "nehotărât", "spre depozit"]]);
  egal("…iar statusul urmează hotărârea: marfa e pe stoc, deci comanda e „în stoc depozit”, nu „nouă”", unul(`SELECT status FROM comenzi WHERE id = ${K1}`), "in_stoc_depozit");
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("depozitul o vede: 40 de scos, paletul vechi întâi, cu legătura de ieșire pe comandă", r.corp.includes(`data-comanda-de-livrat="${K1}"`) && r.corp.includes("<b>40</b>") && r.corp.indexOf("INT-PAL-VECHI") < r.corp.indexOf("INT-PAL-NOU") && r.corp.includes(`/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${K1}&palet=${p1}`) && r.corp.includes("data-scoate-marfa"), r.corp.slice(r.corp.indexOf("data-comanda-de-livrat"), r.corp.indexOf("data-comanda-de-livrat") + 900));
  r = await cer("get", "/depozit/de-livrat", AGENT);
  bine("…(fără „Scoate marfa” la agent)", r.corp.includes("INT-1") && !r.corp.includes("data-scoate-marfa"));

  r = await cer("post", `/comenzi/${K3}/indrumare`, ADMIN, { body: { indrumare: "productie" } });
  egal("spre producție fără termen (comanda n-are dată): nu se scrie nimic", [ind(K3), cereri(K3).length, /eroare=/.test(unde(r))], ["-", 0, true]);
  r = await cer("post", `/comenzi/${K3}/indrumare`, ADMIN, { body: { indrumare: "productie", termen: poimaine } });
  egal("cu termen scris lângă buton: o cerere către producție pe linie, cu termenul", [ind(K3), cereri(K3).map((x) => [Number(x.cantitate), x.sursa, x.status, String(x.termen_cerut).slice(0, 10)])], ["productie", [[7, "productie", "ceruta", poimaine]]]);
  egal("…iar comanda trimisă spre producție apare „în producție”", unul(`SELECT status FROM comenzi WHERE id = ${K3}`), "in_productie");
  await cer("post", `/comenzi/${K3}/indrumare`, ADMIN, { body: { indrumare: "productie", termen: poimaine } });
  egal("a doua apăsare nu cere marfa a doua oară", cereri(K3).length, 1);
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("cât producția n-a terminat, comanda nu e în lista depozitului", !r.corp.includes(`data-comanda-de-livrat="${K3}"`));
  q(`UPDATE aprovizionari SET status = 'primita' WHERE comanda_id = ${K3}`);
  pal("INT-PAL-BANDA", BANDA, 7, "2026-12-03");
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("după ce marfa a intrat în stoc, apare la depozit", r.corp.includes(`data-comanda-de-livrat="${K3}"`) && r.corp.includes("INT-PAL-BANDA"));

  r = await cer("post", `/comenzi/${K2}/indrumare`, ADMIN, { body: { indrumare: "mixt" } });
  const c2 = cereri(K2);
  egal("mixt: folia are 130 pe stoc, din care 40 nu sunt ținute pentru altă comandă — se cere doar ce lipsește; banda (nimic pe stoc liber) se cere toată", [ind(K2), c2.length, c2.every((x) => x.sursa === "productie"), c2.reduce((s, x) => s + Number(x.cantitate), 0) <= 510, c2.reduce((s, x) => s + Number(x.cantitate), 0) >= 370], ["mixt", 2, true, true, true]);
  egal("…și comanda mixtă, cu marfă cerută producției, e „în producție”", unul(`SELECT status FROM comenzi WHERE id = ${K2}`), "in_productie");
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("comanda mixtă e la depozit de la început, cu semnul că restul e în producție", r.corp.includes(`data-comanda-de-livrat="${K2}"`) && r.corp.includes("2 în producție"));

  // Marfa iese pe comandă: dispare din listă.
  q(`UPDATE ct_palet_linii SET cantitate = 0 WHERE palet_id = ${p1}`);
  const ies = Number(unul(`INSERT INTO ct_iesiri (palet_id, comanda_id, destinatie, data) VALUES (${p1}, ${K1}, 'comanda', '2026-12-03') RETURNING id`));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um) VALUES (${ies}, ${FOLIE}, 30, 'buc')`);
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("după o ieșire de 30 pe comandă mai sunt 10 de scos", r.corp.includes(`data-comanda-de-livrat="${K1}"`) && r.corp.includes("<b>10</b>") && r.corp.includes("ieșit 30"), r.corp.slice(r.corp.indexOf(`data-comanda-de-livrat="${K1}"`), r.corp.indexOf(`data-comanda-de-livrat="${K1}"`) + 700));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, produs_id, cantitate, um) VALUES (${ies}, ${FOLIE}, 10, 'buc')`);
  r = await cer("get", "/depozit/de-livrat", DEPOZIT);
  bine("când a ieșit tot, comanda iese din lista depozitului", !r.corp.includes(`data-comanda-de-livrat="${K1}"`));

  const f = IN.formular({ id: K2, status: "noua", indrumare: "mixt", indrumare_de: "Intest Admin", indrumare_la: "2026-12-03 10:00:00" }, AGENT, "");
  bine("pe comandă, cine nu e admin vede doar eticheta, fără butoane", f.includes('data-indrumare="mixt"') && !f.includes("<form"));
  q(`UPDATE comenzi SET status = 'noua' WHERE id IN (${K2}, ${K3})`);
  q(`UPDATE comenzi SET status = 'facturata' WHERE id = ${K1}`);
  await IN.aduStatusLaZi();
  egal("aducerea la zi: comenzile hotărâte și rămase pe „nouă” își iau statusul; cea facturată nu se dă înapoi", [unul(`SELECT status FROM comenzi WHERE id = ${K2}`), unul(`SELECT status FROM comenzi WHERE id = ${K3}`), unul(`SELECT status FROM comenzi WHERE id = ${K1}`)], ["in_productie", "in_stoc_depozit", "facturata"]);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nToate verificările trec.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (x) {} process.exit(1); });
