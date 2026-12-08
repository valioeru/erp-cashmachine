"use strict";
// Organigrama și fișele de post (Vali, 08.12.2026; lib/organigrama.js, modules/organigrama.js).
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
for (const m of ["organigrama"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const O = require(path.join(RAD, "lib", "organigrama.js"));
const VALI = { id: 1, nume: "Vali", rol: "admin" };
const FIN = { id: 99712, nume: "Orgtest Financiar", rol: "financiar" };
const F1 = 99721, F2 = 99722, A1 = 99731, A2 = 99732, A3 = 99733, A4 = 99734;
const C = "/angajati/organigrama";
let pastrate = [];
function curata() {
  q(`DELETE FROM organigrama_pozitii WHERE nume LIKE 'Orgtest%' OR angajat_id IN (${A1}, ${A2}, ${A3}, ${A4})`);
  q(`DELETE FROM angajati WHERE id IN (${A1}, ${A2}, ${A3}, ${A4})`);
  q(`DELETE FROM firme WHERE id IN (${F1}, ${F2})`);
}
const poz = (nume) => q(`SELECT * FROM organigrama_pozitii WHERE nume = ?`, [nume])[0];
(async () => {
  curata();
  // Organigrama reală (dacă e) se pune deoparte, ca testul să pornească de la gol.
  pastrate = q("SELECT * FROM organigrama_pozitii");
  q("DELETE FROM organigrama_pozitii");
  q(`INSERT INTO firme (id, nume, cui, culoare, in_grup, implicita, operationala) VALUES (${F1}, 'Orgtest Cash', 'ORG-1', '#1f3a5f', 1, 0, 1), (${F2}, 'Orgtest Warehouse', 'ORG-2', '#0a7', 1, 0, 1)`);
  q(`INSERT INTO angajati (id, nume, functie, firma_id, activ) VALUES (${A1}, 'Orgtest Ana', 'Contabil', ${F1}, 1), (${A2}, 'Orgtest Bogdan', 'Șef depozit', ${F2}, 1), (${A3}, 'Orgtest Călin', 'Manipulant', ${F2}, 1), (${A4}, 'Orgtest Plecat', 'Șofer', ${F1}, 0)`);

  console.log("── Prima deschidere ─────────────────────────────────────────");
  let r = await cer("get", C, FIN);
  bine("cine nu e administrator vede pagina, dar nu se seamănă nimic și n-are unelte", r.cod === 200 && q("SELECT id FROM organigrama_pozitii").length === 0 && !r.corp.includes("data-org-adauga"), r.cod);
  r = await cer("get", C, VALI);
  const v = poz("Valentin Oeru"), f = poz("Florentin Udrea");
  bine("la prima deschidere a administratorului: Vali e vârful, Florentin Udrea e adjunct sub el, nu e pe stat", v && f && !v.parinte_id && Number(f.parinte_id) === Number(v.id) && Number(f.extern) === 1 && f.functie === "Director adjunct", JSON.stringify([v, f]));
  bine("pagina arată arborele, angajații nepuși de la amândouă firmele (fără cel ieșit) și formularul pentru cine nu e pe stat", r.corp.includes("data-org-arbore") && r.corp.includes("Orgtest Cash (1)") && r.corp.includes("Orgtest Warehouse (2)") && r.corp.includes("Orgtest Ana") && !r.corp.includes("Orgtest Plecat") && r.corp.includes("data-org-extern") && r.corp.includes("nu e pe stat"), r.cod);
  await cer("get", C, VALI);
  egal("a doua deschidere nu mai seamănă nimic", q("SELECT id FROM organigrama_pozitii").length, 2);

  console.log("── Adăugare și mutare ───────────────────────────────────────");
  r = await cer("post", `${C}/adauga`, FIN, { body: { angajat_id: String(A1), parinte_id: String(f.id) } });
  bine("doar administratorul construiește organigrama", r.cod === 403 && !poz("Orgtest Ana"), r.cod);
  r = await cer("post", `${C}/adauga`, VALI, { body: { angajat_id: [String(A1), String(A2), String(A3)], parinte_id: String(f.id) } });
  bine("trei angajați, de la două firme, puși deodată sub Florentin", /ok=3/.test(unde(r)) && [A1, A2, A3].every((a) => Number(q(`SELECT parinte_id FROM organigrama_pozitii WHERE angajat_id = ${a}`)[0].parinte_id) === Number(f.id)), unde(r));
  r = await cer("post", `${C}/adauga`, VALI, { body: { angajat_id: String(A1), parinte_id: String(v.id) } });
  bine("același angajat nu intră de două ori", /eroare=/.test(unde(r)) && q(`SELECT id FROM organigrama_pozitii WHERE angajat_id = ${A1}`).length === 1, unde(r));
  r = await cer("post", `${C}/adauga`, VALI, { body: { nume: "Orgtest Consultant", functie: "Consultant extern", firma_id: String(F1), parinte_id: String(v.id) } });
  const ext = poz("Orgtest Consultant");
  bine("o persoană care nu e pe stat se scrie de mână", ext && Number(ext.extern) === 1 && Number(ext.parinte_id) === Number(v.id) && Number(ext.firma_id) === F1, unde(r));
  const ana = poz("Orgtest Ana"), bog = poz("Orgtest Bogdan"), cal = poz("Orgtest Călin");
  r = await cer("post", `${C}/${cal.id}/muta`, VALI, { body: { parinte_id: String(bog.id) } });
  egal("Călin mutat sub Bogdan", Number(poz("Orgtest Călin").parinte_id), Number(bog.id));
  r = await cer("post", `${C}/${f.id}/muta`, VALI, { body: { parinte_id: String(cal.id) } });
  bine("un șef nu poate fi pus sub cineva din subordinea lui", /eroare=/.test(unde(r)) && Number(poz("Florentin Udrea").parinte_id) === Number(v.id), unde(r));
  r = await cer("post", `${C}/${bog.id}/muta`, VALI, { body: { parinte_id: String(bog.id) } });
  bine("nici sub el însuși", /eroare=/.test(unde(r)), unde(r));
  r = await cer("post", `${C}/${ana.id}/editeaza`, VALI, { body: { nume: "Orgtest Ana", functie: "Contabil-șef", ordine: "5" } });
  egal("funcția din organigramă se poate scrie altfel decât pe stat", [poz("Orgtest Ana").functie, Number(poz("Orgtest Ana").ordine)], ["Contabil-șef", 5]);
  r = await cer("get", C, VALI);
  const html = r.corp;
  bine("arborele: Vali → Florentin → (Ana, Bogdan → Călin); firma fiecăruia se vede", html.indexOf("Valentin Oeru") < html.indexOf("Florentin Udrea") && html.indexOf("Orgtest Bogdan") < html.indexOf("Orgtest Călin") && html.includes("Contabil-șef") && html.includes("Orgtest Warehouse") && (html.match(/data-org-om="/g) || []).length === 6, "");
  bine("toți sunt puși: lista celor nepuși e goală", html.includes("Toți angajații activi sunt deja în organigramă"), "");

  console.log("── Fișa postului ────────────────────────────────────────────");
  r = await cer("get", `${C}/${bog.id}/fisa`, VALI);
  bine("fișa arată titularul, firma, cui se subordonează și pe cine are în subordine, plus cele opt secțiuni", r.cod === 200 && r.corp.includes("data-fisa-cap") && r.corp.includes("Florentin Udrea") && r.corp.includes("Orgtest Călin") && O.SECTIUNI.every(([c]) => r.corp.includes(`name="${c}"`)), r.cod);
  r = await cer("post", `${C}/${bog.id}/fisa`, FIN, { body: { fp_scop: "x" } });
  egal("fișa o scrie doar administratorul", r.cod, 403);
  r = await cer("post", `${C}/${bog.id}/fisa`, VALI, { body: { fp_scop: "Conduce depozitul.", fp_sarcini: "Recepții\nInventar lunar" } });
  const b2 = poz("Orgtest Bogdan");
  bine("fișa se salvează, cu cine și când", /fisa\?ok=1$/.test(unde(r)) && b2.fp_scop === "Conduce depozitul." && /Inventar lunar/.test(b2.fp_sarcini) && b2.fisa_actualizata_de === "Vali" && Boolean(b2.fisa_actualizata_la), JSON.stringify(b2));
  r = await cer("get", C, FIN);
  bine("în arbore se vede cine are fișă și cine nu", r.corp.includes('data-org-fisa="are"') && r.corp.includes('data-org-fisa="lipsa"'), "");
  r = await cer("get", `${C}/${bog.id}/fisa`, FIN);
  bine("cine nu e administrator citește fișa, fără s-o poată schimba", r.corp.includes("Conduce depozitul.") && !r.corp.includes("<textarea"), "");

  console.log("── Scoatere ─────────────────────────────────────────────────");
  r = await cer("post", `${C}/${bog.id}/scoate`, VALI);
  bine("scos Bogdan: Călin urcă la Florentin", !poz("Orgtest Bogdan") && Number(poz("Orgtest Călin").parinte_id) === Number(f.id), unde(r));
  r = await cer("get", C, VALI);
  bine("Bogdan apare iar la „nepuși”", r.corp.includes("data-org-adauga") && r.corp.includes("Orgtest Bogdan"), "");

  q("DELETE FROM organigrama_pozitii");
  curata();
  for (const p of pastrate) q(`INSERT INTO organigrama_pozitii (${Object.keys(p).join(", ")}) VALUES (${Object.keys(p).map(() => "?").join(", ")})`, Object.values(p).map((x) => (x !== null && /^-?\d+$/.test(String(x)) && String(x).length < 10 ? Number(x) : x)));
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nToate verificările au trecut.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
