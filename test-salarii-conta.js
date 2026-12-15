"use strict";
// Statele de salarii aduse din SmartBill Conta: totalurile lunii si salariatii, fara niciun CNP.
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
for (const m of ["salarii"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- corpul testului: statele de salarii aduse din SmartBill Conta ----
const SC = require("./lib/salarii-conta");
const F = 98731;
const ADMIN = { id: 98732, nume: "Sc Admin", rol: "admin" };
const FIN = { id: 98733, nume: "Sc Stefania", rol: "financiar" };
const A1 = 98741, A2 = 98742;
const LUNA = "2031-04";

function curata() {
  q(`DELETE FROM salarii WHERE angajat_id IN (${A1}, ${A2})`);
  q(`DELETE FROM salarii_state_conta WHERE firma_id = ${F}`);
  q(`DELETE FROM angajati WHERE id IN (${A1}, ${A2})`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id}, ${FIN.id})`);
  q(`DELETE FROM firme WHERE id = ${F}`);
}

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F}, 'Sc Firma SRL', 'RO98731', 0, 1)`);
  for (const u of [ADMIN, FIN]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'sc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO angajati (id, nume, functie, firma_id, activ) VALUES (${A1}, 'Sc Ionescu Maria-Ana', 'Contabil', ${F}, 1), (${A2}, 'Sc Popa Ștefan', 'Operator', ${F}, 1)`);
  let r;
  const stat = (extra) => Object.assign({ firma: F, luna: LUNA, zile: 21, salariati: 3, cost_total: 30675, nete: 17550, cas: 7500, cass: 3000, impozit: 1950, cas_angajator: 0, cam: 675, definitiv: 0,
    angajati: [
      { nume: "IONESCU MARIA-ANA SC", functie: "Contabil", brut: 12000, cas: 3000, cass: 1200, impozit: 780, net: 7020 },
      { nume: "sc popa stefan", functie: "Operator", brut: 8000, cas: 2000, cass: 800, impozit: 520, net: 4680 },
      { nume: "Sc Necunoscut Vasile", functie: "Șofer", brut: 10000, cas: 2500, cass: 1000, impozit: 650, net: 5850 },
    ] }, extra || {});

  console.log("\n── Statul adus din Conta ───────────────────────────────────");
  r = await SC.importa(stat());
  egal("statul se scrie: doi salariați găsiți după nume (oricum ar fi scris), unul negăsit e spus", [r.ok, r.potriviti, r.nepotriviti, r.definitiv, r.rescris], [true, 2, ["Sc Necunoscut Vasile"], 0, false]);
  egal("salariatul primește brutul, reținerile și netul din stat", q(`SELECT salariu_brut, cas, cass, impozit, salariu_net, platit FROM salarii WHERE angajat_id = ${A1} AND luna = '${LUNA}'`).map((x) => Object.values(x).map(Number))[0], [12000, 3000, 1200, 780, 7020, 0]);
  egal("totalurile lunii sunt ținute pe firmă și lună", q(`SELECT zile, salariati, cost_total, nete, cam, definitiv, pe_angajati, nepotriviti FROM salarii_state_conta WHERE firma_id = ${F} AND luna = '${LUNA}'`).map((x) => [Number(x.zile), Number(x.salariati), Number(x.cost_total), Number(x.nete), Number(x.cam), Number(x.definitiv), Number(x.pe_angajati), x.nepotriviti])[0], [21, 3, 30675, 17550, 675, 0, 2, "Sc Necunoscut Vasile"]);

  q(`UPDATE salarii SET platit = 1 WHERE angajat_id = ${A1} AND luna = '${LUNA}'`);
  r = await SC.importa(stat({ definitiv: 1, nete: 17600 }));
  egal("statul blocat în Conta rescrie pe cel nedefinitiv și devine definitiv; „plătit” nu se pierde", [r.ok, r.definitiv, r.rescris, Number(unul(`SELECT nete FROM salarii_state_conta WHERE firma_id = ${F} AND luna = '${LUNA}'`)), Number(unul(`SELECT platit FROM salarii WHERE angajat_id = ${A1} AND luna = '${LUNA}'`)), Number(unul(`SELECT COUNT(*) FROM salarii_state_conta WHERE firma_id = ${F}`))], [true, 1, true, 17600, 1, 1]);
  r = await SC.importa(stat({ definitiv: 0, nete: 1 }));
  bine("un stat definitiv nu se rescrie cu unul nedefinitiv", r.ok === false && /definitiv/.test(r.eroare) && Number(unul(`SELECT nete FROM salarii_state_conta WHERE firma_id = ${F} AND luna = '${LUNA}'`)) === 17600, JSON.stringify(r));

  console.log("\n── Ce nu intră ─────────────────────────────────────────────");
  r = await SC.importa(stat({ luna: "2031-05", angajati: [{ nume: "Sc Popa Ștefan 1" + "850101" + "123456", brut: 8000, net: 4680 }, { nume: "Sc Ionescu Maria-Ana", brut: 5000, net: 9000 }] }));
  egal("un rând cu un șir de 13 cifre (CNP) e aruncat, iar unul cu netul peste brut la fel; statul lunii rămâne", [r.ok, r.potriviti, r.respinse.length, Number(unul(`SELECT COUNT(*) FROM salarii WHERE angajat_id IN (${A1}, ${A2}) AND luna = '2031-05'`))], [true, 0, 2, 0]);
  bine("nicăieri în ce s-a scris nu e un șir de 13 cifre", !/\d{13}/.test(JSON.stringify(q(`SELECT * FROM salarii_state_conta WHERE firma_id = ${F}`))));
  egal("fără cost total, cu luna scrisă greșit sau cu o firmă care nu există nu se scrie nimic", [(await SC.importa(stat({ luna: "2031-06", cost_total: 0 }))).ok, (await SC.importa(stat({ luna: "06.2031" }))).ok, (await SC.importa(stat({ firma: 987999 }))).ok, Number(unul(`SELECT COUNT(*) FROM salarii_state_conta WHERE firma_id = ${F}`))], [false, false, false, 2]);
  egal("numele se compară fără diacritice, fără majuscule și în orice ordine", [SC.cheieNume("OERU VALENTIN"), SC.cheieNume("Valentin Oeru"), SC.cheieNume("Ștefan-Ion POPA")], ["oeru valentin", "oeru valentin", "ion popa stefan"]);

  console.log("\n── Rutele ──────────────────────────────────────────────────");
  r = await cer("post", "/salarii/import-conta", ADMIN, { body: stat({ luna: "2031-07", definitiv: 1 }) });
  bine("administratorul predă un stat prin rută și primește rezultatul ca JSON", r.cod === 200 && JSON.parse(r.corp).ok === true && JSON.parse(r.corp).potriviti === 2, r.cod + " " + String(r.corp).slice(0, 200));
  r = await cer("post", "/salarii/import-conta", ADMIN, { body: { date: JSON.stringify(stat({ luna: "2031-08" })) } });
  bine("merge și din formular, cu JSON-ul în câmpul „date”", r.cod === 200 && JSON.parse(r.corp).ok === true, r.cod + " " + String(r.corp).slice(0, 200));
  r = await cer("post", "/salarii/import-conta", FIN, { body: stat({ luna: "2031-09" }) });
  bine("doar administratorul poate preda un stat", r.cod === 403 && Number(unul(`SELECT COUNT(*) FROM salarii_state_conta WHERE firma_id = ${F} AND luna = '2031-09'`)) === 0, r.cod);
  r = await cer("get", "/salarii/conta.json", ADMIN, { query: { firma: String(F) } });
  const st = JSON.parse(r.corp).state;
  egal("lista de state aduse spune luna și dacă e definitiv, cea mai nouă întâi", st.map((x) => [x.luna, x.definitiv]), [["2031-08", false], ["2031-07", true], ["2031-05", false], ["2031-04", true]]);
  r = await cer("get", "/salarii", FIN, { query: {} });
  bine("pagina Salarizare arată statele aduse din Conta, cu starea lor", r.cod === 200 && r.corp.includes("State de salarii din SmartBill Conta") && r.corp.includes("definitiv") && r.corp.includes("negăsiți în ERP: Sc Necunoscut Vasile"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
