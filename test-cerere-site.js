"use strict";
// Cererile din formularul de pe cashmachine.ro ajung task în ERP.
// PostgreSQL real (baza de test de pe 5433), prin ruta adevărată.
//
// CE A CERUT VALI, 06.12.2026: „pune ca și task la unul din agenții de vânzări
// în ERP, cu prioritate maximă, și să apară pop-up că a primit o cerere de pe
// site la care să răspundă azi. Dacă nu e o cerere de vânzări să meargă la
// Mirella, tot task cu prioritate de răspuns azi."
//
// CE APĂRĂ:
//   • fără cheie sau cu o cheie greșită, ruta refuză și nu scrie nimic;
//   • o cerere de vânzare face un task urgent, cu termen azi (ziua României),
//     la un agent de vânzări activ, și îi lasă un pop-up care duce la task;
//   • agenții le primesc pe rând; cel inactiv nu primește;
//   • „Altceva" / „Something else" merge la Mirella, tot urgent, tot azi;
//   • aceeași cerere trimisă de două ori nu face două taskuri;
//   • o cerere fără nume, mesaj sau email bun e refuzată;
//   • fără Mirella activă, cererea ajunge la administrator, nu se pierde;
//   • ruta e în lista celor publice din server.js (altfel ar da în /login).
const path = require("path");
const fs = require("fs");
const Module = require("module");
const { execFileSync } = require("child_process");
const assert = require("assert");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, { PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp" });
const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
function q(sql, p) {
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  const out = execFileSync("psql", ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", "SELECT COALESCE(json_agg(x), '[]') FROM (" + s.replace(/;\s*$/, "") + ") x"], { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out.trim() || "[]");
}
function exec(sql, p) {
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  const out = execFileSync("psql", ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const id = parseInt(out.trim().split("\n")[0], 10);
  return Number.isFinite(id) ? [{ id }] : [];
}

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
const eSelect = (s) => /^\s*SELECT/i.test(s);
db.prepare = (sql) => ({
  all: async (...p) => (eSelect(sql) ? q(sql, p) : exec(sql, p)),
  get: async (...p) => (eSelect(sql) ? q(sql, p) : exec(sql, p))[0] || null,
  run: async (...p) => { exec(sql, p); return {}; },
});

const rute = { post: {} };
const router = { get: () => {}, post: (p, h) => { rute.post[p] = h; }, put: () => {}, delete: () => {}, options: () => {} };
require(path.join(RAD, "modules", "cerere-site.js")).register(router);
const cerere = require(path.join(RAD, "lib", "cerere-site.js"));

async function trimite(corp, cheie) {
  const o = { cod: 0, corp: "" };
  const res = { writeHead: (c) => { o.cod = c; }, end: (b) => { o.corp = b || ""; } };
  await rute.post["/api/cerere-site"]({ req: { headers: cheie === undefined ? {} : { "x-cheie-site": cheie } }, res, body: corp });
  return { cod: o.cod, j: JSON.parse(o.corp) };
}

// Cheia adevărată nu stă în cod; testul își pune amprenta lui.
const CHEIE = "cheie-de-test";
const sursa = fs.readFileSync(path.join(RAD, "lib", "cerere-site.js"), "utf8");
assert(/AMPRENTA_CHEIE = "[0-9a-f]{64}"/.test(sursa), "în cod stă doar amprenta cheii");
assert(!cerere.cheieBuna(CHEIE), "o cheie oarecare nu trece");

let trecute = 0;
const ok = (c, m) => { assert(c, m); trecute++; };

(async () => {
  // Tabelele de care are nevoie ruta, din schema adevărată.
  const schema = fs.readFileSync(path.join(RAD, "lib", "db.js"), "utf8");
  for (const t of ["utilizatori", "taskuri", "anunturi_utilizator"]) {
    q("SELECT 1"); // conexiunea merge
  }
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", `
    DROP TABLE IF EXISTS anunturi_utilizator, taskuri, utilizatori CASCADE;
    CREATE TABLE utilizatori (id SERIAL PRIMARY KEY, nume TEXT, email TEXT, rol TEXT, activ INTEGER DEFAULT 1);
    CREATE TABLE taskuri (id SERIAL PRIMARY KEY, titlu TEXT NOT NULL, descriere TEXT, tip TEXT NOT NULL DEFAULT 'general', prioritate TEXT NOT NULL DEFAULT 'normala',
      status TEXT NOT NULL DEFAULT 'deschis', scadenta TEXT, atribuit_lui INTEGER, creat_de INTEGER, grup_cheie TEXT);
    CREATE TABLE anunturi_utilizator (id SERIAL PRIMARY KEY, utilizator_id INTEGER NOT NULL, titlu TEXT NOT NULL, mesaj TEXT, legatura TEXT, eticheta_legatura TEXT, cheie TEXT, de_la INTEGER, creat_la TEXT, vazut_la TEXT);
    INSERT INTO utilizatori (nume, rol, activ) VALUES ('Sef Admin','admin',1),('Agent Unu','vanzari',1),('Agent Doi','vanzari',1),('Agent Plecat','vanzari',0),('Mirella Test','financiar',1);
  `], { env: ENV });
  // Coloana nouă vine din migrarea adevărată din lib/db.js.
  const mig = schema.match(/ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS cerere_site TEXT;\nCREATE INDEX[^\n]+\n/);
  ok(mig, "migrarea coloanei cerere_site e în schemă");
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", mig[0]], { env: ENV });

  const baza = { nume: "Ion Client", firma: "Ambalaje SRL", email: "ion@client.ro", telefon: "0700", subiect: "Ofertă de preț pentru produse", mesaj: "Vreau 500 de cutii." };

  // 1. Fără cheie / cu cheie greșită.
  ok((await trimite(baza)).cod === 403, "fără cheie: refuzat");
  ok((await trimite(baza, "alta")).cod === 403, "cheie greșită: refuzat");
  ok(q("SELECT COUNT(*)::int AS n FROM taskuri")[0].n === 0, "refuzul nu scrie nimic");

  // De aici, cu cheia de test.
  cerere.cheieBuna = (k) => k === CHEIE;

  // 2. Cerere de vânzare.
  let r = await trimite(baza, CHEIE);
  ok(r.cod === 200 && r.j.ok && r.j.task > 0, "cererea de vânzare e primită");
  let t = q("SELECT t.*, u.nume AS om, u.rol FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE t.id = ?", [r.j.task])[0];
  ok(t.prioritate === "urgenta", "prioritate maximă");
  ok(t.scadenta === cerere.aziBucuresti(), "termen azi, ziua României");
  ok(t.rol === "vanzari" && t.om === "Agent Unu", "merge la un agent de vânzări");
  ok(/Ion Client \(Ambalaje SRL\)/.test(t.titlu) && /ion@client\.ro/.test(t.descriere) && /500 de cutii/.test(t.descriere) && /0700/.test(t.descriere), "taskul poartă datele cererii");
  let a = q("SELECT * FROM anunturi_utilizator WHERE utilizator_id = ?", [t.atribuit_lui]);
  ok(a.length === 1 && /cerere de pe site/.test(a[0].titlu) && /azi/.test(a[0].mesaj) && a[0].legatura === "/taskuri/" + t.id, "pop-up la agent, cu legătura la task");

  // 3. Aceeași cerere încă o dată: fără task nou.
  const r2 = await trimite(baza, CHEIE);
  ok(r2.j.task === r.j.task && q("SELECT COUNT(*)::int AS n FROM taskuri")[0].n === 1, "aceeași cerere nu se dublează");

  // 4. Pe rând: a doua la celălalt agent, a treia iar la primul; cel inactiv, niciodată.
  r = await trimite(Object.assign({}, baza, { mesaj: "A doua cerere." }), CHEIE);
  ok(q("SELECT u.nume FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE t.id = ?", [r.j.task])[0].nume === "Agent Doi", "a doua merge la celălalt agent");
  r = await trimite(Object.assign({}, baza, { mesaj: "A treia cerere.", subiect: "Branding, printing, wraps", limba: "en" }), CHEIE);
  t = q("SELECT t.descriere, u.nume FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE t.id = ?", [r.j.task])[0];
  ok(t.nume === "Agent Unu", "a treia se întoarce la primul");
  ok(/engleză/.test(t.descriere), "cererea în engleză e însemnată");
  ok(q("SELECT COUNT(*)::int AS n FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE u.activ = 0")[0].n === 0, "agentul inactiv nu primește");

  // 5. Altceva -> Mirella.
  for (const s of ["Altceva", "Something else"]) {
    r = await trimite(Object.assign({}, baza, { subiect: s, mesaj: "Caut un loc de muncă. " + s }), CHEIE);
    t = q("SELECT t.prioritate, t.scadenta, u.nume FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE t.id = ?", [r.j.task])[0];
    ok(t.nume === "Mirella Test" && t.prioritate === "urgenta" && t.scadenta === cerere.aziBucuresti(), s + ": la Mirella, urgent, azi");
  }
  ok(q("SELECT COUNT(*)::int AS n FROM anunturi_utilizator a JOIN utilizatori u ON u.id = a.utilizator_id WHERE u.nume = 'Mirella Test'")[0].n === 2, "Mirella primește pop-up");

  // 6. Cereri incomplete.
  ok((await trimite(Object.assign({}, baza, { email: "nu-e-email" }), CHEIE)).cod === 400, "email greșit: refuzat");
  ok((await trimite(Object.assign({}, baza, { mesaj: "  " }), CHEIE)).cod === 400, "fără mesaj: refuzat");
  ok((await trimite(Object.assign({}, baza, { nume: "" }), CHEIE)).cod === 400, "fără nume: refuzat");

  // 7. Fără Mirella activă: la administrator.
  exec("UPDATE utilizatori SET activ = 0 WHERE nume = 'Mirella Test'");
  r = await trimite(Object.assign({}, baza, { subiect: "Altceva", mesaj: "Fără Mirella." }), CHEIE);
  ok(q("SELECT u.rol FROM taskuri t JOIN utilizatori u ON u.id = t.atribuit_lui WHERE t.id = ?", [r.j.task])[0].rol === "admin", "fără Mirella: la administrator");

  // 8. Ruta e publică în server.js și modulul e înregistrat.
  const server = fs.readFileSync(path.join(RAD, "server.js"), "utf8");
  ok(/RUTE_PUBLICE = new Set\(\[[^\]]*"\/api\/cerere-site"/.test(server), "ruta e în RUTE_PUBLICE");
  ok(/require\("\.\/modules\/cerere-site"\)\.register\(router\)/.test(server), "modulul e înregistrat");

  console.log("test-cerere-site: " + trecute + " verificări trecute");
})().catch((e) => { console.error("PICAT:", e.message); process.exit(1); });
