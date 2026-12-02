"use strict";
// Anunțurile pop-up: agentul află că factura lui a fost validată.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „După validare de către financiar, agentul
// primește un mesaj pop-up cu factura […] a fost validată și este gata."
//
// CE APĂRĂ:
//   • validarea lasă un anunț agentului facturii și celui care a făcut-o —
//     o singură dată fiecăruia, nu și celui care a validat;
//   • anunțul spune care factură, pentru ce client, cine a validat-o, și duce
//     la factură; poartă numărul din SmartBill când factura îl are;
//   • fiecare își vede doar anunțurile lui și doar el le poate marca văzute;
//   • un anunț văzut nu mai apare; unul nevăzut apare la fiecare pagină;
//   • pagina oricărui om autentificat aduce anunțurile; pagina de login, nu;
//   • ce scrie într-un anunț nu ajunge HTML, iar legătura nu poate duce afară;
//   • validarea nu cade dacă anunțul nu se poate scrie.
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
for (const m of ["facturi", "anunturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const AN = require(path.join(RAD, "lib", "anunturi.js"));
const R = require(path.join(RAD, "lib", "render.js"));
const AUTH = require(path.join(RAD, "lib", "auth.js"));

const FIN = { id: 98811, nume: "Financiar Test", rol: "financiar" };
const AGENT = { id: 98812, nume: "Gabriela Test", rol: "vanzari" };
const COLEG = { id: 98813, nume: "Coleg Test", rol: "vanzari" };
const P = 98821;
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 98811 AND 98819`);
  q(`DELETE FROM miscari_stoc WHERE document_ref LIKE 'Factura ANT %'`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 98811 AND 98819`);
}
const ciorna = (agent, creata) => Number(unul(`INSERT INTO facturi (partener_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ) VALUES (${P}, 'vanzare', 'ANT', 'ciorna', '2026-12-02', ${agent || "NULL"}, ${creata || "NULL"}, 1) RETURNING id`));
const anunturi = (u) => q(`SELECT id, titlu, mesaj, legatura, eticheta_legatura, cheie, de_la, vazut_la FROM anunturi_utilizator WHERE utilizator_id = ${u} ORDER BY id`);
const aleMele = async (user) => { const r = await cer("get", "/anunturi/ale-mele", user); return { cod: r.cod, lista: JSON.parse(r.corp).anunturi }; };

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (98811,'Financiar Test','f.an@test.ro','x','y','financiar'), (98812,'Gabriela Test','g.an@test.ro','x','y','vanzari'), (98813,'Coleg Test','c.an@test.ro','x','y','vanzari')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Antest Client SRL', 'RO988211', 'client')`);

  console.log("── Validarea lasă anunțul ───────────────────────────────────");
  const f1 = ciorna(AGENT.id, AGENT.id);
  let r = await cer("post", `/facturi/${f1}/valideaza`, FIN);
  const nr1 = Number(unul(`SELECT numar FROM facturi WHERE id = ${f1}`));
  egal("factura e validată", [unul(`SELECT status FROM facturi WHERE id = ${f1}`), nr1 > 0, unde(r).startsWith(`/facturi/${f1}?mesaj=`)], ["emisa", true, true]);
  let a = anunturi(AGENT.id);
  egal("agentul ei are un anunț — unul singur, deși e și agentul, și cel care a făcut-o", a.length, 1);
  egal("…care spune care factură, pentru ce client și cine a validat-o, și duce la factură", [a[0].titlu, a[0].mesaj, a[0].legatura, a[0].eticheta_legatura, Number(a[0].de_la), a[0].vazut_la],
    [`Factura ANT ${nr1} a fost validată`, `Factura ANT ${nr1} pentru Antest Client SRL a fost validată de Financiar Test și e gata: o poți deschide, tipări sau descărca. Încă nu are număr din SmartBill; foaia din ERP poartă numărul ANT ${nr1}.`, `/facturi/${f1}`, "Deschide factura", FIN.id, null]);
  egal("cel care a validat nu primește nimic; nici un coleg fără legătură cu factura", [anunturi(FIN.id).length, anunturi(COLEG.id).length], [0, 0]);

  const f2 = ciorna(AGENT.id, COLEG.id);
  q(`UPDATE facturi SET smartbill_sync_la = '2026-12-02 08:00:00', smartbill_serie = 'CSHM', smartbill_numar = '3500' WHERE id = ${f2}`);
  await cer("post", `/facturi/${f2}/valideaza`, FIN);
  egal("factură făcută de un coleg pe clientul agentului: o află amândoi", [anunturi(AGENT.id).length, anunturi(COLEG.id).length], [2, 1]);
  egal("…cu numărul din SmartBill, când factura îl are", anunturi(COLEG.id)[0].mesaj, "Factura CSHM 3500 pentru Antest Client SRL a fost validată de Financiar Test și e gata: o poți deschide, tipări sau descărca.");
  const f3 = ciorna(FIN.id, FIN.id);
  await cer("post", `/facturi/${f3}/valideaza`, FIN);
  egal("factura făcută și validată de același om nu-i lasă anunț lui însuși", anunturi(FIN.id).length, 0);
  egal("același anunț nu se scrie de două ori", [await AN.facturaValidata({ factura: { id: f1, agent_id: AGENT.id, creata_de: AGENT.id }, validator: FIN }), anunturi(AGENT.id).length], [0, 2]);
  egal("un anunț care nu se poate scrie nu aruncă (validarea nu are voie să cadă din cauza lui)", [await AN.facturaValidata({ factura: { id: 0, agent_id: AGENT.id }, validator: FIN }), await AN.facturaValidata({ factura: null, validator: null })], [0, 0]);

  console.log("\n── Agentul îl vede și îl închide ────────────────────────────");
  let m = await aleMele(AGENT);
  egal("pagina agentului primește cele două anunțuri nevăzute, cel mai vechi întâi", [m.cod, m.lista.map((x) => x.legatura), Object.keys(m.lista[0]).sort()], [200, [`/facturi/${f1}`, `/facturi/${f2}`], ["creat_la", "eticheta_legatura", "id", "legatura", "mesaj", "titlu"]]);
  egal("colegul le vede doar pe ale lui; financiarul, niciunul; neautentificat, nimic", [(await aleMele(COLEG)).lista.length, (await aleMele(FIN)).lista.length, (await aleMele(null)).cod], [1, 0, 401]);
  const id1 = m.lista[0].id;
  await cer("post", `/anunturi/${id1}/vazut`, COLEG);
  egal("altcineva nu-i poate marca anunțul ca văzut", (await aleMele(AGENT)).lista.length, 2);
  r = await cer("post", `/anunturi/${id1}/vazut`, AGENT);
  m = await aleMele(AGENT);
  egal("„Am văzut”: anunțul nu mai apare; celălalt rămâne până e văzut și el", [JSON.parse(r.corp).ok, m.lista.map((x) => x.legatura), Boolean(anunturi(AGENT.id)[0].vazut_la)], [true, [`/facturi/${f2}`], true]);
  egal("toți cei autentificați au voie pe rutele de anunțuri, oricare le-ar fi bifele", ["vanzari", "depozit", "productie", "financiar"].map((x) => AUTH.poateAccesa(x, "/anunturi/ale-mele") && AUTH.poateAccesa({ rol: x, sectiuni: "/depozit" }, "/anunturi/5/vazut")), [true, true, true, true]);

  console.log("\n── În pagină ────────────────────────────────────────────────");
  const pag = R.layout({ user: AGENT, title: "Comenzi", active: "/comenzi", body: "<p>x</p>" });
  bine("orice pagină a omului autentificat aduce anunțurile, la încărcare și apoi o dată pe minut", pag.includes('fetch("/anunturi/ale-mele"') && pag.includes("setInterval(intreaba, 60000)") && pag.includes("Am văzut") && pag.includes("anunt-fundal"));
  bine("pagina fără om autentificat nu întreabă nimic", !R.layout({ user: null, title: "x", active: "/", body: "" }).includes("/anunturi/ale-mele"));
  const sc = AN.inPagina();
  bine("textele anunțului se pun ca text, niciodată ca HTML", !/innerHTML|insertAdjacentHTML|document\.write/.test(sc) && (sc.match(/textContent/g) || []).length >= 5);
  // Scriptul din pagină trebuie să fie JavaScript corect.
  let eJs = true; try { new Function(sc.match(/<script>([\s\S]*)<\/script>/)[1]); } catch (e) { eJs = e.message; }
  egal("scriptul din pagină e JavaScript valid", eJs, true);
  egal("legătura unui anunț duce doar înăuntrul ERP-ului", ["/facturi/12", "/comenzi/5?x=1#a", "https://rau.example", "//rau.example", "javascript:alert(1)", '/a"onclick="x', ""].map(AN.legaturaBuna), ["/facturi/12", "/comenzi/5?x=1#a", null, null, null, null, null]);
  const idRau = await AN.pune({ utilizatorId: COLEG.id, titlu: "<b>Atenție</b>", mesaj: "<script>x</script>", legatura: "https://rau.example", cheie: "proba-rau" });
  const rau = (await aleMele(COLEG)).lista.find((x) => x.id === idRau);
  egal("un anunț cu legătură spre afară ajunge la om fără ea; textul rămâne text", [rau.legatura, rau.titlu, rau.mesaj], [null, "<b>Atenție</b>", "<script>x</script>"]);
  egal("anunț fără om sau fără titlu nu se scrie", [await AN.pune({ utilizatorId: 0, titlu: "x" }), await AN.pune({ utilizatorId: COLEG.id, titlu: " " })], [0, 0]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
