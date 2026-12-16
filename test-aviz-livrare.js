"use strict";
// Adresa de livrare și persoana de contact pe aviz (Vali, 09.12.2026; modules/avize.js, lib/aviz.js, lib/livrare-partener.js).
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
for (const m of ["avize"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const AVZ = require(path.join(RAD, "modules", "avize.js"));
const AV = require(path.join(RAD, "lib", "aviz.js"));
const auth = require(path.join(RAD, "lib", "auth.js"));
const ADMIN = { id: 98701, nume: "Tlv Admin", rol: "admin" };
const AGENT = { id: 98702, nume: "Tlv Agent", rol: "vanzari" };
const ALT = { id: 98703, nume: "Tlv Altul", rol: "vanzari" };
const P1 = 98711, P2 = 98712, PR = 98721, K1 = 98731, K2 = 98732;
const contorVechi = q("SELECT cheie, valoare FROM setari_app WHERE cheie IN ('aviz_serie','aviz_urmator')");
function curata() {
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE partener_id IN (${P1},${P2}))`);
  q(`DELETE FROM avize WHERE partener_id IN (${P1},${P2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2})`);
  q(`DELETE FROM parteneri_adrese_livrare WHERE partener_id IN (${P1},${P2})`);
  q(`DELETE FROM mk_contacte WHERE partener_id IN (${P1},${P2})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id IN (${P1},${P2})`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
}
function contorInapoi() {
  q("DELETE FROM setari_app WHERE cheie IN ('aviz_serie','aviz_urmator')");
  for (const r of contorVechi) q(`INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (${lit(r.cheie)}, ${lit(r.valoare)}, '2026-12-09')`);
}
const aviz = (id) => q(`SELECT livrare_adresa, livrare_contact, livrare_telefon FROM avize WHERE id = ${id}`).map((x) => [x.livrare_adresa, x.livrare_contact, x.livrare_telefon])[0];
const LINII = [{ produs_id: PR, denumire: "Tlv folie", cod: "TLV-1", um: "buc", cantitate: 3 }];

(async () => {
  curata();
  q("DELETE FROM setari_app WHERE cheie IN ('aviz_serie','aviz_urmator')");
  q("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('aviz_serie','TLV','2026-12-09'), ('aviz_urmator','9001','2026-12-09')");
  for (const u of [ADMIN, AGENT, ALT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'tlv${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  // P1: adresă de livrare diferită de a firmei, cu omul ei; încă o adresă; încă o persoană pe fișă.
  q(`INSERT INTO parteneri (id, nume, tip, cui, adresa, localitate, judet, adresa_livrare, livrare_contact, livrare_telefon, persoana_contact, telefon, email, agent_id)
     VALUES (${P1}, 'Tlv Client SRL', 'client', 'RO1', 'Str. Sediului 1', 'Cluj-Napoca', 'Cluj', 'Depozit Apahida, Str. Halei 7', 'Ion Magazioner', '0722 111 111', 'Ana Director', '0733 222 222', 'ana@tlv.ro', ${AGENT.id})`);
  q(`INSERT INTO parteneri_adrese_livrare (partener_id, denumire, adresa, contact, telefon, activ) VALUES (${P1}, 'Punct de lucru Turda', 'Turda, Str. Fabricii 3', 'Dan Turda', '0744 333 333', 1)`);
  // P2: o singură adresă (a firmei), o singură persoană.
  q(`INSERT INTO parteneri (id, nume, tip, adresa, localitate, judet, persoana_contact, telefon) VALUES (${P2}, 'Tlv Simplu SRL', 'client', 'Str. Unica 5', 'Iasi', 'Iasi', 'Geo Unic', '0755 444 444')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'TLV-1', 'Tlv folie', 'buc')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, livrare_adresa, livrare_contact, livrare_telefon) VALUES (${K1}, ${P1}, 'TLV-K1', 'noua', 'Turda, Str. Fabricii 3', 'Dan Turda', '0744 333 333')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status) VALUES (${K2}, ${P1}, 'TLV-K2', 'noua')`);
  let r, a;

  console.log("\n── La emitere ──────────────────────────────────────────────");
  a = await AVZ.emite({ partenerId: P1, comandaId: K1, comandaNumar: "TLV-K1", linii: LINII, creatDe: "test", creatDeId: AGENT.id, sursa: "depozit" });
  const A1 = a.id;
  egal("avizul din depozit, pe comandă cu livrare scrisă: ia livrarea comenzii", aviz(A1), ["Turda, Str. Fabricii 3", "Dan Turda", "0744 333 333"]);
  a = await AVZ.emite({ partenerId: P1, comandaId: K2, comandaNumar: "TLV-K2", linii: LINII, creatDe: "test", creatDeId: AGENT.id, sursa: "depozit" });
  const A2 = a.id;
  egal("comandă fără livrare scrisă: adresa obișnuită de livrare a clientului, cu omul ei", aviz(A2), ["Depozit Apahida, Str. Halei 7", "Ion Magazioner", "0722 111 111"]);
  a = await AVZ.emite({ partenerId: P2, linii: LINII, creatDe: "test", creatDeId: ADMIN.id, sursa: "manual" });
  const A3 = a.id;
  egal("client cu o singură adresă și o singură persoană: ale lui", aviz(A3), ["Str. Unica 5, Iasi, Jud. Iasi", "Geo Unic", "0755 444 444"]);
  a = await AVZ.emite({ partenerId: P1, linii: LINII, creatDe: "test", creatDeId: AGENT.id, sursa: "manual", livrare: { adresa: "  Șantier  Florești ", contact: "Vasile", telefon: "0766" } });
  const A4 = a.id;
  egal("livrarea aleasă în formular rămâne cea aleasă", aviz(A4), ["Șantier Florești", "Vasile", "0766"]);

  console.log("\n── Pe foaie ────────────────────────────────────────────────");
  r = await cer("get", `/avize/${A1}`, ADMIN);
  bine("adresa de livrare și persoana de contact cu telefonul apar pe aviz", r.cod === 200 && /data-livrare-adresa><strong>Livrare la:<\/strong> Turda, Str. Fabricii 3/.test(r.corp) && /data-livrare-contact><strong>Persoană de contact:<\/strong> Dan Turda · 0744 333 333/.test(r.corp), r.cod);
  bine("livrarea e de pe comandă: cutia stă închisă și spune „schimbă”, nu întreabă", /<details data-aviz-livrare-alege[^>]*data-de-pe-comanda="1"/.test(r.corp) && !/<details data-aviz-livrare-alege[^>]* open/.test(r.corp) && r.corp.includes("Livrarea e cea de pe comandă — schimbă"), (r.corp.match(/<details data-aviz-livrare-alege[^>]*>/) || [""])[0]);
  bine("…dar are de unde alege: cele trei adrese și persoanele clientului", (r.corp.match(/<select data-alege-adresa[\s\S]*?<\/select>/) || [""])[0].split("<option").length - 1 === 4 && r.corp.includes("Ion Magazioner") && r.corp.includes("Ana Director"), (r.corp.match(/<select data-alege-adresa[\s\S]*?<\/select>/) || [""])[0].split("<option").length - 1);
  r = await cer("get", `/avize/${A2}`, ADMIN);
  bine("comanda n-avea livrare, clientul are mai multe: cutia e deschisă și cere alegerea", /<details data-aviz-livrare-alege[^>]* open/.test(r.corp) && /clientul are 3 adrese și 3 persoane de contact: alege/.test(r.corp), (r.corp.match(/<summary[^>]*>[^<]*/) || [""])[0]);
  r = await cer("get", `/avize/${A3}`, ADMIN);
  bine("client cu o singură adresă: nimic de ales, cutia închisă; adresa identică cu a firmei nu se scrie de două ori", !/<details data-aviz-livrare-alege[^>]* open/.test(r.corp) && !r.corp.includes("data-livrare-adresa>") && /data-livrare-contact><strong>Persoană de contact:<\/strong> Geo Unic · 0755 444 444/.test(r.corp), r.cod);
  bine("foaia fără livrare (avize vechi) arată ca înainte", !AV.pagina({ serie: "X", numar: 1, data: "2026-12-09", client_nume: "C" }, [], {}).includes("data-livrare-"));

  console.log("\n── Schimbată înainte de tipărire ───────────────────────────");
  r = await cer("post", `/avize/${A2}/livrare`, AGENT, { body: { livrare_adresa: "Turda, Str. Fabricii 3", livrare_contact: "Dan Turda", livrare_telefon: "0744 333 333" } });
  egal("agentul clientului alege altă adresă și alt om", [unde(r), aviz(A2)], [`/avize/${A2}?livrare=ok`, ["Turda, Str. Fabricii 3", "Dan Turda", "0744 333 333"]]);
  r = await cer("get", `/avize/${A2}`, AGENT, { query: { livrare: "ok" } });
  bine("după alegere foaia arată noua livrare, cu cutia închisă", /Livrare la:<\/strong> Turda, Str. Fabricii 3/.test(r.corp) && !/<details data-aviz-livrare-alege[^>]* open/.test(r.corp));
  r = await cer("post", `/avize/${A2}/livrare`, ALT, { body: { livrare_adresa: "Altundeva" } });
  egal("alt agent nu poate schimba avizul unui client care nu e al lui", [unde(r), aviz(A2)[0]], ["/avize", "Turda, Str. Fabricii 3"]);
  r = await cer("post", `/stocuri/ct-park/aviz/${A2}/livrare`, ADMIN, { body: { livrare_adresa: "Depozit Apahida, Str. Halei 7", livrare_contact: "Ion Magazioner", livrare_telefon: "0722 111 111", palet: "12" } });
  egal("depozitul o schimbă de pe ușa lui și rămâne pe foaia lui", [unde(r), aviz(A2)[1]], [`/stocuri/ct-park/aviz/${A2}?livrare=ok&palet=12`, "Ion Magazioner"]);
  q(`UPDATE avize SET anulat = 1 WHERE id = ${A4}`);
  r = await cer("post", `/avize/${A4}/livrare`, ADMIN, { body: { livrare_adresa: "X" } });
  egal("avizul anulat nu se mai schimbă", aviz(A4)[0], "Șantier Florești");

  q(`UPDATE avize SET livrare_adresa = NULL, livrare_contact = NULL, livrare_telefon = NULL, livrare_pusa_la = NULL WHERE id = ${A1}`);
  r = await cer("get", `/avize/${A1}`, ADMIN);
  bine("avizul vechi, fără livrare scrisă: foaia o arată pe a comenzii, fără să scrie nimic în bază", /Livrare la:<\/strong> Turda, Str. Fabricii 3/.test(r.corp) && /Dan Turda · 0744 333 333/.test(r.corp) && aviz(A1)[0] === null, JSON.stringify(aviz(A1)));
  r = await cer("post", `/avize/${A1}/livrare`, ADMIN, { body: { livrare_adresa: "", livrare_contact: "", livrare_telefon: "" } });
  r = await cer("get", `/avize/${A1}`, ADMIN);
  bine("golită cu mâna rămâne goală", !r.corp.includes("data-livrare-adresa>") && !r.corp.includes("data-livrare-contact>"));

  console.log("\n── Avizul făcut de mână ────────────────────────────────────");
  r = await cer("get", "/avize/nou", ADMIN);
  bine("formularul are blocul „Livrare la”, care se completează la alegerea clientului", r.cod === 200 && r.corp.includes("data-aviz-livrare") && r.corp.includes('name="livrare_adresa"') && r.corp.includes('name="livrare_contact"') && r.corp.includes('name="livrare_telefon"'), r.cod);
  r = await cer("get", "/avize/nou", ADMIN, { query: { comanda: String(K1) } });
  // De la 16.12.2026 avizul comenzii se face doar la livrare (ieșirea din depozit), nu din comandă.
  bine("„aviz din comandă” trimite la ieșirea din depozit pe comanda aceea", r.cod === 302 && (r.antet.Location || r.antet.location) === `/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${K1}`, JSON.stringify(r.antet));
  r = await cer("post", "/avize", ADMIN, { body: { partener_id: String(P1), "produs[]": ["TLV-1 — Tlv folie"], "um[]": ["buc"], "cantitate[]": ["2"], livrare_adresa: "Turda, Str. Fabricii 3", livrare_contact: "Dan Turda", livrare_telefon: "0744 333 333", livrare_email: "" } });
  const A5 = Number((unde(r).match(/\/avize\/(\d+)/) || [])[1]);
  egal("avizul de mână poartă ce s-a ales în formular", A5 ? aviz(A5) : unde(r), ["Turda, Str. Fabricii 3", "Dan Turda", "0744 333 333"]);

  console.log("\n── Drepturi ────────────────────────────────────────────────");
  egal("agentul de vânzări ajunge la livrarea avizului", [auth.poateAccesa({ rol: "vanzari" }, "/avize/12/livrare"), auth.poateAccesa({ rol: "vanzari" }, "/avize/12/anuleaza")], [true, false]);

  curata(); contorInapoi();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); contorInapoi(); } catch (_) {} process.exit(1); });
