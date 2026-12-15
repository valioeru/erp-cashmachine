"use strict";
// Factura Warehouse All cu alt număr în SmartBill: ia numărul de acolo, iar dublura adusă de sincronizare dispare (Vali, 15.12.2026).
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
for (const m of ["facturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- factura Warehouse All cu alt număr în SmartBill: dublura dispare ----
const RN = require(path.join(RAD, "lib", "factura-renumerotare.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const ADMIN = { id: 97521, nume: "Vali", rol: "admin", email: "v.rn@test.ro" };
const OM = { id: 97522, nume: "Isabela", rol: "vanzari", email: "i.rn@test.ro", sectiuni: "/facturi" };
const PART = 97531, ALT = 97532, P1 = 97541;
const SERIE = "TWH";

function curata() {
  for (const s of [
    "DELETE FROM note_contabile WHERE document LIKE 'TWH%' OR explicatie LIKE '%TWH%'",
    "DELETE FROM miscari_stoc WHERE document_ref LIKE 'Factura TWH%'",
    "DELETE FROM plati WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (97531, 97532))",
    "DELETE FROM facturi_stare_istoric WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (97531, 97532))",
    "DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (97531, 97532))",
    "DELETE FROM facturi WHERE partener_id IN (97531, 97532)",
    "DELETE FROM produse WHERE id = 97541",
    "DELETE FROM parteneri WHERE id IN (97531, 97532)",
    "DELETE FROM utilizatori WHERE id BETWEEN 97521 AND 97529",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
function factura(numar, partener, { sursa, linii, status, scadenta }) {
  ex(`INSERT INTO facturi (serie, numar, partener_id, directie, status, data_emiterii, data_scadenta, firma_id, sursa_import, document_extern) VALUES ('${SERIE}', ${numar}, ${partener}, 'vanzare', '${status || "emisa"}', '2098-07-10', ${scadenta ? "'" + scadenta + "'" : "NULL"}, ${WA}, ${sursa ? "'" + sursa + "'" : "NULL"}, '${SERIE}${numar}')`);
  const id = Number(unul("SELECT MAX(id) FROM facturi WHERE partener_id = ? AND numar = ?", [partener, numar]));
  for (const [prod, den, cant, pret] of linii) ex(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, ${prod || "NULL"}, '${den}', ${cant}, ${pret}, 21)`);
  return id;
}
let WA = null;

(async () => {
  curata();
  let firmaPusa = false;
  if (!unul("SELECT id FROM firme WHERE REGEXP_REPLACE(COALESCE(cui, ''), '[^0-9]', '', 'g') = '44140650'")) { ex("INSERT INTO firme (nume, cui, in_grup, implicita) VALUES ('Warehouse All SRL (test)', '44140650', 1, 0)"); firmaPusa = true; }
  WA = await require(path.join(RAD, "lib", "factura-firma.js")).idFirma("wa");
  ex(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (97521,'Vali','v.rn@test.ro','x','y','admin'), (97522,'Isabela','i.rn@test.ro','x','y','vanzari')`);
  ex(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${PART}, 'JUGUAR TEST SRL', 'RO97531', 'client'), (${ALT}, 'ALT CLIENT TEST SRL', 'RO97532', 'client')`);
  ex(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${P1}, 'TSTRN1', 'TSTRN Pungă curier', 'buc', 1)`);

  // Factura din ERP a luat 5013; în SmartBill e 5014 și sincronizarea a adus-o fără produse.
  const erp = factura(5013, PART, { linii: [[P1, "TSTRN Pungă curier", 1000, 0.29]] });
  const dub = factura(5014, PART, { sursa: "punte", scadenta: "2098-07-13", linii: [[null, "Conform document TWH5014 (punte SmartBill, fără detaliu pe produse)", 1, 290]] });
  const dep = Number(unul("SELECT id FROM depozite ORDER BY id LIMIT 1"));
  if (dep) ex(`INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, data) VALUES (${P1}, ${dep}, 'iesire', 1000, 0.29, 'Factura TWH 5013', '2098-07-10')`);
  ex(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, stare) VALUES
      (${WA}, '2098-07-10', 'factura_emisa', 'factura', ${erp}, 'venit:707', 'TWH5013', '4111', '707', 290, 'Factură TWH5013 — JUGUAR TEST SRL', 'propusa'),
      (${WA}, '2098-07-10', 'factura_emisa', 'factura', ${dub}, 'venit:707', 'TWH5014', '4111', '707', 290, 'Factură TWH5014 — JUGUAR TEST SRL', 'propusa'),
      (${WA}, '2098-07-10', 'factura_emisa_tva', 'factura', ${dub}, 'tva', 'TWH5014', '4111', '4427', 60.9, 'TVA colectată, factura TWH5014', 'propusa')`);
  ex(`INSERT INTO plati (factura_id, suma, data, metoda) VALUES (${dub}, 100, '2098-07-12', 'transfer bancar')`);

  console.log("\nCând nu se atinge nimic:");
  const altClient = factura(5020, ALT, { sursa: "punte", linii: [[null, "x", 1, 290]] });
  let r = await RN.plan(erp, 5020);
  bine("numărul e pe alt client", !r.ok && /alt client/.test(r.mesaj), r.mesaj);
  const altaSuma = factura(5021, PART, { sursa: "punte", linii: [[null, "x", 1, 500]] });
  r = await RN.plan(erp, 5021);
  bine("numărul e pe altă sumă", !r.ok && /alt[ăa] sum/.test(r.mesaj), r.mesaj);
  const totErp = factura(5022, PART, { linii: [[null, "x", 1, 290]] });
  r = await RN.plan(erp, 5022);
  bine("cealaltă e făcută tot în ERP", !r.ok && /tot în ERP/.test(r.mesaj), r.mesaj);
  r = await RN.plan(dub, 5013);
  bine("factura adusă din SmartBill nu se renumerotează", !r.ok && /adusă din SmartBill/.test(r.mesaj), r.mesaj);
  r = await RN.plan(erp, "abc");
  bine("fără număr", !r.ok);
  let rp = await cer("post", `/facturi/${erp}/numar-smartbill`, OM, { body: { numar: "5014" } });
  egal("doar administratorul", Number(unul("SELECT numar FROM facturi WHERE id = ?", [erp])), 5013);
  const pg = (await cer("get", `/facturi/${erp}`, ADMIN)).corp;
  bine("pagina facturii are butonul, doar la cea făcută în ERP", pg.includes("data-numar-smartbill") && !(await cer("get", `/facturi/${dub}`, ADMIN)).corp.includes("data-numar-smartbill"));

  console.log("\nÎndreptarea:");
  rp = await cer("post", `/facturi/${erp}/numar-smartbill`, ADMIN, { body: { numar: "5014" } });
  const mesaj = decodeURIComponent(unde(rp));
  bine("mesajul spune ce s-a făcut", /TWH5013 are acum numărul din SmartBill: TWH5014/.test(mesaj) && /Dublura TWH5014/.test(mesaj), mesaj);
  egal("factura din ERP are numărul din SmartBill", q("SELECT numar, document_extern, data_scadenta, status FROM facturi WHERE id = ?", [erp]).map((f) => [Number(f.numar), f.document_extern, f.data_scadenta, f.status])[0], [5014, "TWH5014", "2098-07-13", "platita_partial"]);
  egal("dublura nu mai e", Number(unul("SELECT COUNT(*) FROM facturi WHERE id = ?", [dub])), 0);
  egal("o singură factură cu numărul ăsta", Number(unul("SELECT COUNT(*) FROM facturi WHERE serie = 'TWH' AND numar = 5014")), 1);
  egal("produsele au rămas", q("SELECT denumire, cantitate FROM facturi_linii WHERE factura_id = ?", [erp]).map((l) => [l.denumire, Number(l.cantitate)]), [["TSTRN Pungă curier", 1000]]);
  egal("încasarea dublurii e pe factura păstrată", q("SELECT factura_id, suma FROM plati WHERE factura_id IN (?, ?)", [erp, dub]).map((p) => [Number(p.factura_id), Number(p.suma)]), [[erp, 100]]);
  egal("notele dublurii au dispărut, a celei păstrate poartă numărul nou", q("SELECT sursa_id, document, explicatie FROM note_contabile WHERE document LIKE 'TWH501%' ORDER BY id").map((n) => [Number(n.sursa_id), n.document, n.explicatie]), [[erp, "TWH5014", "Factură TWH5014 — JUGUAR TEST SRL"]]);
  if (dep) egal("mișcarea de stoc poartă numărul nou", q("SELECT document_ref FROM miscari_stoc WHERE document_ref LIKE 'Factura TWH%'").map((m) => m.document_ref), ["Factura TWH 5014"]);
  r = await RN.aplica(erp, 5014, ADMIN);
  bine("a doua oară nu mai face nimic", !r.ok && /are deja/.test(r.mesaj), r.mesaj);

  console.log("\nFără dublură (sincronizarea n-a adus-o încă):");
  const singura = factura(5030, PART, { linii: [[P1, "TSTRN Pungă curier", 10, 1]] });
  r = await RN.aplica(singura, 5031, ADMIN);
  egal("ia doar numărul", [r.ok, r.stearsa, Number(unul("SELECT numar FROM facturi WHERE id = ?", [singura]))], [true, null, 5031]);

  curata();
  if (firmaPusa) execFileSync("psql", ["-X", "-q", "-c", "DELETE FROM firme WHERE cui = '44140650' AND nume LIKE '%(test)'"], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
