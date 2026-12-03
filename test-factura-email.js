"use strict";
// Factura trimisă clientului pe email, de agent (Vali, 03.12.2026; lib/factura-email.js).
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
const TRIMISE = [];
const POSTA = { pica: null, configUtilizator: () => null, trimite: async () => { throw new Error("test: fără email"); }, trimiteDeLa: async (u, m) => { if (POSTA.pica) throw new Error(POSTA.pica); TRIMISE.push({ u, m }); return { prin: "gmail", expeditor: u.email }; } };
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  if (/(^|\/)mail$/.test(req)) return POSTA;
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
for (const m of ["facturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const FE = require(path.join(RAD, "lib", "factura-email.js"));
const SB = require(path.join(RAD, "lib", "smartbill.js"));
let pdfPica = false;
SB.descarcaPdf = async (s, n) => { if (pdfPica) throw new Error("SmartBill nu răspunde"); return Buffer.from("%PDF-test " + s + n); };
const auth = require(path.join(RAD, "lib", "auth.js"));
const AGENT = { id: 99611, nume: "Fetest Agent", rol: "vanzari", email: "agent.fe@test.ro" };
const ALT = { id: 99612, nume: "Fetest Alt", rol: "vanzari", email: "alt.fe@test.ro" };
const FIN = { id: 99613, nume: "Fetest Fin", rol: "financiar", email: "fin.fe@test.ro" };
const P = 99621, PR = 99641;
function curata() {
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM mk_contacte WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id IN (99611, 99612, 99613)`);
}
(async () => {
  console.log("── Fără bază ────────────────────────────────────────────────");
  egal("adresele: a firmei (și două în același câmp), apoi oamenii; fără dubluri și fără prostii", FE.adrese({ email: "Office@x.ro; conta@x.ro" }, [{ nume: "Ana", functie: "achiziții", email: "ana@x.ro" }, { nume: "Dublu", email: "office@x.ro" }, { email: "prost" }]).map((a) => [a.adresa, a.cine]), [["office@x.ro", "adresa firmei"], ["conta@x.ro", "adresa firmei"], ["ana@x.ro", "Ana, achiziții"]]);
  egal("destinatarii: bifați + scriși de mână, curățați", FE.destinatari(["a@x.ro", "A@x.ro"], "b@y.ro, prost; c@z.com"), ["a@x.ro", "b@y.ro", "c@z.com"]);
  const pr = FE.propunere({ factura: { smartbill_serie: "CSHM", smartbill_numar: "3476", data_emiterii: "2026-12-03", data_scadenta: "2026-12-04" }, total: 653.4, firma: "Cash Machine SRL", agent: { nume: "Isabela" } });
  bine("subiectul și textul propuse poartă numărul fiscal, suma, scadența și semnătura agentului", pr.subiect === "Factura CSHM 3476 — Cash Machine SRL" && pr.corp.includes("653,40 lei") && pr.corp.includes("04.12.2026") && pr.corp.includes("Isabela"), pr.corp);
  egal("agentul are voie pe adresa de trimitere; pe plată nu", [auth.poateAccesa({ rol: "vanzari", sectiuni: "/crm" }, "/facturi/12/trimite"), auth.poateAccesa({ rol: "vanzari", sectiuni: "/crm" }, "/facturi/12/plata")], [true, false]);

  console.log("\n── Pe site ──────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, sectiuni) VALUES (99611,'Fetest Agent','agent.fe@test.ro','x','y','vanzari','/crm'), (99612,'Fetest Alt','alt.fe@test.ro','x','y','vanzari','/crm'), (99613,'Fetest Fin','fin.fe@test.ro','x','y','financiar',NULL)`);
  q(`INSERT INTO parteneri (id, nume, cui, tip, email, agent_id) VALUES (${P}, 'Fetest Client SRL', 'RO996211', 'client', 'office@fetest.ro', 99611)`);
  q(`INSERT INTO mk_contacte (partener_id, nume, functie, email) VALUES (${P}, 'Ana Fetest', 'achiziții', 'ana@fetest.ro')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${PR}, 'Fetest Banda', 'buc')`);
  const fact = (status, sb) => { const id = Number(unul(`INSERT INTO facturi (partener_id, directie, serie, numar, status, data_emiterii, data_scadenta, activ, agent_id${sb ? ", smartbill_serie, smartbill_numar" : ""}) VALUES (${P}, 'vanzare', 'FCT', ${sb || 1}, '${status}', '2026-12-03', '2026-12-04', 1, 99611${sb ? ", 'CSHM', '" + sb + "'" : ""}) RETURNING id`)); q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, ${PR}, 'Fetest Banda', 216, 2.5, 21)`); return id; };
  const F = fact("emisa", "3476"), CIORNA = fact("ciorna");

  let r = await cer("get", `/facturi/${F}`, AGENT);
  bine("agentul vede butonul pe factura emisă a clientului lui", r.cod === 200 && r.corp.includes("data-trimite-clientului"), r.cod);
  r = await cer("get", `/facturi/${CIORNA}`, FIN);
  bine("pe ciornă butonul nu apare", r.cod === 200 && !r.corp.includes("data-trimite-clientului"), r.cod);
  r = await cer("get", `/facturi/${F}/trimite`, AGENT);
  bine("formularul: amândouă adresele clientului de ales (prima bifată), subiect, text cu suma, PDF-ul numit", r.cod === 200 && r.corp.includes('value="office@fetest.ro" style="width:auto" checked') && r.corp.includes('value="ana@fetest.ro"') && r.corp.includes("Factura CSHM 3476 — Cash Machine SRL") && r.corp.includes("653,40 lei") && r.corp.includes("Factura-CSHM-3476.pdf") && r.corp.includes("agent.fe@test.ro"), r.cod + r.corp.slice(0, 300));
  r = await cer("get", `/facturi/${F}/trimite`, ALT);
  egal("alt agent nu ajunge la factura clientului altcuiva", r.cod, 403);
  r = await cer("post", `/facturi/${F}/trimite`, ALT, { body: { "catre[]": "ana@fetest.ro", subiect: "x", corp: "y" } });
  egal("…și nici nu poate trimite", [r.cod, TRIMISE.length], [403, 0]);
  r = await cer("get", `/facturi/${CIORNA}/trimite`, FIN);
  bine("ciorna nu se trimite", /mesaj=/.test(unde(r)));

  r = await cer("post", `/facturi/${F}/trimite`, AGENT, { body: { subiect: "s", corp: "c", catre_text: "prost" } });
  egal("fără nicio adresă bună: nu pleacă nimic", [/eroare=/.test(unde(r)), TRIMISE.length], [true, 0]);
  pdfPica = true;
  r = await cer("post", `/facturi/${F}/trimite`, AGENT, { body: { "catre[]": "ana@fetest.ro", subiect: "s", corp: "c" } });
  egal("fără PDF din SmartBill nu pleacă emailul gol", [/eroare=/.test(unde(r)), TRIMISE.length], [true, 0]);
  pdfPica = false;
  POSTA.pica = "Gmail a refuzat";
  r = await cer("post", `/facturi/${F}/trimite`, AGENT, { body: { "catre[]": "ana@fetest.ro", subiect: "s", corp: "c" } });
  egal("dacă emailul nu pleacă, se spune de ce și factura nu e trecută ca trimisă", [/Gmail%20a%20refuzat/.test(unde(r)), unul(`SELECT trimisa_client_la FROM facturi WHERE id = ${F}`)], [true, null]);
  POSTA.pica = null;

  r = await cer("post", `/facturi/${F}/trimite`, AGENT, { body: { "catre[]": ["ana@fetest.ro"], catre_text: "sef@fetest.ro", subiect: "Factura CSHM 3476", corp: "Bună ziua,\nfactura atașată." } });
  const t = TRIMISE[0] || { m: {}, u: {} };
  egal("trimiterea: de pe contul agentului, la adresa aleasă și la cea scrisă, cu subiectul și textul lui", [TRIMISE.length, Number(t.u.id), t.m.catre, t.m.subiect, t.m.corp], [1, 99611, ["ana@fetest.ro", "sef@fetest.ro"], "Factura CSHM 3476", "Bună ziua,\nfactura atașată."]);
  egal("…cu PDF-ul fiscal atașat", (t.m.atasamente || []).map((a) => [a.nume, a.mime, String(a.continut)]), [["Factura-CSHM-3476.pdf", "application/pdf", "%PDF-test CSHM3476"]]);
  bine("…și se întoarce pe factură cu confirmarea", unde(r).startsWith(`/facturi/${F}?mesaj=`));
  egal("pe factură rămâne cui și de cine; în istoricul clientului, emailul", [unul(`SELECT trimisa_client_catre FROM facturi WHERE id = ${F}`), unul(`SELECT trimisa_client_de FROM facturi WHERE id = ${F}`), Number(unul(`SELECT COUNT(*) FROM interactiuni WHERE partener_id = ${P} AND tip = 'email'`))], ["ana@fetest.ro, sef@fetest.ro", "Fetest Agent", 1]);
  r = await cer("get", `/facturi/${F}`, FIN);
  bine("factura arată că a fost trimisă", r.corp.includes("data-trimisa-clientului") && r.corp.includes("ana@fetest.ro"));
  r = await cer("post", `/facturi/${F}/trimite`, FIN, { body: { "catre[]": "office@fetest.ro", subiect: "s", corp: "c" } });
  egal("și cine facturează o poate trimite, de pe adresa lui", [TRIMISE.length, Number((TRIMISE[1] || { u: {} }).u.id)], [2, 99613]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
