"use strict";
// Ajustările de comision ale agentului pe factură (Vali, 09.12.2026; lib/comision-ajustari.js, modules/comision-ajustari.js).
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
for (const m of ["comision-ajustari", "comision"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const CA = require(path.join(RAD, "lib", "comision-ajustari.js"));
const cb = require(path.join(RAD, "lib", "comision-baza.js"));
const PUNTE = require(path.join(RAD, "modules", "punte.js"));
const ADMIN = { id: 99901, nume: "Cajtest Admin", rol: "admin" };
const AGENT = { id: 99902, nume: "Cajtest Agent", rol: "vanzari" };
const ALT = { id: 99903, nume: "Cajtest Altul", rol: "vanzari" };
const P = 99911, PR = 99921, F1 = 99931, F2 = 99932, F3 = 99933;
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
  q(`DELETE FROM comision_ajustari WHERE factura_id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM comision_manual WHERE factura_id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM plati WHERE factura_id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM facturi WHERE id IN (${F1},${F2},${F3})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
}
const fct = (id) => q(`SELECT status FROM facturi WHERE id = ${id}`)[0];
const platiF = (id) => q(`SELECT suma, data, metoda, activ, confirmata_la, dovada_link FROM plati WHERE factura_id = ${id} ORDER BY id`).map((x) => [Number(x.suma), String(x.data).slice(0, 10), x.metoda, Number(x.activ), x.confirmata_la ? String(x.confirmata_la).slice(0, 10) : null]);
// Baza de comision a agentului într-o lună, cu aceeași socoteală ca paginile.
function baza(luna) {
  const { ALOC_FACTURA } = require(path.join(RAD, "modules", "alocari.js"));
  const r = q(`SELECT COALESCE(SUM(${cb.incasatNet("pl", "f")} * al.procent / 100.0), 0) AS b
       FROM (SELECT * FROM plati WHERE activ = 1) pl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = pl.factura_id
       ${cb.joinRaport("f")} JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
      WHERE al.utilizator_id = ${AGENT.id} AND f.id IN (${F1},${F2},${F3}) AND SUBSTR(pl.data, 1, 7) = '${luna}' AND ${cb.faraManual("f")}`);
  return Math.round(Number(r[0].b) * 100) / 100;
}

(async () => {
  curata();
  for (const u of [ADMIN, AGENT, ALT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ, comision_procent) VALUES (${u.id}, '${u.nume}', 'caj${u.id}@test.ro', 'x', 'y', '${u.rol}', 1, 2)`);
  q(`INSERT INTO parteneri (id, nume, tip) VALUES (${P}, 'Cajtest Client SRL', 'client')`);
  q(`INSERT INTO produse (id, cod, denumire) VALUES (${PR}, 'CAJ-1', 'Cajtest produs')`);
  for (const f of [F1, F2, F3]) {
    q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, data_scadenta, status, agent_id, intercompany, activ) VALUES (${f}, 'CAJ', ${f}, ${P}, 'vanzare', '2026-11-10', '2026-12-10', 'emisa', ${AGENT.id}, 0, 1)`);
    // 600 + 400 = 1000 fără TVA; 1210 cu TVA
    q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${f}, ${PR}, 'Folie', 6, 100, 21), (${f}, ${PR}, 'Transport', 1, 400, 21)`);
  }
  const linii = (f) => q(`SELECT id, denumire FROM facturi_linii WHERE factura_id = ${f} ORDER BY id`);
  const urcate = [];
  let drivePica = false;
  CA.cuDrive({
    cale: async (bucati) => "folder:" + bucati.join("/"),
    urca: async (x) => { if (drivePica) throw new Error("Drive oprit"); urcate.push(x); return { id: "drv" + urcate.length, link: "https://drive.test/" + urcate.length, nume: x.nume }; },
  });
  const PDF = { filename: "op.pdf", contentType: "application/pdf", data: Buffer.from("%PDF-1.4 op de la client") };
  const POZA = { filename: "op.jpg", contentType: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]) };
  let r;

  console.log("\n── Cine are voie ───────────────────────────────────────────");
  egal("agentul facturii și adminul da, alt agent nu", [await CA.poate(AGENT, F1), await CA.poate(ADMIN, F1), await CA.poate(ALT, F1), await CA.poate(null, F1)], [true, true, false, false]);
  r = await cer("get", `/crm/comision/factura/${F1}`, ALT);
  egal("alt agent e trimis înapoi la comision", unde(r), "/crm/comision");
  r = await cer("get", `/crm/comision/factura/${F1}`, AGENT);
  bine("pagina facturii: cele trei acțiuni, produsele și valorile", r.cod === 200 && r.corp.includes("data-scoate") && r.corp.includes("data-produse") && r.corp.includes("data-valoare") && r.corp.includes("data-incasata") && r.corp.includes("Transport") && r.corp.includes("data-fara-ajustare"), r.cod);

  console.log("\n── Factura încasată întreagă: baza de pornire ──────────────");
  q(`INSERT INTO plati (factura_id, suma, data, metoda) VALUES (${F1}, 1210, '2026-12-02', 'transfer bancar')`);
  egal("1210 lei încasați = 1000 lei bază", baza("2026-12"), 1000);

  console.log("\n── Parțial, pe produse ─────────────────────────────────────");
  const lf = linii(F1);
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "produse", ["l_" + lf[0].id]: "1", motiv: "transportul nu intră" } });
  bine("doar „Folie” bifată: mesaj cu 600 lei", /mesaj=/.test(unde(r)) && /600/.test(decodeURIComponent(unde(r))), unde(r));
  egal("baza scade la 600", baza("2026-12"), 600);
  egal("ajustarea e scrisă: fel, factor, bază, cine", q(`SELECT fel, ROUND(factor::numeric, 4) AS f, baza, pus_de, motiv FROM comision_ajustari WHERE factura_id = ${F1} AND activ = 1`).map((x) => [x.fel, Number(x.f), Number(x.baza), Number(x.pus_de), x.motiv]), [["produse", 0.6, 600, AGENT.id, "transportul nu intră"]]);
  bine("adminul primește anunț", Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${ADMIN.id}`)) === 1);
  r = await cer("get", `/crm/comision/factura/${F1}`, AGENT);
  bine("pagina arată ajustarea și butonul „întreagă”; doar produsul ales e bifat", r.corp.includes('data-ajustare-activa="produse"') && r.corp.includes("data-intreaga") && (r.corp.match(/type="checkbox"[^>]*checked/g) || []).length === 1, (r.corp.match(/type="checkbox"[^>]*checked/g) || []).length);
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "produse", ["l_" + lf[0].id]: "1", ["l_" + lf[1].id]: "1" } });
  bine("toate produsele bifate: refuz, nu e nimic de ajustat", /eroare=/.test(unde(r)) && baza("2026-12") === 600, unde(r));
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "produse" } });
  bine("niciun produs bifat: refuz", /eroare=/.test(unde(r)));

  console.log("\n── Parțial, pe valoare ─────────────────────────────────────");
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "valoare", valoare: "250,50" } });
  egal("„250,50” → baza 250,50; o singură ajustare activă", [baza("2026-12"), Number(unul(`SELECT COUNT(*) FROM comision_ajustari WHERE factura_id = ${F1} AND activ = 1`)), Number(unul(`SELECT COUNT(*) FROM comision_ajustari WHERE factura_id = ${F1}`))], [250.5, 1, 2]);
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "valoare", valoare: "1500" } });
  bine("valoare peste factură: refuz", /eroare=/.test(unde(r)) && baza("2026-12") === 250.5, unde(r));
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, ALT, { body: { fel: "exclusa" } });
  egal("alt agent nu poate ajusta", [unde(r), baza("2026-12")], ["/crm/comision", 250.5]);

  console.log("\n── Scoasă din calcul și pusă înapoi ────────────────────────");
  r = await cer("post", `/crm/comision/factura/${F1}/ajusteaza`, AGENT, { body: { fel: "exclusa" } });
  egal("scoasă: baza zero, factura rămâne încasată", [baza("2026-12"), platiF(F1).length], [0, 1]);
  r = await cer("get", "/crm/comision", AGENT);
  bine("pe pagina de comision: semnul „scoasă din comision” și legătura „ajustează”", r.cod === 200 && r.corp.includes("scoasă din comision") && r.corp.includes(`/crm/comision/factura/${F1}`), r.cod);
  r = await cer("post", `/crm/comision/factura/${F1}/intreaga`, AGENT);
  egal("pusă înapoi întreagă: baza 1000", baza("2026-12"), 1000);

  console.log("\n── Încasată cu OP ──────────────────────────────────────────");
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03" } });
  bine("fără fișier: refuz, nicio plată", /eroare=/.test(unde(r)) && platiF(F2).length === 0, unde(r));
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03", __files: { fisier: [{ filename: "op.exe", contentType: "application/octet-stream", data: Buffer.from("MZ...") }] } } });
  bine("fișier care nu e imagine sau PDF: refuz", /eroare=/.test(unde(r)) && platiF(F2).length === 0);
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2099-01-01", __files: { fisier: [PDF] } } });
  bine("dată în viitor: refuz", /eroare=/.test(unde(r)) && platiF(F2).length === 0);
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-11-01", __files: { fisier: [PDF] } } });
  bine("dată înaintea facturii: refuz", /eroare=/.test(unde(r)) && platiF(F2).length === 0);
  drivePica = true;
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03", __files: { fisier: [PDF] } } });
  bine("Drive nu răspunde: factura NU se trece încasată", /eroare=/.test(unde(r)) && /NU%20a%20fost/.test(unde(r)) && platiF(F2).length === 0 && fct(F2).status === "emisa", unde(r).slice(0, 200));
  drivePica = false;
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, ALT, { body: { data: "2026-12-03", __files: { fisier: [PDF] } } });
  egal("alt agent nu poate", [unde(r), platiF(F2).length], ["/crm/comision", 0]);
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03", suma: "5000", __files: { fisier: [PDF] } } });
  bine("sumă peste rest: refuz", /eroare=/.test(unde(r)) && platiF(F2).length === 0);
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03", __files: { fisier: [PDF] } } });
  egal("cu PDF și dată: plată pe tot restul, la data de pe OP; factura devine „plătită”", [platiF(F2), fct(F2).status], [[[1210, "2026-12-03", "OP urcat de agent", 1, null]], "platita"]);
  bine("fișierul a ajuns în Drive, în „OP clienți/luna/client”, cu nume care se înțelege", urcate.length === 1 && /^OP_CAJ\d+_2026-12-03_1210\.00lei\.pdf$/.test(urcate[0].nume) && urcate[0].parinte === "folder:OP clienți/2026-12/Cajtest Client SRL", JSON.stringify([urcate[0] && urcate[0].nume, urcate[0] && urcate[0].parinte]));
  egal("legătura din Drive e pe plată", q(`SELECT dovada_link, dovada_drive_id, pusa_de FROM plati WHERE factura_id = ${F2}`).map((x) => [x.dovada_link, x.dovada_drive_id, Number(x.pusa_de)]), [["https://drive.test/1", "drv1", AGENT.id]]);
  egal("încasarea cu OP aduce comision în luna de pe OP", baza("2026-12"), 2000);
  r = await cer("post", `/crm/comision/factura/${F2}/incasata`, AGENT, { body: { data: "2026-12-03", __files: { fisier: [PDF] } } });
  bine("a doua oară: deja încasată integral", /eroare=/.test(unde(r)) && platiF(F2).length === 1);
  r = await cer("get", `/crm/comision/factura/${F2}`, AGENT);
  bine("pagina: OP-ul cu legătură, „retrage”, fără formular de încasare", r.corp.includes("data-op-link") && r.corp.includes("data-retrage") && r.corp.includes("data-deja-incasata") && !r.corp.includes("data-incasata>"), r.cod);

  console.log("\n── Încasarea reală din SmartBill nu se numără a doua oară ──");
  let rez = await PUNTE.HANDLERE.incasari([{ factura: `CAJ${F2}`, suma: 1210, data: "2026-12-05", metoda: "transfer bancar" }]);
  egal("aceeași sumă, altă dată: plata agentului rămâne, cu data ei, „confirmată”; nimic scris în plus", [platiF(F2), rez.incasari_scrise, rez.op_agent_confirmate, fct(F2).status], [[[1210, "2026-12-03", "OP urcat de agent", 1, "2026-12-05"]], 0, 1, "platita"]);
  rez = await PUNTE.HANDLERE.incasari([{ factura: `CAJ${F2}`, suma: 1210, data: "2026-12-05", metoda: "transfer bancar" }]);
  egal("puntea trece iar peste aceeași încasare: tot o singură plată", [platiF(F2).length, rez.incasari_scrise], [1, 0]);
  const plataF2 = unul(`SELECT id FROM plati WHERE factura_id = ${F2}`);
  r = await cer("post", `/crm/comision/plata-op/${plataF2}/retrage`, AGENT);
  bine("plata confirmată de SmartBill nu se mai retrage", /eroare=/.test(unde(r)) && platiF(F2)[0][3] === 1, unde(r));

  console.log("\n── OP parțial, apoi încasarea reală mai mare ───────────────");
  r = await cer("post", `/crm/comision/factura/${F3}/incasata`, AGENT, { body: { data: "2026-12-04", suma: "500", __files: { fisier: [POZA] } } });
  egal("500 lei cu poză: „plătită parțial”", [platiF(F3), fct(F3).status], [[[500, "2026-12-04", "OP urcat de agent", 1, null]], "platita_partial"]);
  const plataF3 = unul(`SELECT id FROM plati WHERE factura_id = ${F3}`);
  r = await cer("post", `/crm/comision/plata-op/${plataF3}/retrage`, ALT);
  bine("alt agent nu o poate retrage", platiF(F3)[0][3] === 1);
  r = await cer("post", `/crm/comision/plata-op/${plataF3}/retrage`, AGENT);
  egal("agentul o retrage: factura e iar neîncasată", [platiF(F3)[0][3], fct(F3).status], [0, "emisa"]);
  r = await cer("post", `/crm/comision/factura/${F3}/incasata`, AGENT, { body: { data: "2026-12-04", suma: "500", __files: { fisier: [Object.assign({}, POZA, { data: Buffer.from([0xff, 0xd8, 0xff, 9, 9]) })] } } });
  rez = await PUNTE.HANDLERE.incasari([{ factura: `CAJ${F3}`, suma: 1210, data: "2026-12-07", metoda: "transfer bancar" }]);
  const active = platiF(F3).filter((x) => x[3] === 1);
  egal("SmartBill aduce 1210: OP-ul de 500 rămâne confirmat, se scrie doar diferența de 710", [active.map((x) => [x[0], x[1], x[4]]), active.reduce((s, x) => s + x[0], 0), fct(F3).status], [[[500, "2026-12-04", "2026-12-07"], [710, "2026-12-07", null]], 1210, "platita"]);
  rez = await PUNTE.HANDLERE.incasari([{ factura: `CAJ${F3}`, suma: 1210, data: "2026-12-07", metoda: "transfer bancar" }]);
  egal("…iar la a doua trecere nu se mai scrie nimic", [platiF(F3).filter((x) => x[3] === 1).length, rez.incasari_scrise], [2, 0]);

  console.log("\n── Comisionul viitor ține cont de ajustare ─────────────────");
  q(`DELETE FROM plati WHERE factura_id = ${F3}`); q(`UPDATE facturi SET status = 'emisa' WHERE id = ${F3}`);
  await CA.pune({ facturaId: F3, fel: "valoare", valoare: "100", user: AGENT });
  r = await cer("get", "/crm/comision", AGENT);
  bine("factura neîncasată apare cu „parțial 10%” și cu legătura de ajustare", r.cod === 200 && r.corp.includes("parțial 10%") && r.corp.includes(`/crm/comision/factura/${F3}`), r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (_) {} process.exit(1); });
