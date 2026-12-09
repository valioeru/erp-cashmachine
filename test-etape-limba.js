"use strict";
// Monitorul halei în română și engleză + bara „în lucru acum" (Vali, 09.12.2026;
// lib/etape-limba.js, lib/etape-lucru.js, modules/etape-lucru.js).
//
// Fără bază de date: rândurile vin dintr-un `db.prepare` de probă.
const path = require("path");
const fs = require("fs");
const Module = require("module");

const RAD = __dirname;
process.env.DATABASE_URL = "postgres://test";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};

const CP = { id: 71, numar: "20261208-006", tip_produs: "Folie Stretch", cantitate: 120, um: "rola", data_livrare: "2026-12-11", trimisa_productie_la: "2026-12-08 16:38:00", status: "in_lucru", flux_id: 5, client: "Client Test SRL" };
let TURE = [];
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => {
  const s = String(sql);
  const randuri = () => {
    if (/FROM productie_etape_lucru l JOIN/.test(s)) return TURE.filter((t) => !t.inchis_la).map((t) => Object.assign({ cp: CP.id, numar: CP.numar }, t));
    if (/FROM productie_etape_lucru/.test(s)) return TURE;
    if (/FROM comenzi_productie_pasi/.test(s)) return [];
    if (/FROM comenzi_productie /.test(s)) return [CP];
    if (/FROM fluxuri_pasi/.test(s)) return [{ pas_nr: 1, operatie: "Rebobinare role manuale", tip_pas: "", conditie: "" }, { pas_nr: 2, operatie: "Ambalare", tip_pas: "", conditie: "" }];
    if (/FROM fluxuri /.test(s)) return [{ id: 5, cod: "SM", denumire: "Stretch manual" }];
    if (/FROM resurse/.test(s)) return [{ id: 1, nume: "Bishal", functie: "" }, { id: 2, nume: "Paul", functie: "" }];
    return [];
  };
  return { all: async () => randuri(), get: async () => randuri()[0] || null, run: async () => ({ changes: 0 }) };
};

const L = require(path.join(RAD, "lib", "etape-limba.js"));
const EL = require(path.join(RAD, "lib", "etape-lucru.js"));
const rute = {};
const router = { get: (p, h) => { rute[p] = h; }, post: () => {}, put: () => {}, delete: () => {} };
require(path.join(RAD, "modules", "etape-lucru.js")).register(router);

async function cer(tipar, params, user, cookie) {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.end = (b) => { o.corp = b || ""; };
  await rute[tipar]({ user, params: params || {}, query: {}, body: {}, res: o, req: { headers: cookie ? { cookie } : {} } });
  return o;
}

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 400) : "")); esecuri++; }
}

const P1 = { id: 1, nume: "productie1", rol: "productie" };
const ADMIN = { id: 2, nume: "Vali", rol: "admin" };
const AGENT = { id: 3, nume: "Agent", rol: "vanzari" };
const ETAPA = "/productie/etape/:cp/:pas";

(async () => {
  console.log("── Limba ───────────────────────────────────────────────────");
  const ro = L.traducator("ro"), en = L.traducator("en");
  bine("fără alegere, româna; textul rămâne neschimbat", L.limbaDin({ headers: {} }) === "ro" && ro("Preiau etapa") === "Preiau etapa");
  bine("cookie-ul alege engleza, printre altele", L.limbaDin({ headers: { cookie: "erp_sesiune=abc; et_limba=en; x=1" } }) === "en");
  bine("o limbă necunoscută în cookie → româna", L.limbaDin({ headers: { cookie: "et_limba=xx" } }) === "ro" && L.limbaDin({ headers: { cookie: "alt_et_limba=en" } }) === "ro");
  bine("engleza traduce și pune valorile la locul lor", en("Preiau etapa") === "Start this stage" && en("Tipărește {0} etichete (cutiile {1}–{2})", 7, 6, 12) === "Print 7 labels (boxes 6–12)");
  bine("româna pune și ea valorile", ro("Tipărește etichetele pentru cele {0} cutii", 12) === "Tipărește etichetele pentru cele 12 cutii");
  bine("un text fără traducere rămâne românesc, nu gol", en("Text nou, netradus") === "Text nou, netradus");
  bine("mesajele gata scrise: cele fixe și cele cu nume în ele", en.mesaj("Etapa e deja finalizată.") === "This stage is already finished." && en.mesaj("Etapa e deja în lucru la Paul.") === "This stage is already in progress: Paul." && en.mesaj("3 cutii au plecat în depozit.") === "3 boxes sent to warehouse.", en.mesaj("Etapa e deja în lucru la Paul."));
  bine("în română mesajele trec neatinse", ro.mesaj("Etapa e deja în lucru la Paul.") === "Etapa e deja în lucru la Paul.");

  // Orice text pus pe paginile halei trebuie să aibă traducere.
  const lipsa = [];
  for (const f of [path.join("modules", "etape-lucru.js"), path.join("lib", "etape-lucru.js")]) {
    const sursa = fs.readFileSync(path.join(RAD, f), "utf8");
    for (const m of sursa.matchAll(/\b[tT]\("((?:[^"\\]|\\.)+)"/g)) if (!Object.prototype.hasOwnProperty.call(L.EN, m[1])) lipsa.push(m[1]);
  }
  bine("toate textele de pe paginile halei au traducere în engleză", lipsa.length === 0, lipsa.join(" | "));
  const stari = Object.values(EL.NUME_STARE).concat(Object.values(EL.MOTIVE)).filter((x) => !L.EN[x]);
  bine("stările etapelor și motivele închiderii parțiale au traducere", stari.length === 0, stari.join(" | "));

  console.log("── Pagina etapei ───────────────────────────────────────────");
  let r = await cer(ETAPA, { cp: "71", pas: "1" }, P1);
  bine("în română: textele de până acum și comutatorul, cu RO apăsat", r.corp.includes("Cine lucrează la etapa asta?") && r.corp.includes(">Preiau etapa<") && r.corp.includes('data-et-limba="ro"') && /data-limba="ro" class="activ"/.test(r.corp) && r.corp.includes("← Toate comenzile"));
  bine("comutatorul are ambele limbi, ca butoane", /<button type="button" data-limba="ro"/.test(r.corp) && /<button type="button" data-limba="en"/.test(r.corp) && r.corp.includes("et_limba="));
  r = await cer(ETAPA, { cp: "71", pas: "1" }, P1, "et_limba=en");
  bine("în engleză: întrebarea, butonul, starea, legătura înapoi", r.corp.includes("Who works on this stage?") && r.corp.includes(">Start this stage<") && r.corp.includes("waiting to be started") && r.corp.includes("← All orders") && /data-limba="en" class="activ"/.test(r.corp), "");
  bine("în engleză nu rămâne textul românesc al paginii", !r.corp.includes("Preiau etapa") && !r.corp.includes("Cine lucrează") && !r.corp.includes("așteaptă preluarea"));
  bine("datele rămân cum sunt scrise în ERP: operația, numele, comanda", r.corp.includes("Rebobinare role manuale") && r.corp.includes("Bishal") && r.corp.includes("20261208-006") && r.corp.includes('name="operator" value="2"'));

  TURE = [{ id: 9, comanda_productie_id: 71, pas_nr: 1, operatie: "Rebobinare role manuale", operatori: "Paul", preluat_la: "2026-12-09 08:10:00", inchis_la: null }];
  r = await cer(ETAPA, { cp: "71", pas: "1" }, P1, "et_limba=en");
  bine("etapa în lucru, în engleză: formularul de închidere", r.corp.includes("How did it go?") && r.corp.includes(">Close stage<") && r.corp.includes("Quantity made (rola)") && r.corp.includes("data-et-inchide") && r.corp.includes('value="lipsa_materie"'), "");

  console.log("── Monitorul și depozitul ──────────────────────────────────");
  r = await cer("/productie/etape", {}, P1, "et_limba=en");
  bine("monitorul în engleză: explicația, legenda, comutatorul", r.corp.includes("Touch a stage to start it or close it.") && r.corp.includes("yellow: in progress or partly closed") && r.corp.includes('data-et-limba="en"') && r.corp.includes("in progress"), "");
  r = await cer("/productie/etape", {}, P1);
  bine("monitorul în română e ca înainte, plus comutatorul", r.corp.includes("Atinge o etapă ca s-o preiei sau s-o închizi.") && r.corp.includes("galben: în lucru sau închisă parțial") && r.corp.includes('data-et-limba="ro"'));
  r = await cer("/productie/etape/:cp/depozit", { cp: "71" }, P1, "et_limba=en");
  bine("scoaterea spre depozit în engleză", r.corp.includes("Scan the box label") && r.corp.includes("Send to warehouse") && r.corp.includes('data-et-limba="en"'), "");

  console.log("── Bara „în lucru acum” ────────────────────────────────────");
  let lista = await EL.inLucruAcum();
  bine("etapa preluată și neînchisă apare, cu legătura spre pagina ei", lista.length === 1 && lista[0].href === "/productie/etape/71/1" && lista[0].comanda === "20261208-006" && lista[0].operatori === "Paul" && lista[0].preluat === "09.12 08:10", JSON.stringify(lista));
  r = await cer("/productie/etape/in-lucru.json", {}, P1);
  bine("ruta dă lista ca JSON, fără cache", r.cod === 200 && /json/.test(r.antet["Content-Type"]) && r.antet["Cache-Control"] === "no-store" && JSON.parse(r.corp).etape[0].href === "/productie/etape/71/1");
  r = await cer("/productie/etape/in-lucru.json", {}, AGENT);
  bine("un agent nu primește etapele", JSON.parse(r.corp).etape.length === 0);
  r = await cer(ETAPA, { cp: "71", pas: "1" }, P1);
  bine("pe contul producției bara vine din layout, o singură dată, pe orice ecran", (r.corp.match(/data-et-bara-lucru hidden/g) || []).length === 1);
  const { layout } = require(path.join(RAD, "lib", "render.js"));
  bine("alt ecran, contul producției: are bara", layout({ user: P1, title: "Stoc", active: "/stocuri", body: "<p>x</p>" }).includes("data-et-bara-lucru"));
  bine("alt ecran, alt cont: fără bară", !layout({ user: ADMIN, title: "Stoc", active: "/stocuri", body: "<p>x</p>" }).includes("data-et-bara-lucru"));
  r = await cer(ETAPA, { cp: "71", pas: "1" }, ADMIN);
  bine("administratorul are bara pe paginile de etape", (r.corp.match(/data-et-bara-lucru hidden/g) || []).length === 1);
  TURE = [{ id: 9, comanda_productie_id: 71, pas_nr: 1, operatie: "Rebobinare role manuale", operatori: "Paul", preluat_la: "2026-12-09 08:10:00", inchis_la: "2026-12-09 10:00:00", inchidere: "totala", cantitate_rezultata: 120 }];
  lista = await EL.inLucruAcum();
  bine("etapa închisă iese din bară", lista.length === 0);

  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nToate verificările au trecut.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
