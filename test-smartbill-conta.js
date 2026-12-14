"use strict";
// SmartBill Conta prin API: conectare, firmă, balanță, salvare în Balanțe istorice (Vali, 14.12.2026). Fără rețea: transport fals.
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
for (const m of ["smartbill-conta"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const SC = require(path.join(RAD, "lib", "smartbill-conta.js"));
SC._pauza = 1;
const ADMIN = { id: 98701, nume: "Sbc Admin", rol: "admin" };
const AGENT = { id: 98702, nume: "Sbc Agent", rol: "vanzari" };
const CHEI = "'sbconta_user','sbconta_parola','sbconta_jwt','sbconta_jwt_expira','sbconta_firme','sbconta_firma','sbconta_stare'";
const vechi = q(`SELECT cheie, valoare, actualizat_la FROM setari_app WHERE cheie IN (${CHEI})`);
function curata() {
  q(`DELETE FROM setari_app WHERE cheie IN (${CHEI})`);
  q(`DELETE FROM balante_snapshot WHERE fisier = 'SmartBill Conta, prin API' AND eticheta IN ('2031-01-01 → 2031-11-30', 'Anul 2031')`);
}
function inapoi() {
  curata();
  for (const v of vechi) q(`INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)`, [v.cheie, v.valoare, v.actualizat_la]);
}
const set = (k) => unul(`SELECT valoare FROM setari_app WHERE cheie = '${k}'`);

// SmartBill fals: ține minte ce i s-a cerut.
const cereri = [];
let stare = { parolaBuna: "Parola!Buna", tokenuri: 0, expirat: false, cad5xx: 0 };
const cont = (id, simbol, nume, v) => ({ index: 0, rowType: "account", data: Object.assign({ account: { id, identifier: simbol, name: nume, synthetic: true } }, v) });
const A = (d, c) => ({ debitValue: d, creditValue: c, totalValueAbsolute: Math.abs(d - c), type: d >= c ? "D" : "C" });
const TOATE = [];
for (let i = 0; i < 45; i++) TOATE.push(cont(900000 + i, String(100 + i), "Cont " + (100 + i), { solduriInitialeAn: A(0, 0), rulajePerioada: A(10, 0), totalSume: A(10, 0), solduriFinale: A(10, 0) }));
TOATE.push({ index: 45, rowType: "class-total", data: { solduriFinale: A(450, 0) } });
TOATE.push(cont(900401, "401", "Furnizori", { solduriInitialeAn: A(0, 100), rulajePerioada: A(50, 400), totalSume: A(50, 500), solduriFinale: A(0, 450) }));
TOATE.push(cont(999999, "Toate conturile", "Toate conturile", {}));
SC._transport(async (cale, { antete, corp }) => {
  cereri.push({ cale, antete: Object.assign({}, antete), corp: corp ? JSON.parse(JSON.stringify(corp)) : null });
  if (stare.cad5xx > 0) { stare.cad5xx--; return { cod: 503, corp: "indisponibil" }; }
  if (cale === "/login") {
    const [u, p] = Buffer.from(String(antete.Authorization).replace("Basic ", ""), "base64").toString("utf8").split(":");
    if (u !== "conta@test.ro" || p !== stare.parolaBuna) return { cod: 401, corp: "" };
    stare.tokenuri++; stare.expirat = false;
    return { cod: 200, corp: JSON.stringify({ jwt: "JWT-" + stare.tokenuri, jwtExpiryDate: "2031-12-31T00:00:00.000", companies: [{ id: 1, accCompanyId: 77, custCompanyId: 501, name: "CASH MACHINE S.R.L.", cif: "RO27244210" }, { id: 2, accCompanyId: 77, custCompanyId: 502, name: "WAREHOUSE ALL SRL", cif: "RO1" }] }) };
  }
  if (antete.Authorization !== "Bearer JWT-" + stare.tokenuri || stare.expirat) return { cod: 401, corp: "" };
  if (cale === "/custAccounts/search") return { cod: 200, corp: JSON.stringify([{ id: 4242, identifier: "Toate conturile", name: "Toate conturile", synthetic: false, hasAnalytics: false }]) };
  if (cale === "/reporting/accountBalancePaginated") {
    if (!corp.filter.accountId) return { cod: 400, corp: "fara cont" };
    const { start, end } = corp.pagination;
    const rows = TOATE.slice(start, end + 1);
    return { cod: 200, corp: JSON.stringify({ rows, data: { totalValues: {} }, pagination: { start, end: start + rows.length - 1, itemCount: rows.length, totalItemCount: TOATE.length } }) };
  }
  return { cod: 404, corp: "" };
});

(async () => {
  curata();
  let r;

  console.log("\n── Conectarea ──────────────────────────────────────────────");
  r = await SC.conecteaza("conta@test.ro", "gresita", "Sbc Admin");
  bine("parola greșită: refuz, nimic ținut minte", !r.ok && /nu sunt bune/.test(r.eroare) && set("sbconta_user") === null && set("sbconta_parola") === null, JSON.stringify(r));
  r = await cer("post", "/configurari/smartbill-conta/cont", AGENT, { body: { utilizator: "conta@test.ro", parola: stare.parolaBuna } });
  bine("un agent nu poate conecta contul", set("sbconta_user") === null);
  r = await cer("post", "/configurari/smartbill-conta/cont", ADMIN, { body: { utilizator: "conta@test.ro", parola: stare.parolaBuna } });
  bine("administratorul conectează; parola nu ajunge în adresa paginii", /ok=/.test(unde(r)) && !unde(r).includes("Parola") && set("sbconta_user") === "conta@test.ro", unde(r));
  bine("parola și tokenul stau cifrate, nu în clar", !String(set("sbconta_parola")).includes(stare.parolaBuna) && !String(set("sbconta_jwt")).includes("JWT-") && String(set("sbconta_parola")).split(":").length === 3);
  let s = await SC.stare();
  egal("două firme la utilizator: niciuna aleasă singură", [s.conectat, s.firme.map((f) => f.custCompanyId), s.firma], [true, ["501", "502"], null]);
  bine("ce iese spre pagină nu conține parola sau tokenul", !JSON.stringify(s).includes(stare.parolaBuna) && !JSON.stringify(s).includes("JWT-"));

  console.log("\n── Firma ───────────────────────────────────────────────────");
  egal("fără firmă aleasă, citirea ia singură firma cu CUI-ul firmei implicite din ERP", (await SC.firmaPentru()).nume, "CASH MACHINE S.R.L.");
  egal("firma se poate cere după id-ul din SmartBill, după CUI sau după o bucată din nume", [(await SC.firmaPentru("502")).nume, (await SC.firmaPentru("RO27244210")).custCompanyId, (await SC.firmaPentru("warehouse")).custCompanyId], ["WAREHOUSE ALL SRL", "501", "502"]);
  await SC.firmaPentru("Firma Inexistenta").then(() => bine("o firmă necunoscută e refuzată, nu ghicită", false), (e) => bine("o firmă necunoscută e refuzată, nu ghicită", e.cod === 400));
  cereri.length = 0;
  await SC.balanta({ de: "2031-01-01", la: "2031-11-30", firma: "502" });
  egal("balanța cerută pe Warehouse All pleacă pe firma ei, fără să schimbe firma din oficiu", [cereri.filter((c) => c.corp && c.corp.custCompanyId).every((c) => c.corp.custCompanyId === "502"), (await SC.stare()).firma], [true, null]);
  r = await cer("post", "/configurari/smartbill-conta/firma", ADMIN, { body: { custCompanyId: "999" } });
  bine("o firmă la care utilizatorul n-are acces e refuzată", /eroare=/.test(unde(r)));
  r = await cer("post", "/configurari/smartbill-conta/firma", ADMIN, { body: { custCompanyId: "501" } });
  egal("firma aleasă: Cash Machine", (await SC.stare()).firma.nume, "CASH MACHINE S.R.L.");

  console.log("\n── Balanța ─────────────────────────────────────────────────");
  cereri.length = 0;
  let b = await SC.balanta({ de: "2031-01-01", la: "2031-11-30" });
  const bal = cereri.filter((c) => c.cale === "/reporting/accountBalancePaginated");
  egal("48 de rânduri în pagini de câte 40: două cereri, pe rând", [bal.length, bal.map((c) => [c.corp.pagination.start, c.corp.pagination.end, c.corp.pagination.refreshCache === true])], [2, [[0, 39, true], [40, 79, false]]]);
  egal("id-urile pleacă drept text, cu id „-1” și contul „Toate conturile”", [bal[0].corp.accCompanyId, bal[0].corp.custCompanyId, bal[0].corp.id, bal[0].corp.filter.accountId], ["77", "501", "-1", "4242"]);
  egal("perioada în formatul cerut, fără fus orar", [bal[0].corp.filter.startDate, bal[0].corp.filter.endDate], ["2031-01-01T00:00:00.000", "2031-11-30T23:59:59.999"]);
  egal("intră doar conturile: fără subtotalul de clasă și fără „Toate conturile”", [b.conturi.length, b.conturi.some((c) => !/^\d/.test(c.cont))], [46, false]);
  egal("coloanele ajung la locul lor (401: SI 0/100, rulaj 50/400, total 50/500, SF 0/450)", b.conturi.find((c) => c.cont === "401"), { cont: "401", denumire: "Furnizori", siD: 0, siC: 100, rD: 50, rC: 400, tsD: 50, tsC: 500, sfD: 0, sfC: 450 });
  egal("totalul soldurilor finale: 450 debit, 450 credit", [b.totalSfD, b.totalSfC], [450, 450]);
  bine("nicio cerere nu e altceva decât citire (login, plan de conturi, balanță)", cereri.every((c) => ["/login", "/custAccounts/search", "/reporting/accountBalancePaginated"].includes(c.cale)));

  console.log("\n── Token expirat și server căzut ───────────────────────────");
  stare.expirat = true; cereri.length = 0;
  b = await SC.balanta({ de: "2031-01-01", la: "2031-11-30" });
  egal("la 401 se reface login-ul o singură dată și citirea merge", [b.conturi.length, cereri.filter((c) => c.cale === "/login").length], [46, 1]);
  stare.cad5xx = 2; cereri.length = 0;
  b = await SC.balanta({ de: "2031-01-01", la: "2031-11-30" });
  bine("două răspunsuri 503 la rând: reîncearcă și reușește", b.conturi.length === 46);
  stare.parolaBuna = "Schimbata"; stare.expirat = true;
  await SC.balanta({ de: "2031-01-01", la: "2031-11-30" }).then(() => bine("parola schimbată în SmartBill: eroare limpede", false), (e) => bine("parola schimbată în SmartBill: eroare limpede", e.cod === 401, e.message));
  stare.parolaBuna = "Parola!Buna";
  await SC.conecteaza("conta@test.ro", stare.parolaBuna, "Sbc Admin");
  egal("reconectarea păstrează firma aleasă", (await SC.stare()).firma.custCompanyId, "501");

  console.log("\n── Pagina și salvarea în Balanțe istorice ──────────────────");
  r = await cer("get", "/configurari/smartbill-conta", AGENT, { query: {} });
  bine("pagina e doar a administratorului", r.cod === 403);
  r = await cer("get", "/configurari/smartbill-conta", ADMIN, { query: {} });
  bine("deschisă simplu, pagina arată starea și nu cere nimic de la SmartBill", r.cod === 200 && r.corp.includes("data-stare-conta") && r.corp.includes("conectat") && !r.corp.includes("data-balanta-api") && !r.corp.includes(stare.parolaBuna) && !/JWT-\d/.test(r.corp));
  r = await cer("get", "/configurari/smartbill-conta", ADMIN, { query: { citeste: "1", de: "2031-01-01", la: "2031-11-30" } });
  bine("„Citește balanța” arată conturile și că balanța se închide", r.corp.includes("data-balanta-api") && r.corp.includes("46 conturi") && r.corp.includes("se închide") && r.corp.includes("data-salveaza-balanta"));
  r = await cer("post", "/configurari/smartbill-conta/balanta", AGENT, { body: { de: "2031-01-01", la: "2031-11-30" } });
  bine("un agent nu salvează balanțe", Number(unul(`SELECT COUNT(*) FROM balante_snapshot WHERE eticheta = '2031-01-01 → 2031-11-30'`)) === 0);
  r = await cer("post", "/configurari/smartbill-conta/balanta", ADMIN, { body: { de: "2031-01-01", la: "2031-11-30" } });
  const rand = q(`SELECT cont, si_c, r_d, r_c, ts_c, sf_c, fisier, data_de_la, data_pana FROM balante_snapshot WHERE eticheta = '2031-01-01 → 2031-11-30' AND cont = '401'`)[0];
  egal("balanța ajunge în Balanțe istorice, cu eticheta ca la fișier", [/ok=/.test(unde(r)), Number(unul(`SELECT COUNT(*) FROM balante_snapshot WHERE eticheta = '2031-01-01 → 2031-11-30'`)), rand && [Number(rand.si_c), Number(rand.r_d), Number(rand.r_c), Number(rand.ts_c), Number(rand.sf_c), rand.fisier, rand.data_de_la, rand.data_pana]], [true, 46, [100, 50, 400, 500, 450, "SmartBill Conta, prin API", "2031-01-01", "2031-11-30"]]);
  await cer("post", "/configurari/smartbill-conta/balanta", ADMIN, { body: { de: "2031-01-01", la: "2031-11-30" } });
  egal("a doua salvare înlocuiește, nu dublează", Number(unul(`SELECT COUNT(*) FROM balante_snapshot WHERE eticheta = '2031-01-01 → 2031-11-30'`)), 46);
  egal("anul întreg capătă eticheta „Anul 2031”", SC.eticheta("2031-01-01", "2031-12-31"), "Anul 2031");

  console.log("\n── Deconectarea ────────────────────────────────────────────");
  await cer("post", "/configurari/smartbill-conta/deconecteaza", ADMIN, {});
  egal("contul, parola și tokenul dispar din ERP", [set("sbconta_user"), set("sbconta_parola"), set("sbconta_jwt"), (await SC.stare()).conectat], [null, null, null, false]);

  inapoi();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { inapoi(); } catch (_) {} process.exit(1); });
