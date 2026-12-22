"use strict";
// CATEGORIILE MATERIILOR PRIME: definite de om, cu materiile puse de om (lib/categorii-materii.js).
//
// CE A CERUT VALI, 17.12.2026: „Tu trebuie să dai categorii definite de noi, băgăm în ele diverse
// materii prime care pot fi interschimbabile, iar la rețetă aleg ce e în stoc sau ce aleg eu dacă
// sunt mai multe."
//
// CE APĂRĂ:
//   • categoriile le face omul; aceeași de două ori e refuzată; cea goală și nefolosită se șterge;
//   • materiile se pun în categorie una câte una sau bifate; unități amestecate sunt refuzate;
//   • categoria din nomenclator (cea cu adaosul) NU se atinge;
//   • ERP-ul doar spune cu ce seamănă o materie, nu o mută singur;
//   • categoria cu materii se poate pune în rețetă; categoria cu materii sau pusă în rețete nu se șterge;
//   • materia scoasă din categorie: rândul de rețetă trece pe altă materie din ea; ultima nu se poate scoate.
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
for (const m of ["produse", "retete"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const CAT = "Cmtest Granulă LDPE MFI 2", CAT2 = "Cmtest Tuburi";
const P = "/productie/retete/categorii-materii";
function curata() {
  q(`DELETE FROM retete_istoric WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM retete_componente WHERE produs_id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM produse WHERE id IN (${PRODUSE.join(",")})`);
  q(`DELETE FROM categorii_materii_prime WHERE nume LIKE 'Cmtest%'`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
const col = (id, c) => unul(`SELECT ${c} FROM produse WHERE id = ${id}`);
const definite = async () => (await CM.definite()).filter((d) => /^Cmtest/.test(d.nume)).map((d) => d.nume);

(async () => {
  console.log("── Cu ce seamănă o materie (doar un ajutor) ─────────────────");
  const S = (n) => CM.propune(n);
  egal("din denumire: felul, polimerul, MFI-ul, culoarea", [S("Granula LLDPE Sabic 6821NE 25kg"), S("LDPE B21/2 MFI2 aditivat"), S("LDPE REGRANULAT NATUR_Ital Plast"), S("Masterbatch alb 70%"), S("Tub carton 76")], ["Granulă LLDPE", "Granulă LDPE MFI 2", "Regranulat LDPE natur", "Masterbatch alb", ""]);

  console.log("\n── Categoriile le face omul ─────────────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, 'Cm Admin', 'cm@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura, categorie, gestiune, categorie_depozit) VALUES
      (${M1}, 'CM-1', 'Cmtest LDPE LD105BR Exxon', 'kg', 'diverse', 'Materie prima', NULL), (${M2}, 'CM-2', 'Cmtest LDPE 2102 Sabic', 'kg', 'diverse', NULL, 'materie primă'),
      (${M3}, 'CM-3', 'Cmtest LLDPE 6821', 'kg', 'Produse polietilena', 'Materie prima', NULL), (${M4}, 'CM-4', 'Cmtest tub carton', 'buc', NULL, 'Materie prima', NULL),
      (${ALT}, 'CM-A', 'Cmtest LDPE sac gata', 'buc', 'Saci', 'Marfuri', 'produse finite'), (${FIN}, 'CM-F', 'Cmtest sac 80 l', 'buc', NULL, NULL, NULL)`);
  let r = await cer("get", P, ADMIN, { query: { q: "cmtest" } });
  bine("pagina, la început: formularul „Categorie nouă”, materiile prime fără categorie cu „seamănă cu”, fără produsul finit", r.cod === 200 && r.corp.includes("data-categorie-noua") && r.corp.includes("data-materii-fara-categorie") && r.corp.includes("Cmtest LDPE LD105BR Exxon") && r.corp.includes("data-seamana") && !r.corp.includes("Cmtest LDPE sac gata"), r.cod);
  r = await cer("post", P + "/categorie", ADMIN, { body: { nume: "  Cmtest  Granulă LDPE MFI 2 " } });
  egal("categoria nouă, cu numele curățat", [/ok=/.test(unde(r)), await definite()], [true, [CAT]]);
  r = await cer("post", P + "/categorie", ADMIN, { body: { nume: "cmtest granulă ldpe mfi 2" } });
  bine("aceeași a doua oară (alte litere): refuzată", /eroare=/.test(unde(r)) && /exist/.test(decodeURIComponent(unde(r))));
  r = await cer("post", P + "/categorie", ADMIN, { body: { nume: " " } });
  bine("fără nume: refuzată", /eroare=/.test(unde(r)));
  await cer("post", P + "/categorie", ADMIN, { body: { nume: CAT2 } });

  console.log("\n── Materiile le pune omul ───────────────────────────────────");
  r = await cer("post", P + "/pune", ADMIN, { body: { categorie: CAT, materie_id: String(M1) } });
  egal("o materie aleasă din listă: pusă în categorie; categoria din nomenclator neatinsă", [/ok=/.test(unde(r)), col(M1, "categorie_materie"), col(M1, "categorie")], [true, CAT, "diverse"]);
  r = await cer("post", P + "/pune", ADMIN, { body: { categorie: CAT, ["m_" + M2]: "1", ["m_" + M3]: "1" } });
  egal("mai multe bifate deodată", [col(M2, "categorie_materie"), col(M3, "categorie_materie")], [CAT, CAT]);
  r = await cer("post", P + "/pune", ADMIN, { body: { categorie: CAT, materie_id: String(M4) } });
  bine("materie în altă unitate (buc într-o categorie în kg): refuzată, cu motivul", /eroare=/.test(unde(r)) && /unit/.test(decodeURIComponent(unde(r))) && col(M4, "categorie_materie") === null, unde(r));
  r = await cer("post", P + "/pune", ADMIN, { body: { categorie: "Cmtest Inventată", materie_id: String(M4) } });
  bine("categorie nedefinită: refuzată — ERP-ul nu face categorii singur", /eroare=/.test(unde(r)) && col(M4, "categorie_materie") === null && (await definite()).length === 2, unde(r));
  r = await cer("post", P + "/pune", ADMIN, { body: { categorie: CAT } });
  bine("nimic ales: refuzat", /eroare=/.test(unde(r)));
  const cat = CM.peCategorii((await CM.lista()).filter((m) => PRODUSE.includes(m.id)), (await CM.definite()).filter((d) => /^Cmtest/.test(d.nume)));
  egal("categoriile: cea cu trei materii se poate pune în rețetă; cea goală nu", cat.map((g) => [g.categorie, g.materii.length, g.bun, g.goala]), [[CAT, 3, true, false], [CAT2, 0, false, true]]);
  r = await cer("get", P, ADMIN, { query: { q: "cmtest" } });
  bine("pagina: categoria cu materiile ei și „Scoate din categorie”; cea goală are „Șterge categoria”; în listă rămâne doar tubul", r.corp.includes(`data-categorie="${CAT}"`) && r.corp.includes("data-scoate-materie") && r.corp.includes("data-scoate-categorie") && r.corp.includes("se poate pune în rețetă") && new RegExp(`name="m_${M4}"`).test(r.corp) && !new RegExp(`name="m_${M1}"`).test(r.corp), r.cod);

  console.log("\n── În rețetă ────────────────────────────────────────────────");
  r = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
  bine("în lista de componente apare doar categoria cu materii, nu cea goală și nu categoriile din nomenclator", r.corp.includes(`value="cat:${CAT}" data-optiune-categorie>CATEGORIE · ${CAT} — alegi materia la producție (3 materii)`) && !r.corp.includes(`value="cat:${CAT2}"`) && !r.corp.includes('value="cat:diverse"'), r.cod);
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:" + CAT, cantitate: "0,02" } });
  egal("categoria pusă în rețetă", [/categorie_ok=/.test(unde(r)), q(`SELECT componenta_id, categorie FROM retete_componente WHERE produs_id = ${FIN}`).map((x) => [Number(x.componenta_id), x.categorie])], [true, [[M1, CAT]]]);
  { const rf = await cer("get", `/produse/${FIN}`, ADMIN, { query: {} });
    bine("pagina produsului arată formula costului din rețetă și prețul fiecărei componente", rf.corp.includes("data-formula-pret") && rf.corp.includes("Preț componentă") && /cantitate × prețul fiecărei componente/.test(rf.corp), rf.cod); }
  r = await cer("post", `/produse/${FIN}/reteta`, ADMIN, { body: { componenta_id: "cat:diverse", cantitate: "1" } });
  bine("o categorie din nomenclator nu se poate pune în rețetă", /categorie_eroare=/.test(unde(r)), unde(r));

  console.log("\n── Scoaterea ────────────────────────────────────────────────");
  r = await cer("post", P + "/categorie/scoate", ADMIN, { body: { nume: CAT } });
  bine("categoria cu materii nu se șterge", /eroare=/.test(unde(r)) && (await definite()).includes(CAT), unde(r));
  r = await cer("post", `${P}/materie/${M1}/scoate`, ADMIN, { body: {} });
  egal("materia scrisă pe rândul rețetei, scoasă din categorie: rândul trece pe altă materie din ea", [/ok=/.test(unde(r)), col(M1, "categorie_materie"), q(`SELECT componenta_id, categorie FROM retete_componente WHERE produs_id = ${FIN}`).map((x) => [Number(x.componenta_id), x.categorie])], [true, null, [[M2, CAT]]]);
  await cer("post", `${P}/materie/${M3}/scoate`, ADMIN, { body: {} });
  r = await cer("post", `${P}/materie/${M2}/scoate`, ADMIN, { body: {} });
  bine("ultima materie a unei categorii puse în rețetă nu se poate scoate", /eroare=/.test(unde(r)) && col(M2, "categorie_materie") === CAT, unde(r));
  q(`DELETE FROM retete_componente WHERE produs_id = ${FIN}`);
  r = await cer("post", `${P}/materie/${M2}/scoate`, ADMIN, { body: {} });
  r = await cer("post", P + "/categorie/scoate", ADMIN, { body: { nume: CAT } });
  egal("goală și nefolosită: se șterge", [/ok=/.test(unde(r)), await definite()], [true, [CAT2]]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
