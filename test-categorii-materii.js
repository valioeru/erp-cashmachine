"use strict";
// CATEGORIILE MATERIILOR PRIME: propuse de ERP, validate de om (lib/categorii-materii.js).
//
// CE A CERUT VALI, 17.12.2026: „Putem să facem și noi categorisirea materiilor
// prime într-o pagină de configurare… nu, le sugerezi tu și noi modificăm / validăm."
//
// CE APĂRĂ:
//   • propunerea se citește din denumire: felul, polimerul, MFI-ul, culoarea;
//     denumirea care nu spune destul rămâne fără propunere;
//   • pe pagină apar doar materiile prime; nimic nu se scrie până nu validează omul;
//   • se validează doar rândurile bifate, cu categoria scrisă de om (nu cea propusă);
//   • validarea scrie categoria pe produs, cu jurnal, și categoria se poate pune în rețetă;
//   • „Schimbă" întoarce materia la „De validat", fără să-i șteargă categoria.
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
for (const m of ["depozit-livrari", "ct-park", "produse", "retete"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const CM = require(path.join(RAD, "lib", "categorii-materii.js"));
const ADMIN = { id: 99801, nume: "Cm Admin", rol: "admin" };
const M1 = 99821, M2 = 99822, M3 = 99823, M4 = 99824, ALT = 99825, FIN = 99826;
const PRODUSE = [M1, M2, M3, M4, ALT, FIN];
function curata() {
  q(`DELETE FROM produse_categorii_jurnal WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM produse WHERE id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const col = (id, c) => unul(`SELECT ${c} FROM produse WHERE id = ${id}`);

(async () => {
  console.log("── Propunerea, din denumire ─────────────────────────────────");
  const P = (n) => CM.propune(n);
  egal("granulă cu polimer; LLDPE nu e luat drept LDPE; metalocen", [P("Granula LLDPE Sabic 6821NE 25kg"), P("LDPE B21/2"), P("HDPE F00952"), P("mLLDPE Exceed 1018")], ["Granulă LLDPE", "Granulă LDPE", "Granulă HDPE", "Granulă mLLDPE"]);
  egal("MFI-ul scris în denumire intră în categorie", [P("LDPE B21/2 MFI2 aditivat"), P("PP MFI 3.5 homopolimer")], ["Granulă LDPE MFI 2", "Granulă PP MFI 3,5"]);
  egal("regranulat, cu polimer și culoare", [P("LDPE REGRANULAT COLOR_Ital plast"), P("LDPE REGRANULAT NATUR_Ital Plast (natur)"), P("REGRANULATE NAV103 100")], ["Regranulat LDPE color", "Regranulat LDPE natur", "Regranulat"]);
  egal("folie și masterbatch", [P("FOLIE FILM 920 X 0.045 LDPE AL/NE CL234"), P("CB_08folie LDPE pungi 410X330"), P("Masterbatch alb 70%")], ["Folie LDPE", "Folie LDPE", "Masterbatch alb"]);
  egal("denumirea care nu spune destul: fără propunere", [P("Tub carton 76"), P(""), P(null)], ["", "", ""]);

  console.log("\n── Pagina ───────────────────────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, 'Cm Admin', 'cm@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, categorie, gestiune, categorie_depozit) VALUES
      (${M1}, 'CM-1', 'Cmtest LDPE LD105BR Exxon', 'kg', 'diverse', 'Materie prima', NULL), (${M2}, 'CM-2', 'Cmtest LDPE 2102 Sabic', 'kg', 'diverse', NULL, 'materie primă'),
      (${M3}, 'CM-3', 'Cmtest LLDPE 6821', 'kg', 'Produse polietilena', 'Materie prima', NULL), (${M4}, 'CM-4', 'Cmtest tub carton', 'buc', NULL, 'Materie prima', NULL),
      (${ALT}, 'CM-A', 'Cmtest LDPE sac gata', 'buc', 'Saci', 'Marfuri', 'produse finite'), (${FIN}, 'CM-F', 'Cmtest sac 80 l', 'buc', NULL, NULL, NULL)`);
  const mea = async () => (await CM.lista()).filter((m) => PRODUSE.includes(m.id));
  let l = await mea();
  egal("în listă sunt doar materiile prime (după gestiune sau categoria simplă), cu propunerea lor", l.map((m) => [m.id, m.propusa, m.deScris, m.validata]), [[M2, "Granulă LDPE", "Granulă LDPE", false], [M1, "Granulă LDPE", "Granulă LDPE", false], [M3, "Granulă LLDPE", "Granulă LLDPE", false], [M4, "", "", false]]);
  let r = await cer("get", "/productie/retete/categorii-materii", ADMIN, { query: { q: "cmtest" } });
  bine("pagina: materiile de validat, cu căsuța completată cu propunerea; cea fără propunere o spune", r.cod === 200 && r.corp.includes("data-categorii-de-validat") && r.corp.includes(`name="c_${M1}" value="Granulă LDPE"`) && r.corp.includes(`name="c_${M4}" value=""`) && r.corp.includes("fără propunere") && !r.corp.includes("Cmtest LDPE sac gata"), r.cod);
  egal("nimic nu s-a scris doar din propunere", [col(M1, "categorie"), col(M1, "categorie_materie_validata_la")], ["diverse", null]);
  r = await cer("get", "/productie/retete", ADMIN, { query: {} });
  bine("din Rețete se ajunge la pagină", r.corp.includes("data-spre-categorii-materii"), r.cod);

  console.log("\n── Validarea ────────────────────────────────────────────────");
  r = await cer("post", "/productie/retete/categorii-materii", ADMIN, { body: { ["c_" + M1]: "Granulă LDPE" } });
  bine("nimic bifat: nu se scrie nimic, cu mesaj", /eroare=/.test(unde(r)) && col(M1, "categorie") === "diverse", unde(r));
  r = await cer("post", "/productie/retete/categorii-materii", ADMIN, { body: { ["v_" + M1]: "1", ["c_" + M1]: "  Granulă  LDPE MFI 2 ", ["v_" + M2]: "1", ["c_" + M2]: "Granulă LDPE MFI 2", ["c_" + M3]: "Granulă LLDPE", ["v_" + M4]: "1", ["c_" + M4]: "" } });
  egal("se scriu doar cele bifate, cu categoria scrisă de om (curățată); nebifata și cea fără categorie rămân", [/ok=/.test(unde(r)), col(M1, "categorie"), col(M2, "categorie"), col(M3, "categorie"), col(M4, "categorie"), Boolean(col(M1, "categorie_materie_validata_la")), col(M1, "categorie_materie_validata_de"), col(M3, "categorie_materie_validata_la"), col(M4, "categorie_materie_validata_la")], [true, "Granulă LDPE MFI 2", "Granulă LDPE MFI 2", "Produse polietilena", null, true, "Cm Admin", null, null]);
  egal("schimbarea rămâne în jurnalul categoriilor", q(`SELECT vechi, nou, de FROM produse_categorii_jurnal WHERE produs_id = ${M1}`).map((x) => [x.vechi, x.nou, x.de]), [["diverse", "Granulă LDPE MFI 2", "Cm Admin"]]);
  l = await mea();
  const rez = CM.rezumat(l);
  egal("categoria validată: 2 produse, se poate pune în rețetă", rez.map((g) => [g.categorie, g.n, g.bun]), [["Granulă LDPE MFI 2", 2, true]]);
  r = await cer("get", "/productie/retete/categorii-materii", ADMIN, { query: { q: "cmtest" } });
  bine("pagina: cele validate au trecut jos, cu cine și când; rămân de validat celelalte două", r.corp.includes("data-redeschide") && r.corp.includes("Cm Admin") && r.corp.includes(`name="c_${M3}"`) && !r.corp.includes(`name="c_${M1}"`), r.cod);
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:Granulă LDPE MFI 2", cantitate: "0,02" } });
  egal("categoria validată se pune în rețetă", [/categorie_ok=/.test(unde(r)), q(`SELECT componenta_id, categorie FROM retete_componente WHERE produs_id = ${FIN}`).map((x) => [Number(x.componenta_id), x.categorie])], [true, [[M1, "Granulă LDPE MFI 2"]]]);

  console.log("\n── Categorii noi ────────────────────────────────────────────");
  q(`DELETE FROM categorii_materii_prime WHERE nume LIKE 'Cmtest%' OR nume = 'Granulă LDPE MFI 2'`);
  r = await cer("post", "/productie/retete/categorii-materii/categorie", ADMIN, { body: { nume: "  Cmtest  Granulă LDPE MFI 0,8 " } });
  egal("categoria nouă se face, cu numele curățat", [/ok=/.test(unde(r)), (await CM.definite()).filter((d) => /^Cmtest/.test(d.nume)).map((d) => [d.nume, d.creat_de])], [true, [["Cmtest Granulă LDPE MFI 0,8", "Cm Admin"]]]);
  r = await cer("post", "/productie/retete/categorii-materii/categorie", ADMIN, { body: { nume: "cmtest granulă ldpe mfi 0,8" } });
  bine("aceeași categorie a doua oară (alte litere mari): refuzată", /eroare=/.test(unde(r)) && /exist/.test(decodeURIComponent(unde(r))), unde(r));
  r = await cer("post", "/productie/retete/categorii-materii/categorie", ADMIN, { body: { nume: " " } });
  bine("fără nume: refuzată", /eroare=/.test(unde(r)));
  r = await cer("get", "/productie/retete/categorii-materii", ADMIN, { query: { q: "cmtest" } });
  bine("pagina: formularul „Categorie nouă”, categoria în lista de ales și în tabel cu 0 produse și „Scoate”", r.corp.includes("data-categorie-noua") && r.corp.includes('<option value="Cmtest Granulă LDPE MFI 0,8">') && r.corp.includes("încă niciun produs validat în ea") && r.corp.includes("data-scoate-categorie"), r.cod);
  r = await cer("post", "/productie/retete/categorii-materii", ADMIN, { body: { ["v_" + M3]: "1", ["c_" + M3]: "Cmtest Granulă LDPE MFI 0,8" } });
  egal("materia validată pe categoria nouă", col(M3, "categorie"), "Cmtest Granulă LDPE MFI 0,8");
  r = await cer("post", "/productie/retete/categorii-materii/categorie/scoate", ADMIN, { body: { nume: "Cmtest Granulă LDPE MFI 0,8" } });
  egal("scoasă din listă: produsul își păstrează categoria", [/ok=/.test(unde(r)), (await CM.definite()).filter((d) => /^Cmtest/.test(d.nume)).length, col(M3, "categorie")], [true, 0, "Cmtest Granulă LDPE MFI 0,8"]);
  q(`DELETE FROM categorii_materii_prime WHERE nume LIKE 'Cmtest%' OR nume = 'Granulă LDPE MFI 2'`);

  console.log("\n── Schimbă ──────────────────────────────────────────────────");
  r = await cer("post", `/productie/retete/categorii-materii/${M2}/redeschide`, ADMIN, { body: {} });
  l = await mea();
  egal("materia se întoarce la „De validat”, cu categoria ei în căsuță (nu propunerea)", [col(M2, "categorie"), col(M2, "categorie_materie_validata_la"), l.find((m) => m.id === M2).validata, l.find((m) => m.id === M2).deScris], ["Granulă LDPE MFI 2", null, false, "Granulă LDPE MFI 2"]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
