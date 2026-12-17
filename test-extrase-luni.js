"use strict";
// EXTRASELE DE CONT PE LUNI, în Financiar → Extrase (lib/extrase-luni.js).
//
// CE A CERUT VALI, 17.12.2026: „Extrasele pe lună să fie afișate pe luni, în
// Financiar, parsate deja, pe fiecare bancă și pe cele două firme; când adaug
// unul nou nu se suprascriu sumele… începe doar cu decembrie 2026."
//
// CE APĂRĂ:
//   • lunile încep cu decembrie 2026; o lună dinainte nu se poate cere;
//   • sumele lunii vin din tranzacții, nu de pe extrase: două extrase suprapuse
//     (1–15 și 1–17) nu dublează și nu suprascriu nimic;
//   • soldul de început, soldul de la capătul urcat și verificarea „se închide";
//   • zilele lipsă din lună; extrasele cu gol între ele;
//   • pagina: fiecare firmă (și cea fără niciun extras), fiecare cont, cu
//     tranzacțiile; filtrul pe firmă; meniul Financiar are „Extrase".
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
for (const m of ["banca"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const EL = require(path.join(RAD, "lib", "extrase-luni.js"));
const ADMIN = { id: 99901, nume: "El Admin", rol: "admin" };
const F1 = 99911, F2 = 99912;
const C1 = "RO00TEST0000EL00000001", C2 = "RO00TEST0000EL00000002";
function curata() {
  q(`DELETE FROM tranzactii_banca WHERE cont IN ('${C1}', '${C2}')`);
  q(`DELETE FROM extrase_banca WHERE cont IN ('${C1}', '${C2}')`);
  q(`DELETE FROM firme WHERE id IN (${F1}, ${F2}, 99913)`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}

(async () => {
  console.log("── Lunile ───────────────────────────────────────────────────");
  egal("încep cu decembrie 2026, cea mai nouă întâi", [EL.luni("2026-12-17"), EL.luni("2027-02-03")], [["2026-12"], ["2027-02", "2027-01", "2026-12"]]);
  egal("o lună dinainte sau o prostie: se ia luna la zi", [EL.lunaBuna("2026-11", "2027-01-05"), EL.lunaBuna("abc", "2027-01-05"), EL.lunaBuna("2026-12", "2027-01-05")], ["2027-01", "2027-01", "2026-12"]);

  console.log("\n── Socoteala unui cont ──────────────────────────────────────");
  const E1 = { de_la: "2026-12-01", pana_la: "2026-12-15", sold_initial: 100, sold_final: 150 };
  const E2 = { de_la: "2026-12-01", pana_la: "2026-12-17", sold_initial: 100, sold_final: 140 };
  const T = [{ data: "2026-12-03", suma: 80 }, { data: "2026-12-10", suma: -30 }, { data: "2026-12-16", suma: -10 }];
  let s = EL.socoteste({ extrase: [E1], tranzactii: T.slice(0, 2), luna: "2026-12", azi: "2026-12-20" });
  egal("un extras 1–15: sold 100 → 150, încasări 80, plăți 30, se închide; lipsesc 16–19", [s.soldInceput, s.soldCapat, s.incasari, s.plati, s.acoperit, s.verificare.bun, s.goluri], [100, 150, 80, 30, "2026-12-15", true, [{ de_la: "2026-12-16", pana_la: "2026-12-19" }]]);
  s = EL.socoteste({ extrase: [E1, E2], tranzactii: T, luna: "2026-12", azi: "2026-12-20" });
  egal("al doilea extras, suprapus (1–17): nimic dublat, nimic suprascris — încasări tot 80, plăți 40, sold 140, se închide", [s.incasari, s.plati, s.tranzactii, s.soldInceput, s.soldCapat, s.acoperit, s.verificare.bun, s.extrase.length], [80, 40, 3, 100, 140, "2026-12-17", true, 2]);
  s = EL.socoteste({ extrase: [E1, { de_la: "2026-12-18", pana_la: "2026-12-19", sold_initial: 1, sold_final: 2 }], tranzactii: T, luna: "2026-12", azi: "2026-12-21" });
  egal("gol între extrase: urcat fără gol doar până pe 15; lipsesc 16–17 și 20", [s.acoperit, s.goluri], ["2026-12-15", [{ de_la: "2026-12-16", pana_la: "2026-12-17" }, { de_la: "2026-12-20", pana_la: "2026-12-20" }]]);
  s = EL.socoteste({ extrase: [E1], tranzactii: [{ data: "2026-12-03", suma: 80 }], luna: "2026-12", azi: "2026-12-20" });
  egal("lipsește o tranzacție: nu se închide, cu diferența", [s.verificare.bun, s.verificare.socotit, s.verificare.diferenta], [false, 180, 30]);
  s = EL.socoteste({ extrase: [{ de_la: "2026-12-01", pana_la: "2026-12-31", sold_initial: 5, sold_final: 5 }], tranzactii: [], luna: "2026-12", azi: "2027-01-10" });
  egal("luna întreagă urcată, fără mișcări", [s.completa, s.goluri.length, s.verificare.bun], [true, 0, true]);
  s = EL.socoteste({ extrase: [{ de_la: "2026-11-01", pana_la: "2026-11-30", sold_initial: 1, sold_final: 77 }], tranzactii: [], luna: "2026-12", azi: "2026-12-05" });
  egal("fără extras pe lună: soldul de început vine de la extrasul lunii trecute; lipsește tot până ieri", [s.soldInceput, s.extrase.length, s.goluri], [77, 0, [{ de_la: "2026-12-01", pana_la: "2026-12-04" }]]);

  console.log("\n── Pagina ───────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, 'El Admin', 'el@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO firme (id, nume, cui, in_grup, implicita) VALUES (${F1}, 'Eltest Firma Unu SRL', 'RO99911', 1, 0), (${F2}, 'Eltest Warehouse All SRL', 'RO99912', 1, 0), (99913, 'Eltest Alta Firma SRL', 'RO99913', 1, 0)`);
  q(`INSERT INTO extrase_banca (firma_id, titular, banca, cont, valuta, de_la, pana_la, sold_initial, sold_final, tranzactii, fisier, urcat_la) VALUES
      (${F1}, 'Eltest Firma Unu SRL', 'BRD', '${C1}', 'RON', '2026-12-01', '2026-12-15', 1000, 1500.5, 2, 'a.pdf', '2026-12-15 08:00'),
      (${F1}, 'Eltest Firma Unu SRL', 'BRD', '${C1}', 'RON', '2026-12-01', '2026-12-16', 1000, 1400.5, 3, 'b.pdf', '2026-12-17 08:00'),
      (${F1}, 'Eltest Firma Unu SRL', 'BCR', '${C2}', 'EUR', '2026-12-01', '2026-12-16', 10, 10, 0, 'c.csv', '2026-12-17 08:00')`);
  q(`INSERT INTO tranzactii_banca (data, suma, descriere, cont, firma_id, partener_nume, amprenta, status) VALUES
      ('2026-12-03', 800.5, 'Eltest incasare factura 1', '${C1}', ${F1}, 'Eltest Client SRL', 'eltest-1', 'nepotrivita'),
      ('2026-12-10', -300, 'Eltest plata furnizor', '${C1}', ${F1}, 'Eltest Furnizor SRL', 'eltest-2', 'nepotrivita'),
      ('2026-12-16', -100, 'Eltest comision', '${C1}', ${F1}, NULL, 'eltest-3', 'nepotrivita')`);
  const d = await EL.peLuna("2026-12", "2026-12-17");
  const f1 = d.firme.find((f) => Number(f.firma.id) === F1), f2 = d.firme.find((f) => Number(f.firma.id) === F2);
  egal("firma cu două conturi la două bănci; cea fără extrase apare și ea, goală", [f1.conturi.map((c) => [c.banca, c.valuta, c.incasari, c.plati, c.soldInceput, c.soldCapat, c.verificare.bun, c.extrase.length]), f2.conturi.length], [[["BCR", "EUR", 0, 0, 10, 10, true, 1], ["BRD", "RON", 800.5, 400, 1000, 1400.5, true, 2]], 0]);
  let r = await cer("get", "/financiar/extrase", ADMIN, { query: { luna: "2026-12", firma: String(F1) } });
  bine("pagina firmei: conturile pe bănci, cu soldurile, „se închide la ban” și tranzacțiile", r.cod === 200 && r.corp.includes(`data-extras-cont="${C1}"`) && r.corp.includes(`data-extras-cont="${C2}"`) && r.corp.includes("data-extras-se-inchide") && r.corp.includes("Eltest Client SRL") && r.corp.includes("Eltest plata furnizor") && r.corp.includes("Extrasele urcate (2)"), r.cod);
  bine("…filtrul pe firmă o ascunde pe cealaltă; totalul în lei nu adună și contul în EUR", !r.corp.includes(`data-extras-firma="${F2}"`) && /Încasări în lei<\/div><div class="value">[^<]*800,50/.test(r.corp), (r.corp.match(/data-extrase-sumar[\s\S]{0,400}/) || [""])[0]);
  r = await cer("get", "/financiar/extrase", ADMIN, { query: {} });
  bine("fără filtru: firma cu extrase și Warehouse All (care spune că n-are încă); altă firmă din grup fără extrase nu apare; meniul Financiar are „Extrase”; se poate urca de aici", r.corp.includes(`data-extras-firma="${F2}"`) && r.corp.includes("data-extras-fara-conturi") && !r.corp.includes('data-extras-firma="99913"') && r.corp.includes('href="/financiar/extrase"') && r.corp.includes('name="inapoi" value="extrase"'), r.cod);
  r = await cer("get", "/financiar/extrase", ADMIN, { query: { luna: "2026-11" } });
  bine("noiembrie 2026 nu se poate cere: se arată luna la zi", r.cod === 200 && !r.corp.includes("noiembrie 2026"), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
