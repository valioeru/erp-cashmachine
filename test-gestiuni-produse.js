"use strict";
// Produse → Gestiuni: lista gestiunilor, gestiuni noi și mutarea codurilor dintr-una în alta (Vali, 18.12.2026).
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
for (const m of ["gestiuni-produse"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const G = require(path.join(RAD, "lib", "gestiuni-produse.js"));
const ADMIN = { id: 99601, nume: "Gst Admin", rol: "admin" };
const FIN = { id: 99602, nume: "Gst Financiar", rol: "financiar" };
const AGENT = { id: 99603, nume: "Gst Agent", rol: "vanzari" };
const P1 = 99611, P2 = 99612, P3 = 99613, P4 = 99614, P5 = 99615;
function curata() {
  q(`DELETE FROM gestiuni_mutari WHERE produs_id IN (${P1},${P2},${P3},${P4},${P5})`);
  q(`DELETE FROM gestiuni_produse WHERE nume LIKE 'Gst %'`);
  q(`DELETE FROM produse WHERE id IN (${P1},${P2},${P3},${P4},${P5})`);
}
const gest = (id) => unul(`SELECT gestiune FROM produse WHERE id = ${id}`);

(async () => {
  curata();
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, gestiune, activ) VALUES
     (${P1}, 'GST-1', 'Gst folie stretch', 'buc', 'Gst Marfa', 1), (${P2}, 'GST-2', 'Gst bandă adezivă', 'buc', 'Gst Marfa', 1),
     (${P3}, 'GST-3', 'Gst granulă LDPE', 'kg', 'Gst Materii prime', 1), (${P4}, 'GST-4', 'Gst produs fără gestiune', 'buc', NULL, 1),
     (${P5}, 'GST-5', 'Gst produs scos', 'buc', 'Gst Marfa', 0)`);
  let r;

  console.log("\n── Lista, pe hârtie ────────────────────────────────────────");
  egal("aceeași gestiune scrisă cu litere diferite e una singură; cea adăugată de mână apare goală", G.aduna([{ gestiune: "Marfa", n: 3 }, { gestiune: "marfa ", n: 2 }, { gestiune: "", n: 9 }], [{ nume: "Ambalaje" }, { nume: "MARFA" }]).map((x) => [x.nume, x.produse]), [["Ambalaje", 0], ["Marfa", 5]]);

  console.log("\n── Lista și gestiunea nouă ─────────────────────────────────");
  let l = await G.lista();
  egal("gestiunile de test, cu numărul de produse active", l.gestiuni.filter((x) => x.nume.startsWith("Gst ")).map((x) => [x.nume, x.produse]), [["Gst Marfa", 2], ["Gst Materii prime", 1]]);
  bine("produsul fără gestiune e numărat separat", l.fara >= 1);
  r = await cer("post", "/produse/gestiuni/adauga", AGENT, { body: { nume: "Gst Produse finite" } });
  bine("un agent nu adaugă gestiuni", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM gestiuni_produse WHERE nume LIKE 'Gst %'`)) === 0);
  r = await cer("post", "/produse/gestiuni/adauga", FIN, { body: { nume: "  Gst   Produse finite " } });
  egal("financiarul adaugă una nouă, cu numele curățat", [/ok=/.test(unde(r)), q(`SELECT nume, creata_de FROM gestiuni_produse WHERE nume LIKE 'Gst %'`).map((x) => [x.nume, x.creata_de])], [true, [["Gst Produse finite", "Gst Financiar"]]]);
  r = await cer("post", "/produse/gestiuni/adauga", ADMIN, { body: { nume: "gst produse FINITE" } });
  bine("aceeași gestiune a doua oară, cu alte litere: refuz", /eroare=/.test(unde(r)) && /exist/.test(decodeURIComponent(unde(r))));
  r = await cer("post", "/produse/gestiuni/adauga", ADMIN, { body: { nume: "gst marfa" } });
  bine("…și nici una care există deja pe produse", /eroare=/.test(unde(r)));
  r = await cer("post", "/produse/gestiuni/adauga", ADMIN, { body: { nume: " " } });
  bine("fără nume: refuz", /eroare=/.test(unde(r)));
  r = await cer("get", "/produse/gestiuni", ADMIN, { query: {} });
  bine("pagina: gestiunea nouă e în listă, goală, și în lista de destinații", r.cod === 200 && /<b>Gst Produse finite<\/b> <span class="badge gri">goală<\/span>/.test(r.corp) && r.corp.includes('<option value="Gst Produse finite"') && r.corp.includes("data-adauga-gestiune"), r.cod);
  bine("fără filtru nu se listează tot nomenclatorul", r.corp.includes("data-fara-filtru") && !r.corp.includes("data-produs"));
  r = await cer("get", "/produse/gestiuni", AGENT, { query: { g: "Gst Marfa" } });
  bine("agentul vede lista, dar fără adăugare și fără bife", r.cod === 200 && !r.corp.includes("data-adauga-gestiune") && !r.corp.includes('name="ids"') && r.corp.includes("Gst folie stretch"));

  console.log("\n── Produsele unei gestiuni și căutarea ─────────────────────");
  egal("gestiunea aleasă: doar produsele ei active", (await G.produse({ gestiune: "gst marfa" })).randuri.map((p) => p.cod), ["GST-2", "GST-1"]);
  egal("fără gestiune", (await G.produse({ gestiune: G.FARA, q: "gst" })).randuri.map((p) => p.cod), ["GST-4"]);
  egal("după cod, în toate gestiunile", (await G.produse({ q: "GST-3" })).randuri.map((p) => [p.cod, p.gestiune]), [["GST-3", "Gst Materii prime"]]);
  egal("după denumire, în gestiunea aleasă", (await G.produse({ gestiune: "Gst Marfa", q: "bandă" })).randuri.map((p) => p.cod), ["GST-2"]);
  egal("o singură literă nu e căutare", (await G.produse({ q: "g" })).faraFiltru, true);

  console.log("\n── Mutarea ─────────────────────────────────────────────────");
  r = await cer("post", "/produse/gestiuni/muta", AGENT, { body: { ids: [String(P1)], in: "Gst Produse finite" } });
  bine("un agent nu mută", /eroare=/.test(unde(r)) && gest(P1) === "Gst Marfa");
  r = await cer("post", "/produse/gestiuni/muta", ADMIN, { body: { in: "Gst Produse finite" } });
  bine("nimic bifat: refuz", /eroare=/.test(unde(r)));
  r = await cer("post", "/produse/gestiuni/muta", ADMIN, { body: { ids: [String(P1)], in: "Gst Inventată" } });
  bine("gestiune care nu e în listă: refuz, produsul rămâne", /eroare=/.test(unde(r)) && gest(P1) === "Gst Marfa");
  r = await cer("post", "/produse/gestiuni/muta", ADMIN, { body: { ids: String(P1), in: "Gst Produse finite", g: "Gst Marfa", q: "" } });
  bine("un singur cod mutat în gestiunea nouă; te întorci pe același filtru", /ok=/.test(unde(r)) && gest(P1) === "Gst Produse finite" && /g=Gst%20Marfa/.test(unde(r)) && /#muta$/.test(unde(r)), unde(r));
  r = await cer("post", "/produse/gestiuni/muta", FIN, { body: { ids: [String(P1), String(P2), String(P3), String(P4), String(P5)], in: "gst produse finite" } });
  egal("mai multe odată: cele trei rămase se mută, cel deja acolo se sare, cel scos din uz nu se atinge", [[P1, P2, P3, P4, P5].map(gest), /3%20produse%20mutate/.test(unde(r)), /1%20era%20deja/.test(unde(r))], [["Gst Produse finite", "Gst Produse finite", "Gst Produse finite", "Gst Produse finite", "Gst Marfa"], true, true]);
  egal("fiecare mutare are urmă: din ce, în ce, cine", q(`SELECT produs_id, din, in_gestiune, mutat_de FROM gestiuni_mutari WHERE produs_id IN (${P1},${P2},${P3},${P4}) ORDER BY id`).map((x) => [Number(x.produs_id), x.din, x.in_gestiune, x.mutat_de]), [[P1, "Gst Marfa", "Gst Produse finite", "Gst Admin"], [P2, "Gst Marfa", "Gst Produse finite", "Gst Financiar"], [P3, "Gst Materii prime", "Gst Produse finite", "Gst Financiar"], [P4, null, "Gst Produse finite", "Gst Financiar"]]);
  l = await G.lista();
  egal("lista după mutare: gestiunile golite de produse active nu mai apar, cea nouă are 4", l.gestiuni.filter((x) => x.nume.startsWith("Gst ")).map((x) => [x.nume, x.produse]), [["Gst Produse finite", 4]]);
  r = await cer("get", "/produse/gestiuni", ADMIN, { query: { g: "Gst Produse finite" } });
  bine("pagina: produsele mutate, cu bife, și istoricul mutărilor", r.corp.includes(`name="ids" value="${P3}"`) && r.corp.includes("data-istoric-mutari") && r.corp.includes("data-muta"));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
