"use strict";
// Comenzile de mostre (Vali, 09.12.2026; lib/comanda-mostre.js).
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
for (const m of ["comenzi", "proforme", "ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const CMO = require(path.join(RAD, "lib", "comanda-mostre.js"));
const CS = require(path.join(RAD, "lib", "comenzi-stari.js"));
const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const ADMIN = { id: 98901, nume: "Mo Admin", rol: "admin" };
const AGENT = { id: 98902, nume: "Mo Agent", rol: "vanzari" };
const PCL = 98911, PR = 98921, K1 = 98931, K2 = 98932, PAL1 = 98941, PAL2 = 98942;
function curata() {
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (${PAL1},${PAL2})`);
  q(`DELETE FROM ct_paleti WHERE id IN (${PAL1},${PAL2})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${PCL}`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${AGENT.id})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1},${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id})`);
}
const cmd = (id) => q(`SELECT status, mostre FROM comenzi WHERE id = ${id}`)[0];
const ies = (pal) => q(`SELECT destinatie, consum_motiv, consum_solicitant FROM ct_iesiri WHERE palet_id = ${pal}`)[0];

(async () => {
  curata();
  for (const u of [ADMIN, AGENT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'mo${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Mo Client SRL', 'client', 'RO11223355')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'MO-1', 'Mo folie', 'kg')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id) VALUES (${K1}, ${PCL}, 'MO-K1', 'noua', ${AGENT.id}), (${K2}, ${PCL}, 'MO-K2', 'noua', ${AGENT.id})`);
  for (const k of [K1, K2]) q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${k}, ${PR}, 10, 5)`);
  let r;

  console.log("\n── Bifa ────────────────────────────────────────────────────");
  await CMO.marcheaza(K1, { mostre_camp: "1", mostre: "1" });
  egal("comanda bifată e de mostre", Number(cmd(K1).mostre), 1);
  await CMO.marcheaza(K1, {});
  egal("o salvare fără câmpul bifei n-o schimbă", Number(cmd(K1).mostre), 1);
  await CMO.marcheaza(K2, { mostre_camp: "1" });
  egal("comanda nebifată nu e de mostre", Number(cmd(K2).mostre), 0);
  q(`UPDATE comenzi SET facturata_la = '2026-12-09 10:00:00' WHERE id = ${K2}`);
  await CMO.marcheaza(K2, { mostre_camp: "1", mostre: "1" });
  egal("o comandă deja facturată nu devine de mostre", Number(cmd(K2).mostre), 0);
  q(`UPDATE comenzi SET facturata_la = NULL WHERE id = ${K2}`);
  r = await cer("get", "/comenzi/nou", ADMIN);
  bine("formularul de comandă nouă are bifa „Comandă de mostre”", r.cod === 200 && r.corp.includes("data-comanda-mostre") && r.corp.includes('name="mostre"'), r.cod);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("pagina comenzii de mostre are banda", r.cod === 200 && r.corp.includes("data-comanda-de-mostre"), r.cod);
  r = await cer("get", `/comenzi/${K2}`, AGENT);
  bine("comanda obișnuită n-are banda", r.cod === 200 && !r.corp.includes("data-comanda-de-mostre"), r.cod);

  console.log("\n── Nu se facturează, nu primește proformă ──────────────────");
  r = await cer("get", `/comenzi/${K1}/facturare`, ADMIN);
  bine("pagina de facturare refuză, cu explicația", r.cod === 200 && r.corp.includes("data-refuz-mostre") && r.corp.includes("e de mostre"), r.cod);
  for (const cale of ["facturare", "factureaza", "factureaza-partial"]) {
    r = await cer("post", `/comenzi/${K1}/${cale}`, ADMIN, { body: {} });
    bine(`POST /${cale}: refuz, nicio factură`, r.corp.includes("data-refuz-mostre") && Number(unul(`SELECT COUNT(*) FROM facturi WHERE comanda_id = ${K1}`)) === 0, r.cod);
  }
  r = await cer("post", `/comenzi/${K1}/proforma`, ADMIN, { body: {} });
  bine("proforma: refuz", /eroare_proforma=/.test(unde(r)) && /mostre/.test(decodeURIComponent(unde(r))), unde(r).slice(0, 140));
  r = await cer("get", `/comenzi/${K2}/facturare`, ADMIN);
  bine("comanda obișnuită nu e refuzată ca mostre", !r.corp.includes("data-refuz-mostre"), r.cod);

  console.log("\n── Ieșirea din depozit e și bon de consum ──────────────────");
  q(`INSERT INTO ct_paleti (id, cod, produs_id, produs_text, cantitate, um, data_intrare) VALUES (${PAL1}, 'MO-PAL-1', ${PR}, 'Mo folie', 10, 'kg', '2026-11-01'), (${PAL2}, 'MO-PAL-2', ${PR}, 'Mo folie', 10, 'kg', '2026-11-01')`);
  q(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, creat_de) VALUES (${PAL1}, 'comanda', ${K1}, '2026-12-09 12:00:00', 'test'), (${PAL2}, 'comanda', ${K2}, '2026-12-09 12:00:00', 'test')`);
  await IC.dupaIesire(K1, ADMIN);
  await IC.dupaIesire(K2, ADMIN);
  const i1 = ies(PAL1), i2 = ies(PAL2);
  bine("ieșirea pe comanda de mostre: rămâne pe comandă și primește motivul și solicitantul", i1.destinatie === "comanda" && /Mostre pentru Mo Client SRL — comanda MO-K1/.test(i1.consum_motiv || "") && i1.consum_solicitant === "Mo Agent", JSON.stringify(i1));
  egal("ieșirea pe comanda obișnuită nu devine bon de consum", [i2.consum_motiv, i2.consum_solicitant], [null, null]);
  r = await cer("get", "/stocuri/ct-park/consum", ADMIN, { query: {} });
  bine("raportul „Consum intern” arată bonul de mostre, nu și ieșirea obișnuită", r.cod === 200 && r.corp.includes("Mostre pentru Mo Client SRL") && !r.corp.includes("MO-PAL-2"), r.cod);

  console.log("\n── Eticheta stării ─────────────────────────────────────────");
  egal("livrată, de mostre: „livrată · mostre”, nu „nefacturată”", CS.textComenzii({ status: "livrata", mostre: 1 }), "livrată · mostre");
  bine("insigna „mostre”", CS.etichetaComenzii({ status: "livrata", mostre: 1 }).includes("data-mostre") && !CS.etichetaComenzii({ status: "livrata", mostre: 1 }).includes("nefacturat"));
  egal("comanda obișnuită livrată rămâne „nefacturată”", CS.textComenzii({ status: "livrata" }), "livrată · nefacturată");

  console.log("\n── Trecută la mostre după ce a plecat (Vali, 18.12.2026) ──");
  // K2 a plecat ca o comandă obișnuită: livrată, nefacturată.
  q(`UPDATE comenzi SET status = 'livrata' WHERE id = ${K2}`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K1},${K2})`);
  const FIN = { id: ADMIN.id, nume: "Mo Financiar", rol: "financiar" };
  egal("înainte: „livrată · nefacturată”", CS.textComenzii(q(`SELECT * FROM comenzi WHERE id = ${K2}`)[0]), "livrată · nefacturată");
  r = await cer("get", `/comenzi/${K2}`, AGENT, { query: {} });
  bine("agentul nu are butonul", r.cod === 200 && !r.corp.includes("data-sunt-mostre"), r.cod);
  r = await cer("post", `/comenzi/${K2}/mostre`, AGENT, { body: { mostre: "1" } });
  bine("…și nici nu poate trece comanda la mostre", /mostre_eroare=/.test(unde(r)) && Number(cmd(K2).mostre) === 0, unde(r));
  r = await cer("get", `/comenzi/${K2}`, ADMIN, { query: {} });
  bine("administratorul are butonul „Sunt mostre” pe comanda nefacturată", r.corp.includes("data-sunt-mostre") && !r.corp.includes("data-nu-sunt-mostre"));
  r = await cer("post", `/comenzi/${K2}/mostre`, FIN, { body: { mostre: "1" } });
  bine("financiarul o trece la mostre", /mostre_ok=/.test(unde(r)) && Number(cmd(K2).mostre) === 1, unde(r));
  const dupa = q(`SELECT * FROM comenzi WHERE id = ${K2}`)[0];
  egal("…acum apare „livrată · mostre”, nu „nefacturată”", [CS.textComenzii(dupa), CS.etichetaComenzii(dupa).includes("data-mostre"), CS.etichetaComenzii(dupa).includes("nefacturat")], ["livrată · mostre", true, false]);
  bine("…ieșirea ei din depozit a devenit bon de consum de mostre", /Mostre pentru Mo Client SRL — comanda MO-K2/.test(ies(PAL2).consum_motiv || ""), JSON.stringify(ies(PAL2)));
  egal("…cu urmă în istoricul comenzii", q(`SELECT ce, nou, utilizator_nume FROM comenzi_istoric WHERE comanda_id = ${K2}`).map((x) => [x.ce, x.nou, x.utilizator_nume]), [["mostre", "comandă de mostre (nu se facturează)", "Mo Financiar"]]);
  r = await cer("get", `/comenzi/${K2}`, ADMIN, { query: {} });
  bine("pagina: banner de mostre și butonul de întoarcere", r.corp.includes("data-comanda-de-mostre") && r.corp.includes("data-nu-sunt-mostre") && !r.corp.includes("data-sunt-mostre"));
  r = await cer("post", `/comenzi/${K2}/mostre`, ADMIN, { body: { mostre: "1" } });
  bine("a doua oară nu schimbă nimic și nu scrie iar în istoric", /mostre_ok=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM comenzi_istoric WHERE comanda_id = ${K2}`)) === 1);
  r = await cer("post", `/comenzi/${K2}/mostre`, ADMIN, { body: { mostre: "0" } });
  egal("greșeală: înapoi la comandă obișnuită, iar ieșirea nu mai e bon de consum", [Number(cmd(K2).mostre), CS.textComenzii(q(`SELECT * FROM comenzi WHERE id = ${K2}`)[0]), ies(PAL2).consum_motiv], [0, "livrată · nefacturată", null]);
  q(`UPDATE comenzi SET facturata_la = '2026-12-18 10:00:00' WHERE id = ${K2}`);
  r = await cer("post", `/comenzi/${K2}/mostre`, ADMIN, { body: { mostre: "1" } });
  bine("comanda deja facturată nu se trece la mostre", /mostre_eroare=/.test(unde(r)) && /factur/.test(decodeURIComponent(unde(r))) && Number(cmd(K2).mostre) === 0, unde(r));
  r = await cer("get", `/comenzi/${K2}`, ADMIN, { query: {} });
  bine("…și nici nu are butonul", !r.corp.includes("data-sunt-mostre"));
  q(`UPDATE comenzi SET facturata_la = NULL, status = 'anulata' WHERE id = ${K2}`);
  r = await cer("post", `/comenzi/${K2}/mostre`, ADMIN, { body: { mostre: "1" } });
  bine("nici comanda anulată", /mostre_eroare=/.test(unde(r)) && Number(cmd(K2).mostre) === 0);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${K1},${K2})`);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
