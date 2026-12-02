"use strict";
// Rezervarea stocului pe o comandă, până la o dată aleasă.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „În comenzi deschise, rezervarea cu «rezervă
// stocul» să întrebe perioada și se introduce data până când se rezervă.
// Rezervarea scoate din stoc automat marfa și o repune la loc dacă se
// anulează rezervarea."
//
// CE APĂRĂ:
//   • fără dată, cu dată trecută sau prea îndepărtată nu se rezervă nimic;
//   • rezervarea ține până la sfârșitul zilei alese (ora României);
//   • cât ține, marfa nu mai e liberă pentru altă comandă — și se vede până
//     când, de cine, în Depozit, în Vânzări și în „Stoc la zi";
//   • eliberată, expirată sau cu comanda anulată, marfa e iar liberă;
//   • comanda plecată la client nu mai ține rezervare;
//   • paleții nu se mișcă: stocul fizic e același înainte și după.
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
for (const m of ["warehouse", "comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const RZC = require(path.join(RAD, "lib", "rezervare-comanda.js"));
const WH = require(path.join(RAD, "modules", "warehouse.js"));
const SP = require(path.join(RAD, "lib", "stoc-produse.js"));
const DEP = { id: 99011, nume: "Rztest Depozit", rol: "depozit" };
const AGENT = { id: 99012, nume: "Rztest Agent", rol: "vanzari" };
const ADMIN = { id: 99013, nume: "Rztest Admin", rol: "admin" };
const P = 99021, PR = 99041, K1 = 99031, K2 = 99032;
function curata() {
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 99011 AND 99019`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM ct_palet_linii WHERE produs_id = ${PR}`);
  q(`DELETE FROM ct_paleti WHERE cod = 'RZT-PAL-1'`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1}, ${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1}, ${K2})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 99011 AND 99019`);
}
const rez = (k) => q(`SELECT cantitate, expira_la, stare, creata_de FROM rezervari_stoc WHERE comanda_id = ${k} ORDER BY id`);
const active = (k) => rez(k).filter((x) => x.stare === "activa");
const mesaj = (r) => decodeURIComponent(unde(r).split("=").slice(1).join("="));
const linia = async (k) => (await WH.potrivire(k)).linii[0];
const stocFizic = async () => (await WH.stocPeProduse()).get(PR) || 0;

(async () => {
  console.log("── Data ─────────────────────────────────────────────────────");
  const ACUM = Date.parse("2026-12-02T10:00:00Z");
  egal("ține până la sfârșitul zilei alese, pe ora României (iarna 21:59:59 UTC, vara 20:59:59 UTC)", [RZC.panaCand("2026-12-05", ACUM), RZC.sfarsitulZilei("2026-07-05")], [{ ok: true, zi: "2026-12-05", expira: "2026-12-05 21:59:59" }, "2026-07-05 20:59:59"]);
  egal("azi e bine; ieri, o dată lipsă, una scrisă aiurea sau una peste 90 de zile, nu", ["2026-12-02", "2026-12-01", "", "05.12.2026", "2026-02-31x", "2027-06-01"].map((x) => RZC.panaCand(x, ACUM).ok), [true, false, false, false, false, false]);
  egal("aproape de miezul nopții la București (22:30 UTC), „azi” e deja ziua următoare", [RZC.aziRo(Date.parse("2026-12-02T22:30:00Z")), RZC.panaCand("2026-12-02", Date.parse("2026-12-02T22:30:00Z")).ok], ["2026-12-03", false]);
  egal("ziua în care expiră se citește înapoi la fel", [RZC.ziuaExpirarii("2026-12-05 21:59:59"), RZC.panaLaText("2026-07-05 20:59:59")], ["2026-12-05", "05.07.2026"]);
  const fm = RZC.formular({ comandaId: 7, esc: (x) => String(x), acum: ACUM });
  bine("căsuța cere data (obligatorie, de azi încolo, cel mult 90 de zile) și propune peste 3 zile", /name="pana_la" required min="2026-12-02" max="2027-03-02" value="2026-12-05"/.test(fm) && fm.includes("Rezervă stocul") && !/24 ?h/.test(fm), fm.slice(0, 400));
  bine("cu o rezervare deja făcută, arată data ei și butonul o schimbă", /value="2026-12-20"/.test(RZC.formular({ comandaId: 7, esc: String, acum: ACUM, activa: "2026-12-20 21:59:59" })) && RZC.formular({ comandaId: 7, esc: String, acum: ACUM, activa: "2026-12-20 21:59:59" }).includes("Schimbă data rezervării"));

  console.log("\n── Rezervarea ───────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99011,'Rztest Depozit','d.rz@test.ro','x','y','depozit'), (99012,'Rztest Agent','a.rz@test.ro','x','y','vanzari'), (99013,'Rztest Admin','m.rz@test.ro','x','y','admin')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Rztest Client SRL', 'RO990211', 'client')`);
  q(`INSERT INTO produse (id, denumire, unitate_masura) VALUES (${PR}, 'Rztest Folie', 'buc')`);
  const pal = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('RZT-PAL-1', ${PR}, 100, 'buc', 'marfa', '2026-11-01') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${pal}, ${PR}, 100, 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data) VALUES (${K1}, 'RZT-1', ${P}, ${AGENT.id}, ${AGENT.id}, 'noua', '2026-12-02'), (${K2}, 'RZT-2', ${P}, ${AGENT.id}, ${AGENT.id}, 'noua', '2026-12-02')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${PR}, 70, 1), (${K2}, ${PR}, 60, 1)`);
  const peste5 = RZC.plusZile(RZC.aziRo(), 5);

  egal("la început: 100 pe raft, ambele comenzi îl văd liber cât le trebuie", [await stocFizic(), (await linia(K1)).acoperit, (await linia(K2)).acoperit], [100, 70, 60]);
  let r = await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: {} });
  egal("fără dată nu se rezervă nimic, și se spune de ce", [active(K1).length, mesaj(r)], [0, "Alege data până la care rezervi stocul."]);
  r = await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: { pana_la: "2020-01-01" } });
  egal("nici cu o dată din trecut", [active(K1).length, /eroare=/.test(unde(r))], [0, true]);
  r = await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: { pana_la: peste5 } });
  egal("cu dată: 70 de bucăți rezervate până la sfârșitul zilei alese, pe numele celui care a rezervat", active(K1).map((x) => [Number(x.cantitate), x.expira_la, x.creata_de]), [[70, RZC.sfarsitulZilei(peste5), "Rztest Depozit"]]);
  bine("…și i se spune până când și că marfa a ieșit din stocul liber", unde(r).startsWith(`/depozit/comanda/${K1}?ok=`) && mesaj(r).includes(`Stoc rezervat până la ${RZC.ro(peste5)} inclusiv, pe 1 produs`) && mesaj(r).includes("se întoarce singură"), mesaj(r));
  egal("cealaltă comandă nu mai are liber decât restul: 30 din 60", [(await linia(K2)).acoperit, (await linia(K2)).blocat], [30, 70]);
  egal("comanda care a rezervat își vede marfa întreagă", (await linia(K1)).acoperit, 70);
  egal("paleții nu s-au mișcat: pe raft sunt tot 100", await stocFizic(), 100);

  r = await cer("get", `/depozit/comanda/${K1}`, DEP);
  bine("pagina comenzii din Depozit: „rezervat 70 până la data…, de cine”, căsuța de dată și butonul de eliberare", r.cod === 200 && new RegExp(`data-rezervat-pana>rezervat 70 până la ${RZC.ro(peste5).replace(/\./g, "\\.")}, de Rztest Depozit`).test(r.corp) && r.corp.includes('name="pana_la"') && r.corp.includes("Schimbă data rezervării") && r.corp.includes(`/depozit/comanda/${K1}/elibereaza`), (r.corp.match(/data-rezervat-pana>[^<]*/) || [])[0]);
  r = await cer("get", `/depozit/comanda/${K2}`, DEP);
  bine("comanda fără rezervare are doar căsuța de dată, fără „Eliberează”", r.corp.includes('name="pana_la"') && r.corp.includes(">Rezervă stocul<") && !r.corp.includes(`/depozit/comanda/${K2}/elibereaza`) && !/Rezervă stocul 24/.test(r.corp));
  const rand = (await SP.citeste({ vedeTot: true })).find((x) => Number(x.produs_id) === PR);
  const c1 = rand.promisPe.flatMap((p) => p.comenzi).find((c) => Number(c.comanda_id) === K1);
  const c2 = rand.promisPe.flatMap((p) => p.comenzi).find((c) => Number(c.comanda_id) === K2);
  egal("„Stoc la zi”: comanda rezervată poartă cât și până când; cealaltă, nu; cifrele rămân (100 pe stoc, 130 promis, nimic liber)", [c1.rezervat, RZC.ziuaExpirarii(c1.rezervat_pana), c2.rezervat_pana === undefined, rand.stoc, rand.promis, rand.disponibil], [70, peste5, true, 100, 130, 0]);

  const peste9 = RZC.plusZile(RZC.aziRo(), 9);
  await cer("post", `/depozit/comanda/${K1}/rezerva`, AGENT, { body: { pana_la: peste9, inapoi: "crm" } });
  egal("agentul schimbă data din Vânzări: o singură rezervare activă, cu data nouă", [active(K1).length, active(K1)[0].expira_la, rez(K1).filter((x) => x.stare === "inlocuita").length], [1, RZC.sfarsitulZilei(peste9), 1]);
  r = await cer("get", `/comenzi/${K1}`, AGENT, { query: { rezervare_ok: "Stoc rezervat" } });
  bine("pagina comenzii din Vânzări arată până când e rezervat și are aceeași căsuță de dată", r.cod === 200 && r.corp.includes(`Stoc rezervat până la ${RZC.ro(peste9)} inclusiv`) && r.corp.includes('name="pana_la"') && !/Rezervă stocul 24/.test(r.corp), r.cod);

  console.log("\n── Marfa se pune la loc ─────────────────────────────────────");
  r = await cer("post", `/depozit/comanda/${K1}/elibereaza`, DEP);
  egal("eliberată: nicio rezervare activă, cealaltă comandă are iar liber tot ce cere", [active(K1).length, (await linia(K2)).acoperit, mesaj(r)], [0, 60, "Rezervarea e eliberată: marfa s-a întors în stocul liber."]);
  await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: { pana_la: peste5 } });
  q(`UPDATE rezervari_stoc SET expira_la = '2026-01-01 21:59:59' WHERE comanda_id = ${K1} AND stare = 'activa'`);
  egal("data a trecut: rezervarea se stinge singură și marfa e iar liberă", [(await linia(K2)).acoperit, rez(K1).filter((x) => x.stare === "expirata").length], [60, 1]);
  await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: { pana_la: peste5 } });
  await cer("post", `/comenzi/${K1}/status`, ADMIN, { body: { status: "anulata" } });
  egal("comanda anulată: marfa ei rezervată se întoarce în stocul liber", [unul(`SELECT status FROM comenzi WHERE id = ${K1}`), (await linia(K2)).acoperit, active(K1).length, rez(K1)[rez(K1).length - 1].stare], ["anulata", 60, 0, "eliberata"]);
  r = await cer("post", `/depozit/comanda/${K1}/rezerva`, DEP, { body: { pana_la: peste5 } });
  egal("pe o comandă anulată nu se mai poate rezerva", [active(K1).length, /nu mai are ce rezerva/.test(mesaj(r))], [0, true]);
  await cer("post", `/depozit/comanda/${K2}/rezerva`, DEP, { body: { pana_la: peste5 } });
  q(`UPDATE comenzi SET status = 'in_livrare' WHERE id = ${K2}`);
  await WH.elibereazaExpirate();
  egal("comanda plecată la client nu mai ține rezervare (marfa a ieșit de-adevăratelea)", [active(K2).length, rez(K2)[rez(K2).length - 1].stare], [0, "consumata"]);
  egal("în tot acest timp, pe raft au rămas 100", await stocFizic(), 100);
  q(`UPDATE ct_palet_linii SET cantitate = 0 WHERE palet_id = ${pal}`); q(`UPDATE ct_paleti SET cantitate = 0 WHERE id = ${pal}`);
  q(`UPDATE comenzi SET status = 'noua' WHERE id = ${K2}`);
  r = await cer("post", `/depozit/comanda/${K2}/rezerva`, DEP, { body: { pana_la: peste5 } });
  egal("fără nimic pe stoc: nu rezervă și spune că n-a avut ce", [active(K2).length, /n-a fost ce rezerva/.test(mesaj(r))], [0, true]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
