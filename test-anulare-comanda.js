"use strict";
// Anularea comenzii cu marfa ieșită din depozit și nelivrată: marfa revine în stoc (Vali, 09.12.2026; lib/anulare-comanda.js).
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
for (const m of ["comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const AC = require(path.join(RAD, "lib", "anulare-comanda.js"));
const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const ADMIN = { id: 98901, nume: "Act Admin", rol: "admin" };
const AGENT = { id: 98902, nume: "Act Agent", rol: "vanzari" };
const ALT = { id: 98903, nume: "Act Altul", rol: "vanzari" };
const P = 98911, PR = 98921, PR2 = 98922, K1 = 98931, K2 = 98932, K3 = 98933, RAND = 9891;
let LOC1, LOC2, PAL1, PAL2, PAL3, PAL4;
function curata() {
  const pal = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'ACT-PAL-%' OR cod LIKE 'RT-ACT-PAL-%'`).map((x) => Number(x.id));
  if (pal.length) {
    q(`DELETE FROM transport_curse WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${pal.join(",")}))`);
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${pal.join(",")}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${pal.join(",")})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${pal.join(",")})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${pal.join(",")})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${pal.join(",")})`);
  }
  q(`DELETE FROM ct_locuri WHERE rand_id IN (SELECT id FROM ct_randuri WHERE numar = ${RAND})`);
  q(`DELETE FROM ct_randuri WHERE numar = ${RAND}`);
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE partener_id = ${P})`);
  q(`DELETE FROM avize WHERE partener_id = ${P}`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2},${K3})`);
  q(`DELETE FROM produse WHERE id IN (${PR},${PR2})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN.id},${AGENT.id},${ALT.id})`);
}
const cmd = (id) => q(`SELECT status, rest_anulat_la, anulare_motiv FROM comenzi WHERE id = ${id}`)[0];
const palet = (id) => { const p = q(`SELECT data_iesire, cantitate FROM ct_paleti WHERE id = ${id}`)[0]; return [p.data_iesire, Number(p.cantitate), q(`SELECT loc_id FROM ct_ocupari WHERE palet_id = ${id}`).map((x) => Number(x.loc_id))]; };
const linie = (pal, pr) => Number(unul(`SELECT cantitate FROM ct_palet_linii WHERE palet_id = ${pal} AND produs_id = ${pr}`));
const stoc = (pr) => Number(unul(`SELECT COALESCE(SUM(pl.cantitate), 0) FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id WHERE p.data_iesire IS NULL AND pl.produs_id = ${pr} AND p.cod LIKE 'ACT-PAL-%'`));
const iesitPe = async (k, pr) => (await IC.iesiri(k)).filter((x) => Number(x.produs_id) === pr).reduce((s, x) => s + Number(x.cantitate), 0);
function aviz(k, numar) { return Number(unul(`INSERT INTO avize (serie, numar, data, partener_id, comanda_id, client_nume, sursa) VALUES ('ACT', ${numar}, '2026-12-08', ${P}, ${k}, 'Act Client', 'depozit') RETURNING id`)); }
function iesIntreg(pal, k, loc, av) {
  q(`UPDATE ct_paleti SET data_iesire = '2026-12-08' WHERE id = ${pal}`); q(`DELETE FROM ct_ocupari WHERE palet_id = ${pal}`);
  return Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, adresa, data, partiala, aviz_id) VALUES (${pal}, 'comanda', ${k}, ${loc ? "'" + loc + "'" : "NULL"}, '2026-12-08', 0, ${av || "NULL"}) RETURNING id`));
}
function iesPartial(pal, k, pr, cat, av) {
  const pl = q(`SELECT id, cantitate FROM ct_palet_linii WHERE palet_id = ${pal} AND produs_id = ${pr}`)[0];
  q(`UPDATE ct_palet_linii SET cantitate = ${Number(pl.cantitate) - cat} WHERE id = ${pl.id}`);
  const id = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, partiala, aviz_id) VALUES (${pal}, 'comanda', ${k}, '2026-12-08', 1, ${av || "NULL"}) RETURNING id`));
  q(`INSERT INTO ct_iesiri_linii (iesire_id, palet_linie_id, produs_id, produs_text, cantitate, cantitate_ramasa, um) VALUES (${id}, ${pl.id}, ${pr}, 'Act folie', ${cat}, ${Number(pl.cantitate) - cat}, 'buc')`);
  return id;
}

(async () => {
  curata();
  for (const u of [ADMIN, AGENT, ALT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'act${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip) VALUES (${P}, 'Act Client SRL', 'client')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${PR}, 'ACT-1', 'Act folie', 'buc'), (${PR2}, 'ACT-2', 'Act banda', 'buc')`);
  q(`INSERT INTO ct_randuri (numar, eticheta, campuri, niveluri, locuri_pe_camp, latime_loc, adancime_loc, activ) VALUES (${RAND}, 'ACT', 1, 1, 2, 80, 120, 1)`);
  const rid = Number(unul(`SELECT id FROM ct_randuri WHERE numar = ${RAND}`));
  LOC1 = Number(unul(`INSERT INTO ct_locuri (rand_id, nivel, camp, pozitie, adresa, blocat) VALUES (${rid}, 1, 1, 1, 'ACT-01-1-1', 0) RETURNING id`));
  LOC2 = Number(unul(`INSERT INTO ct_locuri (rand_id, nivel, camp, pozitie, adresa, blocat) VALUES (${rid}, 1, 1, 2, 'ACT-01-1-2', 0) RETURNING id`));
  const pal = (cod, pr, c) => { const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, um, data_intrare) VALUES ('${cod}', ${pr}, 'Act folie', ${c}, 'buc', '2026-11-01') RETURNING id`)); q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um) VALUES (${id}, ${pr}, 'Act folie', ${c}, 'buc')`); return id; };
  PAL1 = pal("ACT-PAL-1", PR, 100); PAL2 = pal("ACT-PAL-2", PR, 300); PAL3 = pal("ACT-PAL-3", PR, 100); PAL4 = pal("ACT-PAL-4", PR, 400);
  q(`INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (${PAL1}, ${LOC1}), (${PAL3}, ${LOC2})`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id) VALUES (${K1}, ${P}, 'ACT-K1', 'gata_livrare', ${AGENT.id}), (${K2}, ${P}, 'ACT-K2', 'livrata_partial', ${AGENT.id}), (${K3}, ${P}, 'ACT-K3', 'noua', ${AGENT.id})`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, status_linie) VALUES (${K1}, ${PR}, 150, 5, 'gata_livrare'), (${K2}, ${PR}, 300, 5, NULL), (${K3}, ${PR}, 10, 5, NULL)`);
  let r;

  console.log("\n── Gata de livrare, nelivrată: tot revine ──────────────────");
  const AV1 = aviz(K1, 9001);
  iesIntreg(PAL1, K1, "ACT-01-1-1", AV1);       // paletul întreg, 100
  iesPartial(PAL2, K1, PR, 50, AV1);            // 50 din paletul de 300
  egal("înainte: 150 ieșite pe comandă, stocul scăzut la 750", [await iesitPe(K1, PR), stoc(PR)], [150, 750]);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("pe pagina comenzii, agentul ei are „Anulează comanda — marfa nelivrată revine în stoc”, cu ce se întoarce", r.cod === 200 && r.corp.includes("data-anulare-cu-retur") && r.corp.includes("Se întorc în stoc 2 ieșiri") && r.corp.includes("ACT-PAL-1"), r.cod);
  r = await cer("get", `/comenzi/${K1}`, ALT);
  bine("alt agent nu are butonul", r.cod === 200 && !r.corp.includes("data-anulare-cu-retur"));
  r = await cer("post", `/comenzi/${K1}/anuleaza-cu-retur`, ALT, { body: { motiv: "nu e a mea" } });
  egal("…și nu o poate anula", [cmd(K1).status, stoc(PR)], ["gata_livrare", 750]);
  r = await cer("post", `/comenzi/${K1}/anuleaza-cu-retur`, AGENT, { body: { motiv: "" } });
  bine("fără motiv nu se anulează", /anulare_eroare=/.test(unde(r)) && cmd(K1).status === "gata_livrare", unde(r).slice(0, 120));
  r = await cer("post", `/comenzi/${K1}/anuleaza-cu-retur`, AGENT, { body: { motiv: "clientul a renunțat" } });
  bine("cu motiv: comanda e anulată", /anulare_ok=/.test(unde(r)) && cmd(K1).status === "anulata" && cmd(K1).anulare_motiv === "clientul a renunțat" && !cmd(K1).rest_anulat_la, unde(r).slice(0, 200));
  egal("paletul scos întreg e iar în depozit, fără loc: îl așază omul din depozit", palet(PAL1), [null, 100, []]);
  { const fl = (await require(path.join(RAD, "lib", "ct-scaner.js")).faraLoc("toate")).find((x) => Number(x.id) === PAL1);
    bine("apare în lista din Intrare marfă, cu comanda din care s-a întors și locul vechi", Boolean(fl) && Boolean(fl.intors_comanda) && fl.intors_adresa === "ACT-01-1-1", JSON.stringify(fl || null)); }
  egal("cele 50 scoase parțial sunt iar pe palet, iar rezumatul paletului e la zi", [linie(PAL2, PR), palet(PAL2)[1]], [300, 300]);
  egal("stocul e cel dinainte, iar pe comandă nu mai e nimic ieșit", [stoc(PR), await iesitPe(K1, PR)], [900, 0]);
  egal("ieșirile rămân scrise, cu cine și de ce le-a întors", q(`SELECT intoarsa_de, intoarsa_motiv FROM ct_iesiri WHERE comanda_id = ${K1} ORDER BY id`).map((x) => [x.intoarsa_de, x.intoarsa_motiv]), [["Act Agent", "clientul a renunțat"], ["Act Agent", "clientul a renunțat"]]);
  egal("avizul lor e anulat, cu motivul", q(`SELECT anulat, motiv_anulare FROM avize WHERE id = ${AV1}`).map((x) => [Number(x.anulat), /marfa întoarsă în stoc/.test(x.motiv_anulare || "")]), [[1, true]]);
  egal("linia nu mai e „gata de livrare”", q(`SELECT id, status_linie FROM comenzi_linii WHERE comanda_id = ${K1}`)[0].status_linie, null);
  r = await cer("post", `/comenzi/${K1}/anuleaza-cu-retur`, AGENT, { body: { motiv: "încă o dată" } });
  bine("a doua oară: deja anulată, nimic nu se mai mișcă", /anulare_eroare=/.test(unde(r)) && stoc(PR) === 900);
  r = await cer("get", `/comenzi/${K1}`, AGENT);
  bine("pagina arată mesajul, fără butonul de anulare", r.cod === 200 && !r.corp.includes("data-anulare-cu-retur"));

  console.log("\n── Locul paletului s-a ocupat între timp ───────────────────");
  // (PAL3 stă pe LOC2; îl scoatem pe K3 și punem PAL4 în locul lui)
  q(`UPDATE comenzi SET status = 'gata_livrare' WHERE id = ${K3}`);
  iesIntreg(PAL3, K3, "ACT-01-1-2", null);
  q(`INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (${PAL4}, ${LOC2})`);
  r = await AC.anuleaza(K3, { user: ADMIN, motiv: "greșeală de comandă" });
  bine("paletul revine în stoc fără loc, iar mesajul o spune", r.ok && palet(PAL3)[0] === null && palet(PAL3)[2].length === 0 && /fără loc — de pus pe raft/.test(r.mesaj), r.mesaj);
  q(`DELETE FROM ct_ocupari WHERE palet_id = ${PAL4}`);

  console.log("\n── Livrată parțial: revine doar diferența ──────────────────");
  // 300 comandate; 200 ieșite și facturate (o ieșire cu cursă livrată), 100 ieșite și neplecate.
  const AV2 = aviz(K2, 9002), AV3 = aviz(K2, 9003);
  const I1 = iesPartial(PAL4, K2, PR, 200, AV2);
  q(`INSERT INTO transport_curse (sursa, comanda_id, iesire_id, client, stare, creata_la) VALUES ('comanda', ${K2}, ${I1}, 'Act Client', 'livrata', '2026-12-08 10:00:00')`);
  iesPartial(PAL4, K2, PR, 100, AV3);
  q(`UPDATE comenzi_linii SET cantitate_livrata = 200 WHERE comanda_id = ${K2}`);
  egal("înainte: pe palet au rămas 100 din 400", linie(PAL4, PR), 100);
  const pl = await AC.plan(K2);
  egal("planul: o ieșire se întoarce, una rămâne (a plecat cu transportul)", [pl.deIntors.length, pl.raman.length, pl.raman[0] && pl.raman[0].motiv], [1, 1, "a plecat cu transportul"]);
  r = await cer("get", `/comenzi/${K2}`, ADMIN);
  bine("butonul spune „Anulează restul comenzii”", r.corp.includes("Anulează restul comenzii") && r.corp.includes("Rămân plecate"), r.cod);
  r = await cer("post", `/comenzi/${K2}/anuleaza-cu-retur`, ADMIN, { body: { motiv: "clientul nu mai vrea restul" } });
  bine("comanda se închide ca livrată, cu restul anulat", /anulare_ok=/.test(unde(r)) && cmd(K2).status === "livrata" && Boolean(cmd(K2).rest_anulat_la), JSON.stringify(cmd(K2)));
  egal("diferența de 100 e iar pe palet; cele 200 livrate rămân ieșite", [linie(PAL4, PR), await iesitPe(K2, PR)], [200, 200]);
  egal("avizul livrării rămâne, cel al mărfii întoarse e anulat", q(`SELECT anulat FROM avize WHERE id IN (${AV2},${AV3}) ORDER BY id`).map((x) => Number(x.anulat)), [0, 1]);
  r = await cer("get", `/comenzi/${K2}`, ADMIN);
  bine("pagina spune că restul a fost anulat", r.corp.includes("data-rest-anulat") && !r.corp.includes("data-anulare-cu-retur"));

  console.log("\n── Paletul scos întreg, livrat doar în parte (Vali, 14.12.2026) ──");
  // Ca la CT261127-0644: 300 scoase direct pe comandă, 100 livrate și facturate, restul anulat; 200 sunt încă în depozit.
  const K4 = 98934;
  q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K4}`); q(`DELETE FROM comenzi WHERE id = ${K4}`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status, agent_id, rest_anulat_la, rest_anulat_de) VALUES (${K4}, ${P}, 'ACT-K4', 'livrata', ${AGENT.id}, '2026-12-09 10:00:00', 'Act Agent')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, cantitate_livrata) VALUES (${K4}, ${PR}, 300, 21.3, 100)`);
  const PAL5 = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, lot, categorie, data_intrare, pret_unitar, pret_sursa) VALUES ('ACT-PAL-5', ${PR}, 'Act folie', 300, 300, 'buc', 'L-ACT-5', 'produse finite', '2026-11-27', 14.51, 'costul din rețetă') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa) VALUES (${PAL5}, ${PR}, 'Act folie', 300, 'buc', 'L-ACT-5', 14.51, 'costul din rețetă')`);
  const I5 = iesIntreg(PAL5, K4, null, null);
  q(`UPDATE ct_iesiri SET cost = 4353 WHERE id = ${I5}`);
  const stocTot = () => Number(unul(`SELECT COALESCE(SUM(pl.cantitate), 0) FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id WHERE p.data_iesire IS NULL AND pl.produs_id = ${PR}`));
  const stocInainte = stocTot();
  const pl4 = await AC.plan(K4);
  egal("planul: ieșirea nu se întoarce întreagă (e pe factură), dar 200 din 300 sunt de întors", [pl4.deIntors.length, pl4.rest.map((x) => [x.cantitate, x.plecat])], [0, [[200, false]]]);
  r = await cer("get", `/comenzi/${K4}`, ADMIN);
  bine("pagina comenzii arată marfa scoasă și nefacturată, cu butonul „Întoarce în stoc ce n-a plecat”", r.cod === 200 && r.corp.includes("data-intoarce-rest-buton") && /200 buc Act folie \(paletul ACT-PAL-5\)/.test(r.corp), r.cod);
  r = await cer("get", `/comenzi/${K4}`, ALT);
  bine("alt agent nu are butonul", !r.corp.includes("data-intoarce-rest-buton"));
  r = await cer("post", `/comenzi/${K4}/intoarce-rest`, ALT, { body: {} });
  egal("…și nu poate întoarce marfa", stocTot(), stocInainte);
  r = await cer("post", `/comenzi/${K4}/intoarce-rest`, ADMIN, { body: {} });
  const rt = q(`SELECT id, cod, cantitate, cantitate_intrare, lot, categorie, pret_unitar, data_iesire, receptie_id, observatii FROM ct_paleti WHERE cod LIKE 'RT-ACT-PAL-5-%'`)[0] || {};
  egal("cele 200 intră pe un palet nou, cu același lot, preț și categorie, fără recepție", [/anulare_ok=/.test(unde(r)), rt.cod, Number(rt.cantitate), rt.lot, rt.categorie, Number(rt.pret_unitar), rt.data_iesire, rt.receptie_id], [true, "RT-ACT-PAL-5-1", 200, "L-ACT-5", "produse finite", 14.51, null, null]);
  bine("…care scrie din ce comandă s-a întors și apare la paleții fără loc pe raft", /întors în stoc din comanda ACT-K4/.test(rt.observatii || "") && (await require(path.join(RAD, "lib", "ct-scaner.js")).faraLoc("toate")).some((x) => Number(x.id) === Number(rt.id)), rt.observatii);
  egal("stocul crește cu 200; pe comandă rămân ieșite doar cele 100 livrate; paletul vechi rămâne plecat cu 100", [stocTot() - stocInainte, await iesitPe(K4, PR), palet(PAL5)[1], Boolean(palet(PAL5)[0])], [200, 100, 100, true]);
  egal("costul ieșirii scade la ce a plecat de fapt (100 × 14,51)", Number(unul(`SELECT cost FROM ct_iesiri WHERE id = ${I5}`)), 1451);
  r = await cer("post", `/comenzi/${K4}/intoarce-rest`, ADMIN, { body: {} });
  bine("a doua oară nu mai e nimic de întors", /anulare_eroare=/.test(unde(r)) && stocTot() - stocInainte === 200 && !(await cer("get", `/comenzi/${K4}`, ADMIN)).corp.includes("data-intoarce-rest-buton"), unde(r).slice(0, 150));
  q(`DELETE FROM interactiuni WHERE subiect LIKE 'Comanda ACT-K4%'`); q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K4}`); q(`DELETE FROM comenzi WHERE id = ${K4}`);

  console.log("\n── Ce nu se poate ──────────────────────────────────────────");
  egal("comanda nouă, fără marfă ieșită: se anulează din stare, ca până acum", AC.sePoate({ comanda: { status: "noua" }, raman: [], deIntors: [] }).ok, false);
  egal("comanda pe drum nu se anulează de aici", AC.sePoate({ comanda: { status: "in_livrare" }, raman: [], deIntors: [] }).ok, false);
  egal("gata de livrare cu factură în picioare: întâi factura", [AC.sePoate({ comanda: { status: "gata_livrare" }, cevaPlecat: false, facturaVie: { status: "emisa" } }).ok, AC.sePoate({ comanda: { status: "gata_livrare" }, cevaPlecat: false, facturaVie: { status: "anulata" } }).ok], [false, true]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (_) {} process.exit(1); });
