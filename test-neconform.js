"use strict";
// Marfa neconformă (Vali, 09.12.2026; lib/neconform.js).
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
for (const m of ["neconform", "ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const NC = require(path.join(RAD, "lib", "neconform.js"));
const SP = require(path.join(RAD, "lib", "stoc-produse.js"));
const SCN = require(path.join(RAD, "lib", "ct-scaner.js"));
const ADMIN = { id: 99301, nume: "Nc Admin", rol: "admin" };
const DEPOZIT = { id: 99302, nume: "Nc Depozit", rol: "depozit" };
const PR = 99321, FURN = 99311;
let PAL1, PAL2, PALPROD, IES;
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'NCT-%' OR cod LIKE 'NC-NCT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${FURN}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${DEPOZIT.id})`);
}
const pal = (cod, c, iesit) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, um, data_intrare, data_iesire, lot, pret_unitar, furnizor_id) VALUES ('${cod}', ${PR}, 'Nc folie', ${c}, 'kg', '2026-11-01', ${iesit ? "'2026-12-05'" : "NULL"}, 'L1', 4, ${FURN}) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${PR}, 'Nc folie', ${iesit ? 0 : c}, 'kg', 'L1', 4)`);
  return id;
};
const palet = (id) => q(`SELECT neconform, neconform_motiv, neconform_de, neconform_poza, neconform_sursa, data_iesire, cantitate FROM ct_paleti WHERE id = ${id}`)[0];
const stocBun = async () => { const d = await SP.citeste({}); const r = ((d && (d.randuri || d.produse || d.linii)) || []).find((x) => Number(x.produs_id) === PR); return r ? Number(r.cantitate != null ? r.cantitate : r.stoc) : 0; };

(async () => {
  curata();
  for (const u of [ADMIN, DEPOZIT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'nc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${FURN}, 'Nc Furnizor SRL', 'furnizor', 'RO99311')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'NC-PR', 'Nc folie', 'kg')`);
  PAL1 = pal("NCT-1", 100); PAL2 = pal("NCT-2", 60); PALPROD = pal("NCT-3", 80, true);
  IES = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, data, creat_de, partiala) VALUES (${PALPROD}, 'productie', '${new Date().toISOString().slice(0, 10)}', 'test', 0) RETURNING id`));
  const urcate = [];
  NC.cuDrive({ cale: async (b) => b.join("/"), urca: async (f) => { urcate.push(f.nume); return { id: "d1", link: "https://drive.test/" + f.nume }; } });
  let r;

  console.log("\n── Marcarea în depozit ─────────────────────────────────────");
  r = await NC.marcheaza(PAL1, { motiv: " ", user: DEPOZIT });
  bine("fără explicație: refuz", !r.ok && Number(palet(PAL1).neconform) === 0, r.eroare);
  r = await cer("post", "/depozit/neconforma/marcheaza", DEPOZIT, { body: { cod: "nct-1", motiv: "folie udă, bobine lipite", __files: { poza: [{ data: Buffer.from("poza"), contentType: "image/jpeg", filename: "p.jpg" }] } } });
  let p = palet(PAL1);
  bine("marcat după cod, cu explicație și poză urcată în Drive", /ok=/.test(unde(r)) && Number(p.neconform) === 1 && p.neconform_motiv === "folie udă, bobine lipite" && p.neconform_de === "Nc Depozit" && /^https:\/\/drive\.test\//.test(p.neconform_poza || "") && p.neconform_sursa === "depozit", unde(r) + JSON.stringify(p));
  r = await NC.marcheaza(PAL2, { motiv: "ambalaj rupt", user: DEPOZIT });
  bine("poza e opțională", r.ok && Number(palet(PAL2).neconform) === 1 && palet(PAL2).neconform_poza === null);
  r = await NC.scoateMarcaj(PAL2, DEPOZIT);
  bine("marcajul nu-l scoate depozitul", !r.ok && Number(palet(PAL2).neconform) === 1);
  r = await NC.scoateMarcaj(PAL2, ADMIN);
  bine("îl scoate administratorul: paletul e din nou marfă bună", r.ok && Number(palet(PAL2).neconform) === 0);

  console.log("\n── Nu se alocă, nu iese ────────────────────────────────────");
  const CT = require(path.join(RAD, "modules", "ct-park.js"));
  const linieStoc = Number(unul(`SELECT COALESCE(SUM(pl.cantitate), 0) FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id WHERE p.data_iesire IS NULL AND pl.cantitate > 0 AND COALESCE(p.neconform, 0) = 0 AND pl.produs_id = ${PR}`));
  egal("în stocul bun rămâne doar paletul nemarcat (60 din 160)", linieStoc, 60);
  r = await cer("post", "/stocuri/ct-park/iesire", DEPOZIT, { body: { paleti: [String(PAL1)], destinatie: "productie" } });
  bine("ieșirea spre producție a paletului neconform e refuzată; paletul rămâne în depozit", palet(PAL1).data_iesire === null && (/NECONFORM/.test(decodeURIComponent(unde(r))) || /NECONFORM/.test(r.corp)), unde(r).slice(0, 200) + String(r.corp).slice(0, 100));
  r = await cer("post", `/stocuri/ct-park/palet/${PAL1}/scoate-partial`, DEPOZIT, { body: { destinatie: "consum", consum_motiv: "x", consum_solicitant: "y" } });
  bine("nici ieșirea parțială", Number(palet(PAL1).cantitate) === 100 && (/NECONFORM/.test(decodeURIComponent(unde(r))) || /NECONFORM/.test(r.corp)), unde(r).slice(0, 200));
  r = await cer("get", `/stocuri/ct-park/palet/${PAL1}`, DEPOZIT);
  bine("pagina paletului are banda „MARFĂ NECONFORMĂ”", r.cod === 200 && r.corp.includes("data-palet-neconform") && r.corp.includes("folie udă"), r.cod);
  r = await cer("get", `/stocuri/ct-park/palet/${PAL2}`, DEPOZIT);
  bine("paletul bun are formularul de marcat", r.cod === 200 && r.corp.includes("data-palet-marcheaza-neconform") && !r.corp.includes("data-palet-neconform "), r.cod);

  console.log("\n── Din producție ───────────────────────────────────────────");
  bine("ieșirea spre producție apare la ales, cu 80 kg", (await NC.iesiriProductie(45)).some((x) => Number(x.id) === IES && x.ramas === 80));
  r = await NC.dinProductie({ iesireId: IES, cantitate: "90", motiv: "grosime greșită", user: DEPOZIT });
  bine("mai mult decât a ieșit: refuz", !r.ok, r.eroare);
  r = await cer("post", "/depozit/neconforma/din-productie", DEPOZIT, { body: { iesire_id: String(IES), cantitate: "30,5", motiv: "grosime greșită" } });
  const nou = q(`SELECT * FROM ct_paleti WHERE neconform_din_iesire = ${IES}`)[0];
  bine("30,5 kg s-au întors pe un palet nou, neconform, cu lotul și prețul paletului vechi", /ok=/.test(unde(r)) && nou && nou.cod === "NC-NCT-3-1" && Number(nou.cantitate) === 30.5 && Number(nou.neconform) === 1 && nou.neconform_sursa === "productie" && nou.lot === "L1" && Number(nou.pret_unitar) === 4 && nou.data_iesire === null, unde(r) + JSON.stringify(nou || null));
  bine("paletul nou așteaptă raftul în Intrare marfă", (await SCN.faraLoc("toate")).some((x) => Number(x.id) === Number(nou.id)));
  egal("din aceeași ieșire se mai pot întoarce 49,5 kg", (await NC.iesiriProductie(45)).find((x) => Number(x.id) === IES).ramas, 49.5);

  console.log("\n── Pagina și returul ───────────────────────────────────────");
  r = await cer("get", "/depozit/neconforma", DEPOZIT, { query: {} });
  bine("pagina arată cei doi paleți neconformi, cu furnizorul propus la retur", r.cod === 200 && r.corp.includes("NCT-1") && r.corp.includes("NC-NCT-3-1") && !r.corp.includes(">NCT-2<") && new RegExp(`value="${FURN}" selected`).test(r.corp), r.cod);
  r = await NC.retur({ paletiAlesi: [PAL2], partenerId: FURN, user: DEPOZIT, emiteAviz: async () => ({ id: 1 }) });
  bine("paletul bun nu poate ieși ca retur de aici", !r.ok);
  let avizCerut = null;
  r = await NC.retur({ paletiAlesi: [PAL1, nou.id], partenerId: FURN, observatii: "ridică furnizorul", user: DEPOZIT, emiteAviz: async (a) => { avizCerut = a; return { id: 0 }; } });
  bine("returul: doi paleți ies, cu aviz către furnizor pe 130,5 kg", r.ok && r.paleti === 2 && avizCerut && Number(avizCerut.partenerId) === FURN && Math.abs(avizCerut.linii.reduce((t, l) => t + Number(l.cantitate), 0) - 130.5) < 0.001, JSON.stringify(avizCerut));
  egal("paleții au ieșit din depozit, cu ieșire „retur”", [Boolean(palet(PAL1).data_iesire), unul(`SELECT destinatie FROM ct_iesiri WHERE palet_id = ${PAL1}`), unul(`SELECT client FROM ct_iesiri WHERE palet_id = ${PAL1}`)], [true, "retur", "Nc Furnizor SRL"]);
  egal("lista de neconforme nu-i mai are", (await NC.lista()).filter((x) => [PAL1, Number(nou.id)].includes(Number(x.id))).length, 0);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
