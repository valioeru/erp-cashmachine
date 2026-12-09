"use strict";
// Comenzile pentru stoc (Vali, 09.12.2026; lib/comanda-stoc.js).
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
for (const m of ["comenzi", "proforme"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const CST = require(path.join(RAD, "lib", "comanda-stoc.js"));
const STADIU = require(path.join(RAD, "lib", "stadiu-comanda.js"));
const LP = require(path.join(RAD, "lib", "livrare-partiala.js"));
const CS = require(path.join(RAD, "lib", "comenzi-stari.js"));
const GP = require(path.join(RAD, "lib", "gata-productie.js"));
const ADMIN = { id: 98801, nume: "Cst Admin", rol: "admin" };
const AGENT = { id: 98802, nume: "Cst Agent", rol: "vanzari" };
const PNOI = 98811, PCLIENT = 98812, PR = 98821, K1 = 98831, K2 = 98832, K3 = 98833, FIRMA = 98841;
const firmeVechi = q("SELECT id FROM firme WHERE implicita = 1").map((x) => Number(x.id));
function curata() {
  q(`DELETE FROM interactiuni WHERE partener_id IN (${PNOI},${PCLIENT})`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${AGENT.id})`);
  q(`DELETE FROM aprovizionari WHERE comanda_id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id IN (${PNOI},${PCLIENT})`);
  q(`DELETE FROM firme WHERE id = ${FIRMA}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id})`);
  if (firmeVechi.length) q(`UPDATE firme SET implicita = 1 WHERE id IN (${firmeVechi.join(",")})`);
}
const cmd = (id) => q(`SELECT status, pentru_stoc, stoc_ca, pe_stoc_la FROM comenzi WHERE id = ${id}`)[0];

(async () => {
  curata();
  q("UPDATE firme SET implicita = 0");
  q(`INSERT INTO firme (id, nume, cui, implicita) VALUES (${FIRMA}, 'Cst Firma Noastra SRL', 'RO 98765432', 1)`);
  for (const u of [ADMIN, AGENT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'cst${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PNOI}, 'CST FIRMA NOASTRA S.R.L.', 'client', '98765432'), (${PCLIENT}, 'Cst Client Adevarat SRL', 'client', 'RO11223344')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'CST-1', 'Cst folie', 'kg')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id) VALUES (${K1}, ${PNOI}, 'CST-K1', 'noua', ${AGENT.id}), (${K2}, ${PCLIENT}, 'CST-K2', 'noua', ${AGENT.id}), (${K3}, ${PCLIENT}, 'CST-K3', 'noua', ${AGENT.id})`);
  for (const k of [K1, K2, K3]) q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${k}, ${PR}, 100, 5)`);
  let r;

  console.log("\n── Care comandă e pentru stoc ──────────────────────────────");
  egal("clientul cu CUI-ul firmei noastre e „clientul propriu”; altul nu", [await CST.eClientulPropriu(PNOI), await CST.eClientulPropriu(PCLIENT), await CST.eClientulPropriu(0)], [true, false, false]);
  await CST.marcheaza(K1, {});
  egal("comanda pe numele firmei noastre devine pentru stoc și fără bifă, ca produse finite", [Number(cmd(K1).pentru_stoc), cmd(K1).stoc_ca], [1, "produse finite"]);
  await CST.marcheaza(K2, { pentru_stoc_camp: "1", pentru_stoc: "1", stoc_ca: "materie primă" });
  egal("comanda bifată pentru stoc, ca materie primă", [Number(cmd(K2).pentru_stoc), cmd(K2).stoc_ca], [1, "materie primă"]);
  await CST.marcheaza(K3, { pentru_stoc_camp: "1" });
  egal("comanda unui client, nebifată, nu e pentru stoc", [Number(cmd(K3).pentru_stoc), cmd(K3).stoc_ca], [0, null]);
  await CST.marcheaza(K2, {});
  egal("o salvare fără câmpul bifei (pagină veche, ERP) nu o scoate din „pentru stoc”", Number(cmd(K2).pentru_stoc), 1);
  await CST.marcheaza(K1, { pentru_stoc_camp: "1" });
  egal("comanda pe numele firmei rămâne pentru stoc și cu bifa scoasă", Number(cmd(K1).pentru_stoc), 1);

  console.log("\n── Nu se facturează, nu primește proformă ──────────────────");
  r = await cer("get", `/comenzi/${K1}/facturare`, ADMIN);
  bine("pagina de facturare refuză, cu explicația", r.cod === 200 && r.corp.includes("data-refuz-de-stoc") && r.corp.includes("nu se facturează"), r.cod);
  for (const cale of ["facturare", "factureaza", "factureaza-partial"]) {
    r = await cer("post", `/comenzi/${K1}/${cale}`, ADMIN, { body: {} });
    bine(`POST /${cale}: refuz, nicio factură`, r.corp.includes("data-refuz-de-stoc") && Number(unul(`SELECT COUNT(*) FROM facturi WHERE comanda_id = ${K1}`)) === 0, r.cod);
  }
  r = await cer("post", `/comenzi/${K1}/proforma`, ADMIN, { body: {} });
  bine("proforma: refuz", /eroare_proforma=/.test(unde(r)) && /pentru%20stoc/.test(unde(r)), unde(r).slice(0, 140));

  console.log("\n── Stocul existent nu o „acoperă” ──────────────────────────");
  egal("comanda pentru stoc rămâne „așteaptă marfă” chiar dacă stocul ar acoperi-o; cea de client devine „în stoc depozit”", [LP.statusDupaVerificare({ acoperiteTot: true, acoperitePartial: true, comanda: { pentru_stoc: 1 } }), LP.statusDupaVerificare({ acoperiteTot: true, acoperitePartial: true, comanda: { pentru_stoc: 0 } })], ["asteapta_marfa", "in_stoc_depozit"]);

  console.log("\n── Se închide când intră marfa cerută ──────────────────────");
  q(`UPDATE comenzi SET status = 'asteapta_marfa' WHERE id IN (${K1},${K2})`);
  q(`INSERT INTO aprovizionari (comanda_id, produs_id, cantitate, um, sursa, termen_cerut, status, cerut_de, creata_la) VALUES (${K1}, ${PR}, 60, 'kg', 'productie', '2026-12-20', 'confirmata', 'test', '2026-12-09 10:00:00'), (${K1}, ${PR}, 40, 'kg', 'productie', '2026-12-20', 'ceruta', 'test', '2026-12-09 10:00:00')`);
  const [A1, A2] = q(`SELECT id FROM aprovizionari WHERE comanda_id = ${K1} ORDER BY id`).map((x) => Number(x.id));
  const potrivire = async () => ({ acoperiteTot: true, acoperitePartial: true });
  r = await STADIU.dupaIntrareMarfa(K1, { user: ADMIN, potrivire });
  egal("nimic intrat încă: comanda rămâne cum e", [r.schimbat, cmd(K1).status], [false, "asteapta_marfa"]);
  egal("marfa cererii intră cu categoria comenzii", await CST.categoriaCererii(A1), "produse finite");
  await GP.dupaPunere(A1, ADMIN);
  egal("a intrat prima cerere, a doua e deschisă: încă nu se închide", cmd(K1).status, "asteapta_marfa");
  await GP.dupaPunere(A2, ADMIN);
  bine("a intrat și a doua: comanda e „intrată în stoc”, cu data", cmd(K1).status === "pe_stoc" && Boolean(cmd(K1).pe_stoc_la), JSON.stringify(cmd(K1)));
  bine("eticheta stării: „intrată în stoc”, verde", CS.eticheta("pe_stoc").includes("intrată în stoc") && CS.eticheta("pe_stoc").includes("verde"), CS.eticheta("pe_stoc"));
  q(`INSERT INTO aprovizionari (comanda_id, produs_id, cantitate, um, sursa, termen_cerut, status, cerut_de, creata_la) VALUES (${K2}, ${PR}, 100, 'kg', 'tert', '2026-12-20', 'ceruta', 'test', '2026-12-09 10:00:00')`);
  egal("comanda de materie primă: marfa intră ca „materie primă”", await CST.categoriaCererii(Number(unul(`SELECT id FROM aprovizionari WHERE comanda_id = ${K2}`))), "materie primă");
  egal("cererea unei comenzi de client nu primește categorie de aici", await CST.categoriaCererii(0), "");

  console.log("\n── Pagina comenzii ─────────────────────────────────────────");
  r = await cer("get", `/comenzi/${K2}`, ADMIN);
  bine("comanda pentru stoc deschisă: banda cu explicația și butonul adminului", r.cod === 200 && r.corp.includes("data-comanda-de-stoc") && r.corp.includes("materie primă pentru rețete") && r.corp.includes("data-inchide-pe-stoc"), r.cod);
  r = await cer("get", `/comenzi/${K2}`, AGENT);
  bine("agentul vede banda, fără butonul de închidere", r.cod === 200 && r.corp.includes("data-comanda-de-stoc") && !r.corp.includes("data-inchide-pe-stoc"), r.cod);
  r = await cer("post", `/comenzi/${K2}/pe-stoc`, AGENT);
  egal("agentul nu o poate închide", cmd(K2).status, "asteapta_marfa");
  r = await cer("post", `/comenzi/${K2}/pe-stoc`, ADMIN);
  egal("adminul o închide de mână", cmd(K2).status, "pe_stoc");
  r = await cer("post", `/comenzi/${K3}/pe-stoc`, ADMIN);
  egal("comanda unui client nu se poate închide așa", cmd(K3).status, "noua");
  r = await cer("get", `/comenzi/${K3}`, ADMIN);
  bine("comanda de client n-are bandă", r.cod === 200 && !r.corp.includes("data-comanda-de-stoc"));
  r = await cer("get", "/comenzi/nou", ADMIN);
  bine("formularul de comandă nouă are bifa „pentru stoc” și alegerea „intră ca”", r.cod === 200 && r.corp.includes("data-comanda-stoc") && r.corp.includes('name="stoc_ca"') && r.corp.includes("materie primă pentru rețete"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (_) {} process.exit(1); });
