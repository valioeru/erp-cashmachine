"use strict";
// Facturile cu minus intră în comision în ziua emiterii, de la 01.12.2026 (Vali, 18.12.2026; lib/comision-baza.js, PLATI).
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
// psql întoarce totul ca text; driverul adevărat întoarce numerele ca numere, iar paginile compară id-uri
// cu ===. Aici numerele curate se fac numere, ca paginile să meargă ca pe viu.
const caNumere = (r) => { for (const k of Object.keys(r)) { const v = r[k]; if (typeof v === "string" && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v)) r[k] = Number(v); } return r; };
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p).map(caNumere),
  get: async (...p) => { const r = q(sql, p)[0]; return r ? caNumere(r) : null; },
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
for (const m of ["comision-ajustari", "comision", "crm", "rapoarte", "costuri", "decont"]) require(path.join(RAD, "modules", m + ".js")).register(router);
const { money } = require(path.join(RAD, "lib", "render.js"));

function res() {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = (k, v) => { o.antet[k] = v; };
  o.end = (b) => { o.corp = b || ""; };
  return o;
}
async function cer(metoda, cale, user, { body, query } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("nicio rută pentru " + metoda + " " + cale);
  const r = res();
  await h({ user, params: {}, query: query || {}, body: body || {}, res: r, req: { url: cale, method: metoda.toUpperCase(), headers: {} } });
  return r;
}

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
const titlu = (t) => console.log("\n── " + t + " " + "─".repeat(Math.max(3, 58 - t.length)));
const rot = (v) => Math.round(Number(v) * 100) / 100;

const CA = require(path.join(RAD, "lib", "comision-ajustari.js"));
const cb = require(path.join(RAD, "lib", "comision-baza.js"));
const DEC = require(path.join(RAD, "modules", "decont.js"));
const { ALOC_FACTURA } = require(path.join(RAD, "modules", "alocari.js"));

const ADMIN = { id: 99801, nume: "Stotest Admin", rol: "admin" };
const AGENT = { id: 99802, nume: "Stotest Agent", rol: "vanzari" };
const AGENT2 = { id: 99803, nume: "Stotest Minus", rol: "vanzari" };
const UZ = [ADMIN.id, AGENT.id, AGENT2.id];
// Un client pe fiecare caz, ca perechile să nu se amestece între ele.
const C = { A: 99811, B: 99812, V: 99813, D: 99814, M: 99815, X: 99816, G: 99817, S: 99818, I: 99819, U: 99820, W: 99822 };
const PR = 99821;
const BAZA_ID = 99830;
let urm = BAZA_ID;
const toate = [];

// Luna de lucru: cea curentă (pagina agentului arată luna curentă), dar nu înainte de decembrie 2026.
const AZI = new Date().toISOString().slice(0, 10);
const LUNA = AZI.slice(0, 7) < "2026-12" ? "2026-12" : AZI.slice(0, 7);
const zi = (n) => `${LUNA}-${String(n).padStart(2, "0")}`;

function curata() {
  const ids = Array.from({ length: 60 }, (_, i) => BAZA_ID + i).join(",");
  const cl = Object.values(C).join(",");
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${UZ.join(",")})`);
  q(`DELETE FROM taskuri WHERE partener_id IN (${cl}) OR factura_id IN (${ids})`);
  q(`DELETE FROM comision_ajustari WHERE factura_id IN (${ids})`);
  q(`DELETE FROM comision_manual WHERE factura_id IN (${ids})`);
  q(`DELETE FROM cereri_comision WHERE utilizator_id IN (${UZ.join(",")})`);
  q(`DELETE FROM plati WHERE factura_id IN (${ids})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${ids})`);
  q(`DELETE FROM facturi WHERE id IN (${ids})`);
  q(`DELETE FROM produse WHERE id = ${PR}`);
  q(`DELETE FROM parteneri WHERE id IN (${cl})`);
  q(`DELETE FROM utilizatori WHERE id IN (${UZ.join(",")})`);
}
// O factură cu o singură linie: net fără TVA, cotă 21%. Net negativ = factură cu minus.
function factura(client, data, net, { status = "emisa", intercompany = 0, cuProdus = false } = {}) {
  const id = urm++;
  toate.push(id);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, data_scadenta, status, agent_id, intercompany, activ)
     VALUES (${id}, 'STO', ${id}, ${client}, 'vanzare', '${data}', '${data}', '${status}', ${AGENT.id}, ${intercompany}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, ${cuProdus ? PR : "NULL"}, 'Linie', 1, ${net}, 21)`);
  return id;
}
const plata = (f, data, suma) => q(`INSERT INTO plati (factura_id, suma, data, metoda, activ) VALUES (${f}, ${suma}, '${data}', 'Ordin plata', 1)`);
// Baza agentului într-o lună pe un set de facturi — aceeași interogare ca paginile de comision.
function baza(luna, facturi) {
  const r = q(`SELECT COALESCE(SUM(${cb.incasatNet("pl", "f")} * al.procent / 100.0), 0) AS b, COALESCE(SUM(pl.suma), 0) AS inc
       FROM ${cb.PLATI} pl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = pl.factura_id
       ${cb.joinRaport("f")} JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
      WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata', 'ciorna', 'necunoscut') AND f.intercompany = 0
        AND al.utilizator_id = ${AGENT.id} AND f.id IN (${facturi.join(",")}) AND SUBSTR(pl.data, 1, 7) = '${luna}' AND ${cb.faraManual("f")}`);
  return [rot(r[0].b), rot(r[0].inc)];
}
const randuriStorno = (f) => q(`SELECT id, suma, data, storno FROM ${cb.PLATI} pl WHERE pl.factura_id = ${f}`).map((x) => [Number(x.id), rot(x.suma), String(x.data), Number(x.storno)]);

(async () => {
  curata();
  for (const u of [ADMIN, AGENT, AGENT2]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ, comision_procent) VALUES (${u.id}, '${u.nume}', 'sto${u.id}@test.ro', 'x', 'y', '${u.rol}', 1, 2)`);
  for (const [k, id] of Object.entries(C)) q(`INSERT INTO parteneri (id, nume, tip, agent_id) VALUES (${id}, 'Stotest ${k} SRL', 'client', ${AGENT.id})`);
  q(`INSERT INTO produse (id, cod, denumire) VALUES (${PR}, 'STO-1', 'Stotest produs')`);

  titlu("Regula e de la 1 decembrie 2026");
  egal("data de la care intră facturile cu minus", cb.STORNO_DE_LA, "2026-12-01");

  // ── A. Cazul din care a pornit cererea (INEVO): avansul încasat, stornat, factura refăcută încasată întreagă.
  titlu("A. Factură încasată, stornată și refăcută");
  const a1 = factura(C.A, "2026-11-18", 1000);
  plata(a1, "2026-11-18", 1210);
  const aS = factura(C.A, zi(10), -1000);
  const a2 = factura(C.A, zi(10), 1500);
  plata(a2, zi(10), 1815);
  egal("noiembrie rămâne cum era: 1.000 bază, 1.210 încasat", baza("2026-11", [a1, aS, a2]), [1000, 1210]);
  egal("luna stornării: 1.500 − 1.000 = 500 bază, 1.815 − 1.210 = 605 încasat", baza(LUNA, [a1, aS, a2]), [500, 605]);
  egal("factura cu minus are un singur rând, în ziua emiterii, cu totalul ei, marcat storno", randuriStorno(aS), [[-aS, -1210, zi(10), 1]]);

  // ── B. Stornarea unei facturi neîncasate deloc: n-a adus comision, deci nu ia.
  titlu("B. Stornarea unei facturi pe care nu s-a încasat nimic");
  const b1 = factura(C.B, zi(3), 2000);
  const bS = factura(C.B, zi(3), -2000);
  const b2 = factura(C.B, zi(3), 3000);
  egal("perechea nu schimbă nimic", baza(LUNA, [b1, bS, b2]), [0, 0]);
  egal("stornarea n-are rând", randuriStorno(bS), []);
  plata(b2, zi(5), 3630);
  egal("factura refăcută, încasată, aduce toată baza ei", baza(LUNA, [b1, bS, b2]), [3000, 3630]);
  plata(b1, zi(6), 1210);
  egal("dacă pe factura inițială apare o încasare, stornarea începe să scadă", baza(LUNA, [b1, bS, b2]), [3000 + 1000 - 2000, 3630 + 1210 - 2420]);
  q(`DELETE FROM plati WHERE factura_id = ${b1}`);
  q(`INSERT INTO comision_manual (utilizator_id, factura_id, luna, baza, adaugat_de, adaugat_la, activ) VALUES (${AGENT.id}, ${b1}, '${LUNA}', 2000, ${ADMIN.id}, '${zi(6)}', 1)`);
  egal("la fel dacă factura inițială a fost pusă cu mâna la comision (a adus deja comision)", baza(LUNA, [bS]), [-2000, -2420]);
  q(`DELETE FROM comision_manual WHERE factura_id = ${b1}`);
  egal("…și înapoi fără efect când linia manuală dispare", baza(LUNA, [bS]), [0, 0]);

  // ── V. Facturile cu minus de dinainte de 1 decembrie rămân cum erau.
  titlu("V. Dinainte de 1 decembrie 2026 nu se schimbă nimic");
  const vS = factura(C.V, "2026-11-20", -1000);
  egal("stornare din noiembrie, fără plată: nu intră", baza("2026-11", [vS]), [0, 0]);
  plata(vS, "2026-11-25", -1210);
  egal("stornare din noiembrie cu plată veche cu minus: intră prin plată, ca până acum", baza("2026-11", [vS]), [-1000, -1210]);
  egal("…și rândul e chiar plata, nu unul născut din factură", randuriStorno(vS).map((x) => x.slice(1)), [[-1210, "2026-11-25", 0]]);
  const vS30 = factura(C.V, "2026-11-30", -700);
  egal("30 noiembrie e încă înainte", baza("2026-11", [vS30]), [0, 0]);
  const vS01 = factura(C.V, "2026-12-01", -700);
  egal("1 decembrie e prima zi", baza("2026-12", [vS01]), [-700, -847]);

  // ── D. O plată adevărată pe factura cu minus nu scade a doua oară.
  titlu("D. Factură cu minus care are și o plată pe ea");
  const d1 = factura(C.D, "2026-10-05", 5000);
  plata(d1, "2026-10-20", 6050);
  const dS = factura(C.D, zi(4), -800);
  plata(dS, zi(12), -968);
  egal("scade o singură dată, în ziua emiterii", baza(LUNA, [d1, dS]), [-800, -968]);
  egal("rândul e cel din ziua emiterii", randuriStorno(dS), [[-dS, -968, zi(4), 1]]);

  // ── M. Pusă cu mâna la comision: rămâne doar linia manuală.
  titlu("M. Factură cu minus pusă deja cu mâna la comision");
  const mS = factura(C.M, zi(7), -400);
  egal("înainte: intră singură", baza(LUNA, [mS]), [-400, -484]);
  q(`INSERT INTO comision_manual (utilizator_id, factura_id, luna, baza, adaugat_de, adaugat_la, activ) VALUES (${AGENT.id}, ${mS}, '${LUNA}', -400, ${ADMIN.id}, '${zi(7)}', 1)`);
  egal("cu linie manuală: nu se mai numără și automat", baza(LUNA, [mS]), [0, 0]);
  q(`DELETE FROM comision_manual WHERE factura_id = ${mS}`);

  // ── X. Scoasă din calcul / parțial: doar administratorul.
  titlu("X. Scoaterea din calcul a unei facturi cu minus");
  const xS = factura(C.X, zi(8), -600);
  const refuz = await CA.pune({ facturaId: xS, fel: "exclusa", motiv: "nu e a mea", user: AGENT });
  bine("agentul nu poate scoate din calcul o factură cu minus", refuz.ok === false && /administrator/i.test(refuz.mesaj), JSON.stringify(refuz));
  egal("…și baza a rămas", baza(LUNA, [xS]), [-600, -726]);
  const da = await CA.pune({ facturaId: xS, fel: "exclusa", motiv: "stornare de formă", user: ADMIN });
  bine("administratorul poate", da.ok === true, JSON.stringify(da));
  egal("scoasă din calcul: baza zero (încasatul rămâne, ca la orice factură scoasă)", baza(LUNA, [xS]), [0, -726]);

  // ── G. Perechile se fac una la una.
  titlu("G. Două stornări de aceeași valoare, o singură factură neîncasată");
  const g0 = factura(C.G, "2026-09-10", 1500);
  plata(g0, "2026-09-20", 1815);
  const g1 = factura(C.G, zi(2), 1500);
  const gS1 = factura(C.G, zi(2), -1500);
  const gS2 = factura(C.G, zi(9), -1500);
  egal("prima anulează factura neîncasată (fără efect), a doua scade", [baza(LUNA, [gS1]), baza(LUNA, [gS2])], [[0, 0], [-1500, -1815]]);
  const gT = factura(C.G, zi(11), 1500);
  egal("o factură emisă DUPĂ stornare nu face pereche cu ea", baza(LUNA, [gS2, gT]), [-1500, -1815]);

  // ── U. Perechea se face doar la aceeași valoare și la același client.
  titlu("U. Altă valoare sau alt client: stornarea scade");
  const u1 = factura(C.U, zi(2), 3000);
  const uS = factura(C.U, zi(4), -1000);
  egal("factură neîncasată de 3.000 și stornare de 1.000: nu e pereche, scade", baza(LUNA, [u1, uS]), [-1000, -1210]);
  const w1 = factura(C.W, zi(2), 1300);
  const uS2 = factura(C.U, zi(4), -1300);
  egal("factura neîncasată de aceeași valoare, dar a altui client: nu e pereche, scade", baza(LUNA, [w1, uS2]), [-1300, -1573]);
  q(`INSERT INTO plati (factura_id, suma, data, metoda, activ) VALUES (${u1}, 3630, '${zi(5)}', 'Ordin plata', 0)`);
  egal("o plată scoasă (inactivă) nu se numără", baza(LUNA, [u1]), [0, 0]);

  // ── S. Stările și facturile dintre firme.
  titlu("S. Ciorne, anulate, între firmele grupului, altă direcție");
  const sC = factura(C.S, zi(5), -300, { status: "ciorna" });
  const sA = factura(C.S, zi(5), -300, { status: "anulata" });
  const sI = factura(C.S, zi(5), -300, { intercompany: 1 });
  egal("ciorna, anulata și cea dintre firme nu intră", baza(LUNA, [sC, sA, sI]), [0, 0]);
  egal("ciorna și anulata n-au rând deloc", [randuriStorno(sC), randuriStorno(sA)], [[], []]);
  const sAch = factura(C.S, zi(5), -300);
  q(`UPDATE facturi SET directie = 'achizitie' WHERE id = ${sAch}`);
  egal("factura de achiziție cu minus n-are rând", randuriStorno(sAch), []);
  const sZero = factura(C.S, zi(5), 0);
  egal("factura fără valoare n-are rând", randuriStorno(sZero), []);

  // ── Raportul fără TVA al facturii cu minus e cel din liniile ei.
  titlu("Cota de TVA a facturii cu minus");
  const tS = factura(C.I, zi(6), -1000);
  q(`UPDATE facturi_linii SET cota_tva = 9 WHERE factura_id = ${tS}`);
  egal("la 9% TVA baza e tot netul: −1.000 din −1.090", baza(LUNA, [tS]), [-1000, -1090]);

  // ── Pagina agentului.
  titlu("Pagina „Comisionul meu”");
  const pag = await cer("get", "/crm/comision", AGENT, {});
  bine("pagina se deschide", pag.cod === 200, pag.cod);
  const corp = String(pag.corp);
  bine("factura cu minus apare în listă, marcată", corp.includes(`/facturi/${aS}"`) && /data-storno/.test(corp));
  bine("stornarea fără efect nu apare în listă", !corp.includes(`/facturi/${bS}"`));
  bine("explicația regulii e pe pagină", /data-explic-storno/.test(corp));
  bine("agentul nu are „ajustează” pe factura cu minus", !corp.includes(`/crm/comision/factura/${aS}?`));
  const pagAdm = await cer("get", "/crm/comision", ADMIN, { query: { agent: String(AGENT.id) } });
  bine("administratorul are „ajustează” pe factura cu minus", String(pagAdm.corp).includes(`/crm/comision/factura/${aS}?`));
  // Totalul paginii = suma tuturor facturilor de test din luna asta.
  const asteptat = baza(LUNA, toate)[0];
  const m = corp.match(/id="totBaza">([^<]+)</);
  const totPag = m ? Number(m[1].replace(/\u2212/g, "-").replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".")) : NaN;
  bine("totalul bazei de pe pagină e cel socotit aici: " + asteptat, Math.abs(totPag - asteptat) < 0.02, m && m[1]);
  bine("încasatul lunii din capul paginii e și el cu minusurile scăzute", corp.includes(`id="totIncasat">${money(baza(LUNA, toate)[1])}<`), (corp.match(/id="totIncasat">[^<]*/) || [])[0]);

  // Un agent care are în lună doar o factură cu minus.
  const zS = factura(C.W, zi(9), -250);
  q(`UPDATE facturi SET agent_id = ${AGENT2.id} WHERE id = ${zS}`);

  // ── Celelalte pagini care socotesc din încasări.
  titlu("Biroul agentului, raportul de comisioane, raportul lunar, costurile");
  const [bazaLuna, incasatLuna] = baza(LUNA, toate);
  const birou = await cer("get", "/crm/birou", AGENT, { query: { perioada: LUNA } });
  bine("biroul agentului se deschide", birou.cod === 200, birou.cod);
  bine("biroul: încasările aduse sunt cele cu facturile cu minus scăzute (" + money(incasatLuna) + ")", String(birou.corp).includes(money(incasatLuna)), money(incasatLuna));
  bine("biroul: comisionul e 2% din baza cu minusurile scăzute (" + money((bazaLuna * 2) / 100) + ")", String(birou.corp).includes(money((bazaLuna * 2) / 100)), (String(birou.corp).match(/class="suma">[^<]*</g) || []).join(" | "));
  const dupaLista = String(birou.corp).split("Facturi încasate în")[1] || "";
  bine("biroul: factura cu minus e în lista „Facturi încasate”, cu suma ei", dupaLista.includes(`/facturi/${aS}"`) && dupaLista.includes(money(-1210)), dupaLista.slice(0, 200));
  bine("biroul: graficul pe 12 luni are luna cu minusurile scăzute", String(birou.corp).includes(`title="${LUNA}: ${money(bazaLuna)}"`), (String(birou.corp).match(/class="mini-bar" title="[^"]*"/g) || []).join(" "));
  bine("biroul: clientul care are doar o factură cu minus apare cu încasat negativ (" + money(-726) + ")", (String(birou.corp).split("Clienții mei în")[1] || "").split("Facturi încasate în")[0].includes(`<strong>${money(-726)}</strong>`));
  const rapC = await cer("get", "/rapoarte/comisioane", ADMIN, { query: { de: `${LUNA}-01`, la: zi(28), de_la: `${LUNA}-01`, pana_la: zi(28), perioada: "luna_curenta" } });
  bine("raportul de comisioane se deschide", rapC.cod === 200, rapC.cod);
  bine("raportul de comisioane: baza agentului e cea cu minusurile scăzute (" + money(bazaLuna) + ")", String(rapC.corp).includes(money(bazaLuna)), money(bazaLuna));
  const rapL = await cer("get", "/rapoarte/agenti-lunar", ADMIN, { query: { arata: "incasat" } });
  bine("raportul lunar pe agenți se deschide", rapL.cod === 200, rapL.cod);
  bine("raportul lunar: încasatul fără TVA al lunii e baza cu minusurile scăzute, fără ajustări (" + money(bazaLuna - 600) + ")", String(rapL.corp).includes(money(bazaLuna - 600)), (String(rapL.corp).split("Stotest Agent")[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300));
  const cst = await cer("get", "/costuri", ADMIN, {});
  bine("pagina de costuri se deschide", cst.cod === 200, cst.cod);
  // Pagina de costuri merge pe agentul CLIENTULUI: aici intră și factura cu minus a clientului W, pusă pe alt agent.
  bine("costuri: „Încasări aduse” e cu facturile cu minus scăzute (" + money(incasatLuna - 302.5) + ")", String(cst.corp).includes(money(incasatLuna - 302.5)), (String(cst.corp).split("Stotest Agent")[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300));
  bine("raportul lunar: agentul rămas doar pe minus apare", String(rapL.corp).includes("Stotest Minus"));
  const dcp = await cer("get", "/costuri/decont", ADMIN, { query: { luna: LUNA } });
  bine("pagina decontului se deschide", dcp.cod === 200, dcp.cod);

  // ── Decontul agenților.
  titlu("Decontul agenților");
  q(`UPDATE facturi SET status = 'anulata' WHERE id NOT IN (${[a1, aS, a2].join(",")}) AND id IN (${toate.join(",")})`);
  const d = await DEC.calculeaza(LUNA);
  const rand = d && (d.randuri || (d.ultima && d.ultima.randuri) || []).find((r) => Number(r.agent.id) === AGENT.id);
  bine("agentul apare în decontul lunii", Boolean(rand), JSON.stringify(Object.keys(d || {})));
  if (rand) {
    egal("încasat fără TVA în decont: 1.500 − 1.000", rot(rand.incasat_net), 500);
    bine("costul mărfii al facturii cu minus e și el cu minus (marja scade cu marja ei, nu cu tot netul)", rand.cost_marfa < 1500 * 3 && rot(rand.marja) === rot(500 - rand.cost_marfa), JSON.stringify([rand.cost_marfa, rand.marja]));
    egal("facturile numărate: cea încasată și cea cu minus", rand.nr_facturi, 2);
  }
  q(`UPDATE facturi SET data_emiterii = '2026-11-30' WHERE id = ${aS}`);
  const dv = await DEC.calculeaza(LUNA);
  const randV = (dv.randuri || (dv.ultima && dv.ultima.randuri) || []).find((r) => Number(r.agent.id) === AGENT.id);
  egal("aceeași factură cu minus, emisă pe 30.11: decontul nu o ia", rot(randV.incasat_net), 1500);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 2 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
