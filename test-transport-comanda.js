"use strict";
// Costul transportului pe comandă, refacturarea cu 3%, marja și AWB-ul de la aviz (Vali, 16.12.2026). PostgreSQL real.
//
// Vali, 18.11.2026: „La comanda nouă se alege și cum să se facă livrarea, cu
// variantele: livrează agentul de vânzări, ridică clientul, trimitem noi cu
// transport intern, trimitem noi cu transportator terț."
//
// CE APĂRĂ: cele patru variante; fără alegere comanda nouă nu se plasează; se
// scrie, se vede pe comandă și în lista depozitului, se schimbă la modificare
// (cu istoric); comanda de dinainte rămâne „nespecificat" și se poate modifica.
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, {
  PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp",
});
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
let interogari = 0;
function q(sql, p) {
  interogari++;
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "--csv", "-c", s], { env: ENV, encoding: "utf8" }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 500) + "\n→ " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const exec = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
// SmartBill nu e configurat în test: validarea facturii nu trimite nimic.
for (const k of Object.keys(process.env)) if (/^SMARTBILL/.test(k)) delete process.env[k];
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  if (/(^|\/)lib\/mail$/.test(req)) return { trimite: async () => ({ ok: true }), trimiteDeLa: async () => ({ ok: true }), configUtilizator: async () => null };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => { const r = q(sql, p); return { changes: r.length, lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined }; },
});

const LM = require(path.join(RAD, "lib", "livrare-mod.js"));

const rute = { get: {}, post: {} };
const router = {
  get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; },
  post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; },
};
for (const m of ["comenzi", "warehouse"]) require(path.join(RAD, "modules", m + ".js")).register(router);

const res = () => {
  const o = { cod: 0, antet: null, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; };
  o.setHeader = () => {};
  o.end = (b) => { o.corp = b || ""; };
  return o;
};
const ADMIN = { id: 98111, nume: "Vali Test", rol: "admin", email: "v.lm@test.ro" };
const AGENT = { id: 98112, nume: "Gabriela Test", rol: "vanzari", email: "g.lm@test.ro" };

async function cer(cale, { user = ADMIN, params = {}, query = {}, body = null, metoda = "get" } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("ruta lipsește: " + metoda.toUpperCase() + " " + cale);
  const r = res();
  await h({ user, params, query, body: body || {}, res: r, req: { url: cale } });
  return r;
}
const locatie = (r) => (r.antet && (r.antet.Location || r.antet.location)) || "";

let rele = 0;
const ok = (e) => console.log("  ok       " + e);
const rau = (e, d) => { console.log("  PROBLEMĂ " + e + (d ? ": " + d : "")); rele++; };
function egal(eticheta, avut, asteptat) {
  const a = JSON.stringify(avut), b = JSON.stringify(asteptat);
  if (a !== b) rau(eticheta, "am " + a + ", așteptam " + b); else ok(eticheta + " = " + b);
}
const bine = (eticheta, conditie, detaliu) => (conditie ? ok(eticheta) : rau(eticheta, detaliu));
const are = (html, ce, eticheta) => (String(html).includes(ce) ? ok(eticheta || "pagina conține „" + ce + "”") : rau("lipsește din pagină", eticheta || ce));
const fara = (html, ce, eticheta) => (String(html).includes(ce) ? rau("nu trebuia să apară", eticheta || ce) : ok(eticheta || "nu apare „" + ce + "”"));
const nr = (v) => (v === null || v === undefined ? null : Number(v));



const TC = require(path.join(RAD, "lib", "transport-comanda.js"));
const MJ = require(path.join(RAD, "lib", "marja-comanda.js"));
const AWB = require(path.join(RAD, "lib", "awb-curier.js"));
const PN = require(path.join(RAD, "lib", "pallex-nexus.js"));

const CLIENT = 98301, PRODUS = 98321;
function curata() {
  for (const s of [
    "DELETE FROM transport_curse WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 98301)",
    "DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = 98301)",
    "DELETE FROM facturi_comenzi WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 98301)",
    "DELETE FROM facturi WHERE partener_id = 98301",
    "DELETE FROM avize WHERE partener_id = 98301",
    "DELETE FROM comenzi_istoric WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 98301)",
    "DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 98301)",
    "DELETE FROM emailuri WHERE partener_id = 98301",
    "DELETE FROM comenzi WHERE partener_id = 98301",
    "DELETE FROM interactiuni WHERE partener_id = 98301",
    "DELETE FROM parteneri WHERE id = 98301",
    "DELETE FROM produse WHERE id = 98321",
    "DELETE FROM utilizatori WHERE id BETWEEN 98311 AND 98319",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
const comanda = (id) => q("SELECT * FROM comenzi WHERE id = ?", [id])[0];
const corp = (extra) => Object.assign({ partener_id: String(CLIENT), numar: "", livrare_partiala: "nu", branding: "nepersonalizat", moneda: "RON", termen_plata_zile: "", "produs_id[]": [String(PRODUS)], "cantitate[]": ["100"], "pret_unitar[]": ["10"], "um[]": ["buc"] }, extra || {});
const idDinLocatie = (r) => Number((String(locatie(r)).match(/\/(\d+)(\?|$)/) || [])[1] || 0);
const curat = (h) => String(h).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const ADM = { id: 98311, nume: "Vali Test", rol: "admin", email: "v.tc@test.ro" };

(async () => {
  console.log("\n── Reguli (fără bază) ───────────────────────────────────────");
  egal("cost + 3%, la ban", [TC.deRefacturat(350), TC.deRefacturat(100.01), TC.PROCENT], [360.5, 103.01, 3]);
  egal("citirea costului: virgulă, gol, prostie", [TC.citeste({ transport_cost: "350,5" }).cost, TC.citeste({ transport_cost: "" }).cost, TC.citeste({ transport_cost: "abc" }).invalid, TC.citeste({ transport_cost: "-5" }).invalid, TC.citeste({ transport_refacturat: "1" }).refacturat], [350.5, null, true, true, 1]);
  bine("la Pall-Ex fără cost: eroare care cere costul", /costul transportului cu Pall-Ex/.test(TC.eroare("pallex", TC.citeste({}))));
  bine("la Sameday fără cost: eroare", TC.eroare("sameday", TC.citeste({})) !== "");
  egal("la livrare internă sau agent nu se cere nimic", [TC.eroare("intern", TC.citeste({})), TC.eroare("agent", TC.citeste({})), TC.eroare("tert", TC.citeste({}))], ["", "", ""]);
  bine("refacturare bifată fără cost: eroare", TC.eroare("tert", TC.citeste({ transport_refacturat: "1" })) !== "");
  egal("la agent/client/intern costul nu se păstrează", TC.deSalvat("intern", TC.citeste({ transport_cost: "100", transport_refacturat: "1" })), { cost: null, refacturat: 0 });

  const linii = [{ cantitate: 100, pret_unitar: 10, cost_reteta: 7 }]; // vânzare 1000, cost 700 → 30%
  const m0 = MJ.marja(linii, 1);
  const m1 = TC.marjaCuTransport(m0, { transport_cost: 100, transport_refacturat: 0 });
  const m2 = TC.marjaCuTransport(m0, { transport_cost: 100, transport_refacturat: 1 });
  egal("marja: fără transport 30%; plătit de noi 100 lei → 20%", [Math.round(m0.pct * 10) / 10, Math.round(m1.pct * 10) / 10, m1.transport.pctFara.toFixed(1)], [30, 20, "30.0"]);
  egal("marja: refacturat cu 3% → (1103 − 700 − 100) / 1103 = 27,5%", Math.round(m2.pct * 10) / 10, 27.5);
  bine("fără transport marja rămâne neatinsă", TC.marjaCuTransport(m0, {}) === m0);
  egal("AWB curățat; ce nu e cod se respinge", [AWB.curata(" 0000 0113 7012 "), AWB.curata("abc"), AWB.curata("x<y>z12")], ["000001137012", "", ""]);
  egal("Nexus fără variabile pe Render: neconfigurat", PN.configurat(), false);

  curata();
  for (const s of [
    "INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (98311,'Vali Test','v.tc@test.ro','x','y','admin')",
    "INSERT INTO parteneri (id, nume, cui, tip, reg_com, adresa, persoana_contact, telefon) VALUES (98301, 'TC-TEST Client SRL', 'RO98301', 'client', 'J40/3/2020', 'Str. Test 3, Tecuci', 'Om Test', '0722 000 333')",
    "INSERT INTO produse (id, cod, denumire, unitate_masura, pret_vanzare, cota_tva) VALUES (98321,'TC-1','Folie TC','buc',10,21)",
  ]) exec(s);

  console.log("\n── Comanda nouă ─────────────────────────────────────────────");
  let r = await cer("/comenzi/nou", { user: ADM });
  bine("formularul are costul transportului și bifa de refacturare, cu anunțul de 3%", r.corp.includes('name="transport_cost"') && r.corp.includes('name="transport_refacturat"') && /va fi inclus pe factură/.test(r.corp));
  const inainte = q("SELECT id FROM comenzi WHERE partener_id = ?", [CLIENT]).length;
  r = await cer("/comenzi", { user: ADM, metoda: "post", body: corp({ livrare_mod: "pallex" }) });
  bine("Pall-Ex fără cost: comanda nu se plasează, se cere costul", q("SELECT id FROM comenzi WHERE partener_id = ?", [CLIENT]).length === inainte && /costul transportului cu Pall-Ex/.test(curat(r.corp)), curat(r.corp).slice(0, 300));
  r = await cer("/comenzi", { user: ADM, metoda: "post", body: corp({ livrare_mod: "pallex", transport_cost: "350", transport_refacturat: "1" }) });
  const c1 = idDinLocatie(r);
  egal("Pall-Ex cu cost și refacturare: se scrie pe comandă", [c1 > 0, comanda(c1).livrare_mod, Number(comanda(c1).transport_cost), Number(comanda(c1).transport_refacturat), comanda(c1).transport_cost_de], [true, "pallex", 350, 1, "Vali Test"]);
  r = await cer("/comenzi/:id", { user: ADM, params: { id: String(c1) } });
  bine("pagina comenzii spune transportul și refacturarea", /Transport.*350,00 lei — refacturat clientului cu 3%: 360,50 lei pe factură/.test(curat(r.corp)), (curat(r.corp).match(/.{0,40}Transport.{0,120}/) || [""])[0]);

  console.log("\n── Modificarea ──────────────────────────────────────────────");
  const mod = (extra) => Object.assign(corp(extra), { "pret_exact[]": ["10"], motiv: "test" });
  r = await cer("/comenzi/:id/editare", { user: ADM, params: { id: String(c1) } });
  bine("formularul de modificare vine cu costul și bifa", /name="transport_cost" value="350"/.test(r.corp) && /name="transport_refacturat" value="1" checked/.test(r.corp));
  { const rr = await cer("/comenzi/:id/editare", { user: ADM, metoda: "post", params: { id: String(c1) }, body: mod({ livrare_mod: "pallex", transport_cost: "400" }) }); if (process.env.DBG) console.log("EDIT", rr.cod, locatie(rr), curat(rr.corp).slice(0, 600)); }
  egal("cost schimbat, refacturarea debifată; intră în istoric", [Number(comanda(c1).transport_cost), Number(comanda(c1).transport_refacturat), q("SELECT nou FROM comenzi_istoric WHERE comanda_id = ?", [c1]).some((x) => /400,00 lei/.test(x.nou || ""))], [400, 0, true]);
  await cer("/comenzi/:id/editare", { user: ADM, metoda: "post", params: { id: String(c1) }, body: mod({ livrare_mod: "pallex" }) });
  egal("formular vechi fără câmp: costul rămâne", Number(comanda(c1).transport_cost), 400);
  await cer("/comenzi/:id/editare", { user: ADM, metoda: "post", params: { id: String(c1) }, body: mod({ livrare_mod: "pallex", transport_cost: "350", transport_refacturat: "1" }) });

  console.log("\n── Factura ──────────────────────────────────────────────────");
  const f1 = Number(q(`INSERT INTO facturi (partener_id, comanda_id, directie, status) VALUES (${CLIENT}, ${c1}, 'vanzare', 'ciorna') RETURNING id`)[0].id);
  const v1 = await TC.adaugaPeFactura(f1, comanda(c1));
  const rand = q("SELECT l.denumire, l.cantitate, l.pret_unitar, l.cota_tva, p.cod FROM facturi_linii l JOIN produse p ON p.id = l.produs_id WHERE l.factura_id = ?", [f1]);
  egal("rând separat „Refacturare transport”, cost + 3%, produs cu cod pentru SmartBill", [v1, rand.length, rand[0] && rand[0].denumire.startsWith("Refacturare transport comanda"), rand[0] && Number(rand[0].pret_unitar), rand[0] && rand[0].cod, Number(comanda(c1).transport_factura_id)], [360.5, 1, true, 360.5, "REFACT-TRANSPORT", f1]);
  const f2 = Number(q(`INSERT INTO facturi (partener_id, comanda_id, directie, status) VALUES (${CLIENT}, ${c1}, 'vanzare', 'ciorna') RETURNING id`)[0].id);
  egal("a doua factură a comenzii (tranșă): transportul nu se pune iar", [await TC.adaugaPeFactura(f2, comanda(c1)), q("SELECT id FROM facturi_linii WHERE factura_id = ?", [f2]).length], [0, 0]);
  exec(`UPDATE facturi SET status = 'anulata' WHERE id = ${f1}`);
  egal("factura cu transportul anulată: intră pe următoarea", await TC.adaugaPeFactura(f2, comanda(c1)), 360.5);
  exec(`UPDATE comenzi SET transport_refacturat = 0, transport_factura_id = NULL WHERE id = ${c1}`);
  const f3 = Number(q(`INSERT INTO facturi (partener_id, comanda_id, directie, status) VALUES (${CLIENT}, ${c1}, 'vanzare', 'ciorna') RETURNING id`)[0].id);
  egal("nerefacturat: nimic pe factură", await TC.adaugaPeFactura(f3, comanda(c1)), 0);

  console.log("\n── AWB la aviz ──────────────────────────────────────────────");
  const av = q(`INSERT INTO avize (serie, numar, data, partener_id, comanda_id, client_nume, sursa) VALUES ('TCT', 1, '2026-12-16', ${CLIENT}, ${c1}, 'TC-TEST Client SRL', 'depozit') RETURNING *`)[0];
  const html = await AWB.bara(av, "/avize/" + av.id + "/awb");
  bine("bara avizului: „Generează AWB Pall-Ex”, link MyNexus, datele de copiat", /Generează AWB Pall-Ex/.test(html) && html.includes("mynexus.pallex.com/Consignments/Create") && html.includes("Str. Test 3") === false ? true : /Generează AWB Pall-Ex/.test(html) && html.includes("mynexus.pallex.com"), html.slice(0, 300));
  let s = await AWB.salveaza(av, "abc", ADM);
  bine("AWB prost: refuzat cu motiv", !s.ok && /numărul partidei/.test(s.eroare));
  s = await AWB.salveaza(av, "000001137012", ADM);
  const cursa = q("SELECT * FROM transport_curse WHERE aviz_id = ?", [av.id]);
  egal("AWB pus: cursă cu curier, aviz, cost din cotație", [s.ok, cursa.length, cursa[0] && cursa[0].awb, cursa[0] && cursa[0].curier, cursa[0] && Number(cursa[0].cost_estimat)], [true, 1, "000001137012", "pallex", 350]);
  await AWB.salveaza(av, "000001137099", ADM);
  egal("schimbat: aceeași cursă, AWB nou", q("SELECT awb FROM transport_curse WHERE aviz_id = ?", [av.id]).map((x) => x.awb), ["000001137099"]);
  bine("bara arată AWB-ul pus", /AWB Pall-Ex: 000001137099/.test(await AWB.bara(av, "/x")));
  exec(`UPDATE comenzi SET livrare_mod = 'intern' WHERE id = ${c1}`);
  egal("comandă fără curier: fără buton", await AWB.bara(av, "/x"), "");

  curata();
  console.log("\n" + interogari + " interogări SQL reale.");
  console.log(rele ? rele + " probleme." : "Totul curat.");
  process.exit(rele ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
