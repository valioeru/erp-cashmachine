"use strict";
// Comanda: livrată și/sau facturată.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „Când se emite factură pe o comandă din ERP, să
// se actualizeze automat statusul în facturat pe comanda respectivă." Întrebat
// când și ce se întâmplă cu cele deja livrate: „doar la validare" și „final e
// livrată și facturată; altfel poate fi facturată nelivrată sau livrată
// nefacturată".
//
// CE APĂRĂ:
//   • validarea facturii face comanda facturată — singură, fără alt buton;
//   • comanda deja livrată rămâne livrată și devine „livrată și facturată";
//   • comanda neplecată trece pe „facturată · nelivrată", iar când se livrează
//     ajunge tot la „livrată și facturată" (factura nu se uită pe drum);
//   • o factură ciornă, nevalidată, NU face comanda facturată: „livrată ·
//     nefacturată";
//   • anularea facturii scoate „facturată" de pe comandă, dacă nu i-a rămas
//     altă factură validată;
//   • la pornire, comenzile care au deja o factură bună primesc „facturată"
//     (și ciornele plecate deja în SmartBill, care au număr fiscal).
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
for (const m of ["facturi", "comenzi", "warehouse"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const CS = require(path.join(RAD, "lib", "comenzi-stari.js"));
const FIN = { id: 98911, nume: "Financiar Cf", rol: "financiar" };
const AGENT = { id: 98912, nume: "Agent Cf", rol: "vanzari" };
const ADMIN = { id: 98913, nume: "Admin Cf", rol: "admin" };
const P = 98921, K1 = 98931, K2 = 98932, K3 = 98933, K4 = 98934;
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 98911 AND 98919`);
  q(`DELETE FROM miscari_stoc WHERE document_ref LIKE 'Factura CFT %'`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`UPDATE comenzi SET factura_id = NULL WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K1}, ${K2}, ${K3}, ${K4})`);
  q(`DELETE FROM comenzi WHERE partener_id = ${P}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 98911 AND 98919`);
}
const comanda = (id) => q(`SELECT status, facturata_la FROM comenzi WHERE id = ${id}`)[0];
const ciorna = (k) => Number(unul(`INSERT INTO facturi (partener_id, comanda_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ) VALUES (${P}, ${k}, 'vanzare', 'CFT', 'ciorna', '2026-12-02', ${AGENT.id}, ${AGENT.id}, 1) RETURNING id`));
const curat = (h) => String(h).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

(async () => {
  console.log("── Eticheta ─────────────────────────────────────────────────");
  egal("cele trei stări spuse de Vali, plus drumul dintre ele",
    [{ status: "livrata", facturata_la: "2026-12-02 10:00:00" }, { status: "livrata" }, { status: "facturata", facturata_la: "x" }, { status: "facturata" }, { status: "in_livrare", facturata_la: "x" }, { status: "in_livrare" }, { status: "livrata_partial" }, { status: "gata_livrare" }, { status: "noua", facturata_la: "" }].map(CS.textComenzii),
    ["livrată și facturată", "livrată · nefacturată", "facturată · nelivrată", "facturată · nelivrată", "în livrare · facturată", "în livrare · nefacturată", "livrată parțial · nefacturată", "gata de livrare", "nouă"]);
  bine("pe pagină: finalul e o singură insignă; celelalte au a doua insignă, mică", /data-livrata-facturata>livrată și facturată</.test(CS.etichetaComenzii({ status: "livrata", facturata_la: "x" })) && /data-nefacturata[^>]*>nefacturată</.test(CS.etichetaComenzii({ status: "livrata" })) && /data-nelivrata[^>]*>nelivrată</.test(CS.etichetaComenzii({ status: "facturata" })) && /data-facturata[^>]*>facturată</.test(CS.etichetaComenzii({ status: "in_livrare", facturata_la: "x" })));
  egal("o comandă care nu e nici livrată, nici facturată arată ca până acum", CS.etichetaComenzii({ status: "gata_livrare" }), CS.eticheta("gata_livrare"));
  // Facturată parțial (Vali, 09.12.2026).
  const FP = { decizie_agent: "facturat_partial", facturata_la: "2026-12-09 10:00:00" };
  egal("facturată parțial: se vede lângă orice stare; dispare când restul e facturat sau factura nu e încă validată",
    [CS.textComenzii({ status: "livrata_partial", ...FP }), CS.textComenzii({ status: "in_stoc_depozit", ...FP }), CS.textComenzii({ status: "livrata", ...FP }), CS.textComenzii({ status: "livrata", ...FP, factura_id: 5 }), CS.textComenzii({ status: "livrata_partial", decizie_agent: "facturat_partial" })],
    ["livrată parțial · facturată parțial", CS.TEXTE.in_stoc_depozit + " · facturată parțial", "livrată · facturată parțial", "livrată și facturată", "livrată parțial · nefacturată"]);
  bine("insigna „facturată parțial”", /data-facturata-partial/.test(CS.etichetaComenzii({ status: "livrata_partial", ...FP })) && !/data-facturata-partial/.test(CS.etichetaComenzii({ status: "livrata", ...FP, factura_id: 5 })));

  console.log("\n── Validarea facturii ───────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (98911,'Financiar Cf','f.cf@test.ro','x','y','financiar'), (98912,'Agent Cf','a.cf@test.ro','x','y','vanzari'), (98913,'Admin Cf','d.cf@test.ro','x','y','admin')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Cftest Client SRL', 'RO989211', 'client')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data) VALUES (${K1}, 'CFT-1', ${P}, ${AGENT.id}, ${AGENT.id}, 'livrata', '2026-12-01'), (${K2}, 'CFT-2', ${P}, ${AGENT.id}, ${AGENT.id}, 'gata_livrare', '2026-12-01'), (${K3}, 'CFT-3', ${P}, ${AGENT.id}, ${AGENT.id}, 'livrata', '2026-12-01'), (${K4}, 'CFT-4', ${P}, ${AGENT.id}, ${AGENT.id}, 'livrata', '2026-12-01')`);

  const f1 = ciorna(K1);
  let r = await cer("get", `/comenzi/${K1}`, ADMIN);
  bine("comandă livrată, cu factura încă ciornă: „livrată” + „nefacturată”", r.cod === 200 && /data-nefacturata/.test(r.corp) && !/data-livrata-facturata/.test(r.corp), r.cod);
  await cer("post", `/facturi/${f1}/valideaza`, FIN);
  egal("financiarul validează factura: comanda rămâne livrată și e, de acum, facturată", [comanda(K1).status, Boolean(comanda(K1).facturata_la), CS.textComenzii(comanda(K1))], ["livrata", true, "livrată și facturată"]);
  r = await cer("get", `/comenzi/${K1}`, ADMIN);
  bine("…și pagina comenzii o arată „livrată și facturată”", /data-livrata-facturata>livrată și facturată</.test(r.corp));

  const f2 = ciorna(K2);
  await cer("post", `/facturi/${f2}/valideaza`, FIN);
  egal("comandă gata de livrare, factură validată: „facturată · nelivrată”", [comanda(K2).status, Boolean(comanda(K2).facturata_la), CS.textComenzii(comanda(K2))], ["facturata", true, "facturată · nelivrată"]);
  await cer("post", `/comenzi/${K2}/status`, ADMIN, { body: { status: "in_livrare" } });
  egal("…pleacă la client: „în livrare · facturată”", [comanda(K2).status, CS.textComenzii(comanda(K2))], ["in_livrare", "în livrare · facturată"]);
  await cer("post", `/comenzi/${K2}/status`, ADMIN, { body: { status: "livrata" } });
  egal("…și ajunge: „livrată și facturată” — factura nu s-a pierdut pe drum", [comanda(K2).status, CS.textComenzii(comanda(K2))], ["livrata", "livrată și facturată"]);
  r = await cer("get", "/comenzi", ADMIN, { query: { de_la: "2026-12-01", pana_la: "2026-12-01" } });
  bine("lista comenzilor arată la fel: două „livrată și facturată”, două „nefacturată”", (r.corp.match(/data-livrata-facturata/g) || []).length === 2 && (r.corp.match(/data-nefacturata/g) || []).length === 2, [(r.corp.match(/data-livrata-facturata/g) || []).length, (r.corp.match(/data-nefacturata/g) || []).length]);

  console.log("\n── Anularea facturii ────────────────────────────────────────");
  await cer("post", `/facturi/${f1}/anuleaza`, FIN);
  egal("factura anulată: comanda rămâne livrată, dar nu mai e facturată", [comanda(K1).status, comanda(K1).facturata_la, CS.textComenzii(comanda(K1))], ["livrata", null, "livrată · nefacturată"]);
  const f2b = ciorna(K2);
  await cer("post", `/facturi/${f2b}/valideaza`, FIN);
  await cer("post", `/facturi/${f2b}/anuleaza`, FIN);
  egal("comanda cu două facturi validate, din care una anulată, rămâne facturată", [Boolean(comanda(K2).facturata_la), CS.textComenzii(comanda(K2))], [true, "livrată și facturată"]);

  console.log("\n── La pornire: comenzile facturate dinainte ─────────────────");
  const sqlDb = fs.readFileSync(path.join(RAD, "lib", "db.js"), "utf8");
  const completare = (sqlDb.match(/UPDATE comenzi c SET facturata_la = x\.cand[\s\S]*?x\.cand IS NOT NULL/) || [""])[0];
  bine("completarea rulează la pornire (indreptariPunctuale), iar coloana ei e în migrare", completare.length > 200 && sqlDb.indexOf("async function indreptariPunctuale") < sqlDb.indexOf(completare) && sqlDb.indexOf("ADD COLUMN IF NOT EXISTS facturata_la") > 0);
  const f3 = ciorna(K3);            // ciornă plecată în SmartBill înainte de 18.11: are număr fiscal
  q(`UPDATE facturi SET smartbill_sync_la = '2026-11-18 09:00:00', smartbill_serie = 'CSHM', smartbill_numar = '3418' WHERE id = ${f3}`);
  ciorna(K4);                        // ciornă simplă, nevalidată
  q(`UPDATE comenzi SET facturata_la = NULL WHERE id = ${K2}`);   // facturată validată, dar fără semn (de dinainte)
  q(completare);
  egal("primește „facturată”: comanda cu factură validată și cea cu ciorna deja în SmartBill; cea cu ciornă simplă, nu; cea cu factura anulată, nu",
    [K2, K3, K4, K1].map((k) => Boolean(comanda(k).facturata_la)), [true, true, false, false]);
  egal("…data e a facturii (validarea sau plecarea în SmartBill)", comanda(K3).facturata_la, "2026-11-18 09:00:00");
  const inainte = comanda(K2).facturata_la;
  q(completare);
  egal("rulată încă o dată nu schimbă nimic", comanda(K2).facturata_la, inainte);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
