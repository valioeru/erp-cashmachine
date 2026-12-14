"use strict";
// SMARTBILL CONTA PRIN API (Vali, 14.12.2026): „Citește toată documentația și
// conectează-te la SmartBill Conta direct prin API, ca să poți lua toate
// informațiile necesare direct, să nu mai ai nevoie de browser pentru asta."
//
// Documentația: https://apidev.smartbill.ro/conta (spec OpenAPI 1.0.0, 16.11.2026).
//
// CE E API-UL: doar de CITIRE — balanța de verificare, fișa contului, raportul
// de tranzacții (notele contabile) și planul de conturi. Nu creează, nu
// modifică și nu șterge nimic. Regula lui Vali rămâne întreagă: în Conta doar
// se culeg date. Aici nu există nicio cerere care să scrie ceva în SmartBill.
//
// CUM SE INTRĂ: POST /login cu utilizatorul și parola de SmartBill Conta (HTTP
// Basic) → un token (jwt) valabil 30 de zile. Nu există refresh: la 401 se reface
// login-ul, o singură dată. Utilizatorul și parola le scrie Vali, o dată, în
// Configurări → SmartBill Conta; parola și tokenul stau în baza de date CIFRATE
// (AES-256-GCM), nu apar în nicio pagină și în niciun jurnal.
//
// CAPCANELE DIN DOCUMENTAȚIE, ținute aici ca să nu le redescopere nimeni:
//   • toate cererile sunt POST cu JSON, inclusiv citirile;
//   • id-urile se trimit ca text („1", nu 1), deși login-ul le dă ca numere;
//   • conturile se cer după id intern, nu după simbol; „Toate conturile" are și
//     el un id, aflat cu /custAccounts/search;
//   • balanța și fișa se calculează la prima pagină (refreshCache: true) și se
//     citesc apoi pagină cu pagină; două rapoarte NU se cer în paralel cu același
//     utilizator — de aceea toate trec printr-o singură coadă;
//   • la raportul de tranzacții, în endKey se trimit înapoi doar accountingDate,
//     documentId și id (câmpul „empty" dă 400);
//   • erorile n-au corp standard: contează doar codul HTTP.
const https = require("https");
const db = require("./db");

const BAZA = "https://conta-api.smartbill.ro/conta/api";
const PAGINA = 40;
const K = {
  user: "sbconta_user",
  parola: "sbconta_parola",
  jwt: "sbconta_jwt",
  expira: "sbconta_jwt_expira",
  firme: "sbconta_firme",
  firma: "sbconta_firma",
  stare: "sbconta_stare",
};

const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const bani = (v) => Math.round(nr(v) * 100) / 100;
const pauza = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- setările ---------------------------------------------------------------
async function citeste(cheie) {
  const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(cheie).catch(() => null);
  return r ? r.valoare : null;
}
async function scrie(cheie, valoare) {
  const are = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(cheie).catch(() => null);
  if (valoare == null) return db.prepare("DELETE FROM setari_app WHERE cheie = ?").run(cheie);
  if (are) return db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(String(valoare), acum(), cheie);
  return db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(cheie, String(valoare), acum());
}
const json = (s, alt) => { try { return s ? JSON.parse(s) : alt; } catch (e) { return alt; } };
// Cifrarea parolei și a tokenului: AES-256-GCM, cheie derivată din secretul
// instanței (ca la parola de email, lib/mail.js), dar cu altă sare — un pachet
// de aici nu se poate descifra cu cheia de email și invers.
const crypto = require("crypto");
function cheieCifru() {
  return crypto.scryptSync(process.env.APP_SECRET || process.env.DATABASE_URL || "erp-secret-implicit", "erp-sbconta-v1", 32);
}
const CIFRU = {
  cifreaza(clar) {
    if (!clar) return null;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", cheieCifru(), iv);
    const enc = Buffer.concat([c.update(String(clar), "utf8"), c.final()]);
    return [iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
  },
  descifreaza(pachet) {
    if (!pachet) return null;
    try {
      const [iv, tag, date] = String(pachet).split(":");
      const d = crypto.createDecipheriv("aes-256-gcm", cheieCifru(), Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(date, "base64")), d.final()]).toString("utf8");
    } catch (e) {
      return null; // secret schimbat sau date stricate: ca și cum n-ar fi
    }
  },
};
const cifru = () => CIFRU;

// ---- transportul ------------------------------------------------------------
// Întoarce { cod, corp } — corpul e text. Se poate înlocui în teste (_transport).
function cerereHttps(cale, { antete, corp }) {
  return new Promise((gata, pica) => {
    const u = new URL(BAZA + cale);
    const date = corp == null ? "" : JSON.stringify(corp);
    const req = https.request(
      { hostname: u.hostname, path: u.pathname, method: "POST", headers: Object.assign({ "Content-Type": "application/json", "Content-Length": Buffer.byteLength(date), Accept: "application/json" }, antete || {}), timeout: 45000 },
      (res) => {
        const bucati = [];
        res.on("data", (b) => bucati.push(b));
        res.on("end", () => gata({ cod: res.statusCode, corp: Buffer.concat(bucati).toString("utf8") }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("SmartBill Conta n-a răspuns în 45 de secunde.")));
    req.on("error", pica);
    req.end(date);
  });
}
let transport = cerereHttps;
function _transport(f) { transport = f || cerereHttps; }

class EroareConta extends Error {
  constructor(mesaj, cod) { super(mesaj); this.cod = cod || 0; }
}

// 5xx: reîncercare cu pauze tot mai mari (documentație, „Erori").
async function trimite(cale, optiuni) {
  let ultima = null;
  for (let i = 0; i < 3; i++) {
    let r;
    try { r = await transport(cale, optiuni); } catch (e) { ultima = new EroareConta("Nu ajung la SmartBill Conta: " + e.message, 0); await pauza(module.exports._pauza * (i + 1)); continue; }
    if (r.cod >= 500) { ultima = new EroareConta(`SmartBill Conta a răspuns ${r.cod}.`, r.cod); await pauza(module.exports._pauza * (i + 1)); continue; }
    return r;
  }
  throw ultima;
}

// ---- autentificarea ---------------------------------------------------------
async function login(user, parola) {
  const r = await trimite("/login", { antete: { Authorization: "Basic " + Buffer.from(`${user}:${parola}`, "utf8").toString("base64") }, corp: null });
  if (r.cod === 401) throw new EroareConta("Utilizatorul sau parola de SmartBill Conta nu sunt bune.", 401);
  if (r.cod !== 200) throw new EroareConta(`Autentificarea a răspuns ${r.cod}.`, r.cod);
  const d = json(r.corp, null);
  if (!d || !d.jwt) throw new EroareConta("Autentificarea n-a întors un token.", r.cod);
  const firme = (d.companies || []).map((c) => ({ accCompanyId: String(c.accCompanyId), custCompanyId: String(c.custCompanyId), nume: text(c.name), cif: text(c.cif) }));
  await scrie(K.jwt, cifru().cifreaza(d.jwt));
  await scrie(K.expira, text(d.jwtExpiryDate) || null);
  await scrie(K.firme, JSON.stringify(firme));
  return { firme, expira: text(d.jwtExpiryDate) };
}

// Vali scrie contul în pagină. Întâi se încearcă login-ul; doar dacă merge se ține minte.
async function conecteaza(user, parola, cine) {
  user = text(user);
  parola = String(parola == null ? "" : parola);
  if (!user || !parola) return { ok: false, eroare: "Scrie utilizatorul și parola de SmartBill Conta." };
  let r;
  try { r = await login(user, parola); } catch (e) { await noteaza(false, e.message); return { ok: false, eroare: e.message }; }
  await scrie(K.user, user);
  await scrie(K.parola, cifru().cifreaza(parola));
  // O singură firmă: se alege singură. Mai multe: rămâne cea aleasă dacă mai există, altfel se alege în pagină.
  const aleasa = json(await citeste(K.firma), null);
  const inca = aleasa && r.firme.find((f) => f.custCompanyId === aleasa.custCompanyId && f.accCompanyId === aleasa.accCompanyId);
  if (r.firme.length === 1) await scrie(K.firma, JSON.stringify(r.firme[0]));
  else if (!inca) await scrie(K.firma, null);
  await noteaza(true, `conectat de ${cine || "—"}; ${r.firme.length} ${r.firme.length === 1 ? "firmă" : "firme"}`);
  return { ok: true, firme: r.firme };
}

async function deconecteaza() {
  for (const k of [K.user, K.parola, K.jwt, K.expira, K.firme, K.firma]) await scrie(k, null);
  await noteaza(false, "deconectat");
}

async function noteaza(ok, mesaj) {
  await scrie(K.stare, JSON.stringify({ ok: !!ok, mesaj: text(mesaj).slice(0, 300), la: acum() })).catch(() => null);
}

async function alegeFirma(custCompanyId) {
  const firme = json(await citeste(K.firme), []);
  const f = firme.find((x) => x.custCompanyId === String(custCompanyId));
  if (!f) return { ok: false, eroare: "Firma aleasă nu e printre cele la care are acces utilizatorul." };
  await scrie(K.firma, JSON.stringify(f));
  return { ok: true, firma: f };
}

// Ce se poate arăta în pagină. Parola și tokenul nu ies niciodată de aici.
async function stare() {
  const user = await citeste(K.user);
  return {
    conectat: !!(user && (await citeste(K.parola))),
    user: user || "",
    expira: (await citeste(K.expira)) || "",
    firme: json(await citeste(K.firme), []),
    firma: json(await citeste(K.firma), null),
    ultima: json(await citeste(K.stare), null),
  };
}

async function tokenul() {
  const t = cifru().descifreaza(await citeste(K.jwt));
  if (t) return t;
  return relogin();
}
async function relogin() {
  const user = await citeste(K.user);
  const parola = cifru().descifreaza(await citeste(K.parola));
  if (!user || !parola) throw new EroareConta("SmartBill Conta nu e conectat. Scrie utilizatorul și parola în Configurări → SmartBill Conta.", 401);
  await login(user, parola);
  return cifru().descifreaza(await citeste(K.jwt));
}

// FIRMA SE ALEGE SINGURĂ (Vali, 14.12.2026: „alege tu firmele pe rând, funcție
// de ce ai nevoie, nu mă pune pe mine să aleg"). Orice citire poate spune pe ce
// firmă e: id-ul din SmartBill (custCompanyId), id-ul firmei din ERP (se leagă
// după CUI) sau o bucată din nume. Fără nimic, rămâne firma din oficiu: cea
// aleasă în pagină ori, dacă nu e niciuna, cea care are CUI-ul firmei implicite din ERP.
const cifre = (v) => text(v).replace(/\D/g, "");
async function firmaPentru(care) {
  const firme = json(await citeste(K.firme), []);
  if (!firme.length) throw new EroareConta("SmartBill Conta nu e conectat. Scrie utilizatorul și parola în Configurări → SmartBill Conta.", 401);
  const c = text(care);
  if (c) {
    let f = firme.find((x) => x.custCompanyId === c);
    if (!f && /^\d+$/.test(c)) {
      const erp = await db.prepare("SELECT cui FROM firme WHERE id = ?").get(Number(c)).catch(() => null);
      if (erp && cifre(erp.cui)) f = firme.find((x) => cifre(x.cif) === cifre(erp.cui));
    }
    if (!f && cifre(c).length >= 6) f = firme.find((x) => cifre(x.cif) === cifre(c));
    if (!f && c.length >= 3) { const g = firme.filter((x) => x.nume.toLowerCase().includes(c.toLowerCase())); if (g.length === 1) f = g[0]; }
    if (!f) throw new EroareConta(`Firma „${c}” nu e printre cele la care are acces utilizatorul de SmartBill Conta.`, 400);
    return f;
  }
  const aleasa = json(await citeste(K.firma), null);
  if (aleasa) return aleasa;
  const erp = await db.prepare("SELECT cui FROM firme ORDER BY implicita DESC, id LIMIT 1").get().catch(() => null);
  const f = (erp && cifre(erp.cui) && firme.find((x) => cifre(x.cif) === cifre(erp.cui))) || (firme.length === 1 ? firme[0] : null);
  if (!f) throw new EroareConta("Nu știu pe ce firmă din SmartBill Conta să citesc: spune firma în cerere.", 400);
  return f;
}

// Firmele din SmartBill puse lângă firmele din ERP, după CUI.
async function firmeLegate() {
  const firme = json(await citeste(K.firme), []);
  const erp = await db.prepare("SELECT id, nume, cui FROM firme ORDER BY implicita DESC, id").all().catch(() => []);
  return firme.map((f) => { const e = erp.find((x) => cifre(x.cui) && cifre(x.cui) === cifre(f.cif)); return Object.assign({}, f, { erpId: e ? Number(e.id) : null, erpNume: e ? e.nume : "" }); });
}

// O cerere de citire, pe firma cerută. La 401 se reface login-ul o singură dată.
async function cere(cale, corp, care) {
  const firma = await firmaPentru(care);
  const plin = Object.assign({ accCompanyId: String(firma.accCompanyId), custCompanyId: String(firma.custCompanyId), id: "-1" }, corp);
  let token = await tokenul();
  let r = await trimite(cale, { antete: { Authorization: "Bearer " + token }, corp: plin });
  if (r.cod === 401) {
    token = await relogin();
    r = await trimite(cale, { antete: { Authorization: "Bearer " + token }, corp: plin });
  }
  if (r.cod === 401) throw new EroareConta("SmartBill Conta refuză autentificarea și după reconectare. Verifică utilizatorul și parola.", 401);
  if (r.cod === 400) throw new EroareConta("SmartBill Conta a refuzat cererea (400): " + text(r.corp).slice(0, 200), 400);
  if (r.cod !== 200) throw new EroareConta(`SmartBill Conta a răspuns ${r.cod}.`, r.cod);
  const d = json(r.corp, undefined);
  if (d === undefined) throw new EroareConta("Răspunsul SmartBill Conta nu e JSON.", r.cod);
  return d;
}

// Rapoartele nu se cer în paralel cu același utilizator: o singură coadă.
let coada = Promise.resolve();
function peRand(f) {
  const p = coada.then(f, f);
  coada = p.catch(() => null);
  return p;
}

const dataApi = (zi, sfarsit) => `${zi}T${sfarsit ? "23:59:59.999" : "00:00:00.000"}`;
const eZi = (s) => /^\d{4}-\d{2}-\d{2}$/.test(text(s));

// ---- planul de conturi ------------------------------------------------------
async function conturi(cauta, care) {
  const r = await cere("/custAccounts/search", { filter: { type: "complete", query: text(cauta) } }, care);
  return (Array.isArray(r) ? r : []).map((c) => ({ id: String(c.id), simbol: text(c.identifier), denumire: text(c.name), sintetic: !!c.synthetic, areAnalitice: !!c.hasAnalytics, tip: text(c.type), partener: text(c.partnerCif) }));
}
async function idToateConturile(care) {
  const r = await conturi("Toate conturile", care);
  const t = r.find((c) => c.denumire.toLowerCase() === "toate conturile" || c.simbol.toLowerCase() === "toate conturile") || r[0];
  if (!t) throw new EroareConta("N-am găsit intrarea „Toate conturile” în planul de conturi.", 400);
  return t.id;
}

// Planul de conturi al unei firme, cu toate analiticele, ținut în ERP (conta_conturi)
// ca notele contabile să folosească analiticele din Conta, nu altele inventate.
// Se reîmprospătează cel mult o dată la `maxOre` ore; întoarce { adus, conturi } sau { adus: false }.
async function aducePlanul({ firma, maxOre } = {}) {
  const f = await firmaPentru(firma);
  const cif = cifre(f.cif);
  if (!cif) return { adus: false, motiv: "firma n-are CUI în SmartBill" };
  const ultim = await db.prepare("SELECT MAX(adus_la) AS la FROM conta_conturi WHERE firma_cif = ?").get(cif).catch(() => null);
  if (ultim && ultim.la && nr(maxOre) > 0 && Date.now() - new Date(String(ultim.la).replace(" ", "T") + "Z").getTime() < nr(maxOre) * 3600000) return { adus: false, motiv: "proaspăt" };
  const lista = await conturi("", f.custCompanyId);
  if (lista.length < 50) return { adus: false, motiv: "SmartBill a întors prea puține conturi (" + lista.length + ")" };
  const la = acum();
  await db.prepare("DELETE FROM conta_conturi WHERE firma_cif = ?").run(cif);
  const curate = [];
  const vazute = new Set();
  for (const c of lista) {
    const simbol = text(c.simbol).replace(/\s+/g, "");
    if (!/^\d/.test(simbol) || vazute.has(simbol)) continue;
    vazute.add(simbol);
    curate.push([cif, simbol, c.denumire, c.sintetic ? 1 : 0, cifre(c.partener) || null, c.id, la]);
  }
  for (let i = 0; i < curate.length; i += 200) {
    const lot = curate.slice(i, i + 200);
    await db.prepare(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, id_conta, adus_la) VALUES ${lot.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`).run(...lot.flat());
  }
  await noteaza(true, `plan de conturi ${f.nume}: ${curate.length} conturi`);
  return { adus: true, conturi: curate.length, firma: f.nume };
}

// Planurile tuturor firmelor din SmartBill care au pereche în ERP. Nu aruncă: o firmă căzută nu le oprește pe celelalte.
async function aducePlanurile(maxOre) {
  const out = [];
  for (const f of await firmeLegate()) {
    if (!f.erpId) continue;
    try { out.push(Object.assign({ firma: f.nume }, await aducePlanul({ firma: f.custCompanyId, maxOre }))); } catch (e) { out.push({ firma: f.nume, adus: false, motiv: e.message }); }
  }
  return out;
}

// ---- modelul: ce conturi folosește contabilitatea ---------------------------
// Vali: „te uiți în lunile anterioare" ca să știi în ce conturi se pun notele.
// Se citesc notele ultimelor luni și se ține minte, pe firmă:
//   • venit_produs       — codul produsului → contul de venit (4111 = 70x)
//   • venit_implicit     — contul de venit cel mai folosit, când produsul nu e știut
//   • cheltuiala_furnizor — analiticul furnizorului (401.xxxxx) → contul din debit (30x, 6xx, 2xx)
// Doar se numără; nu se schimbă nimic în SmartBill.
const sintetic = (s) => text(s).split(".")[0].trim();
async function invata({ firma, luni } = {}) {
  const f = await firmaPentru(firma);
  const cif = cifre(f.cif);
  const azi = new Date();
  const h = new Map();
  const pune = (fel, cheie, cont, suma) => {
    const k = `${fel}|${cheie}|${cont}`;
    const g = h.get(k) || { fel, cheie, cont, n: 0, suma: 0 };
    g.n++; g.suma += nr(suma);
    h.set(k, g);
  };
  let randuri = 0;
  for (let i = 0; i < Math.max(1, Math.min(12, nr(luni) || 3)); i++) {
    const inc = new Date(Date.UTC(azi.getUTCFullYear(), azi.getUTCMonth() - i, 1));
    const sf = new Date(Date.UTC(inc.getUTCFullYear(), inc.getUTCMonth() + 1, 0));
    const r = await tranzactii({ de: inc.toISOString().slice(0, 10), la: sf.toISOString().slice(0, 10), firma: f.custCompanyId, maxim: 20000, coloane: ["debitAccountIdentifier", "creditAccountIdentifier", "amountInNationalCurrencyProcessed", "productCode"] });
    randuri += r.randuri.length;
    for (const x of r.randuri) {
      const d = text(x.debitAccountIdentifier).replace(/\s+/g, ""), c = text(x.creditAccountIdentifier).replace(/\s+/g, "");
      const suma = x.amountInNationalCurrencyProcessed;
      if (/^4111/.test(d) && /^70\d/.test(c)) {
        pune("venit_implicit", "", c, suma);
        if (text(x.productCode)) pune("venit_produs", text(x.productCode).toLowerCase(), c, suma);
      } else if (/^401(\.|$)/.test(c) && /\./.test(c) && !/^(4426|4428|401|409|5)/.test(d)) {
        pune("cheltuiala_furnizor", c, d, suma);
      }
    }
  }
  const la = acum();
  await db.prepare("DELETE FROM conta_model WHERE firma_cif = ?").run(cif);
  const toate = [...h.values()];
  for (let i = 0; i < toate.length; i += 200) {
    const lot = toate.slice(i, i + 200);
    await db.prepare(`INSERT INTO conta_model (firma_cif, fel, cheie, cont, n, suma, invatat_la) VALUES ${lot.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`).run(...lot.flatMap((g) => [cif, g.fel, g.cheie, g.cont, g.n, bani(g.suma), la]));
  }
  await noteaza(true, `model ${f.nume}: ${randuri} note citite, ${toate.length} potriviri`);
  return { firma: f.nume, randuri, potriviri: toate.length };
}

// Învățarea durează câteva minute (o lună ≈ un minut): pornește în fundal, pe firmele din ERP,
// și își scrie starea în setări. O singură rulare o dată.
let invataAcum = null;
function invataInFundal(luni) {
  if (invataAcum) return { pornit: false, motiv: "rulează deja" };
  const stare = (x) => scrie("sbconta_invata", JSON.stringify(Object.assign({ la: acum() }, x))).catch(() => null);
  invataAcum = (async () => {
    await stare({ stare: "in_lucru", mesaj: "se citesc notele din SmartBill Conta" });
    const rez = [];
    for (const f of await firmeLegate()) {
      if (!f.erpId) continue;
      try { rez.push(await invata({ firma: f.custCompanyId, luni })); } catch (e) { rez.push({ firma: f.nume, eroare: e.message }); }
      await stare({ stare: "in_lucru", mesaj: `gata ${rez.length} ${rez.length === 1 ? "firmă" : "firme"}` });
    }
    await stare({ stare: "gata", mesaj: rez.map((r) => `${r.firma}: ${r.eroare ? "eroare — " + r.eroare : r.randuri + " note, " + r.potriviri + " potriviri"}`).join("; ") });
  })()
    .catch((e) => stare({ stare: "eroare", mesaj: e.message }))
    .finally(() => { invataAcum = null; });
  return { pornit: true };
}
async function stareInvatare() {
  const s = json(await citeste("sbconta_invata"), null);
  const n = await db.prepare("SELECT COUNT(*) AS n, MAX(invatat_la) AS la FROM conta_model").get().catch(() => null);
  return { ruleaza: !!invataAcum, ultima: s, potriviri: n ? nr(n.n) : 0, la: n ? n.la : null };
}

// ---- balanța de verificare --------------------------------------------------
// Întoarce { deLa, panaLa, conturi: [{ cont, denumire, siD, siC, rD, rC, tsD, tsC, sfD, sfC }], totalSfD, totalSfC }
// — aceeași formă ca balanța citită din fișier (modules/balanta.js), ca să intre în „Balanțe istorice".
function balanta({ de, la, analitica, firma } = {}) {
  if (!eZi(de) || !eZi(la) || de > la) return Promise.reject(new EroareConta("Perioada balanței nu e bună.", 400));
  return peRand(async () => {
    const peFirma = await firmaPentru(firma);
    const accountId = await idToateConturile(peFirma.custCompanyId);
    const filter = {
      type: "ID", query: "", currencyId: "1", currencyProxyPropertyId: "1", useCurrencyFilterStrictly: false,
      accountId, accountRanges: [], syntheticAccountIds: [],
      syntheticBalance: !analitica, showClass8: true,
      hideAccountsWithoutTransactions: true, showAccountsWithoutTransactions: false,
      hideAccountsWithZeroBalance: false, showAccountsWithZeroBalance: true,
      equalities: ["solduriInitialeAn", "rulajePerioada", "totalSume", "solduriFinale"],
      startDate: dataApi(de, false), endDate: dataApi(la, true),
    };
    const randuri = [];
    let start = 0, total = null, pagini = 0;
    for (;;) {
      const pagination = Object.assign(start === 0 ? { refreshCache: true } : {}, { start, end: start + PAGINA - 1 });
      const r = await cere("/reporting/accountBalancePaginated", { filter, pagination }, peFirma.custCompanyId);
      pagini++;
      for (const x of r.rows || []) randuri.push(x);
      const p = r.pagination || {};
      total = nr(p.totalItemCount);
      const end = p.end == null ? start + PAGINA - 1 : nr(p.end);
      if (end + 1 >= total || !(r.rows || []).length || pagini > 400) break;
      start = end + 1;
    }
    const v = (d, cheie, parte) => bani(d && d[cheie] ? d[cheie][parte] : 0);
    const out = [];
    for (const x of randuri) {
      if (text(x.rowType) !== "account") continue; // subtotalurile pe clase nu sunt conturi
      const d = x.data || {};
      const simbol = text(d.account && d.account.identifier).replace(/[^0-9.]/g, "");
      if (!/^\d{3,4}(\.\d+)?$/.test(simbol)) continue;
      out.push({
        cont: simbol, denumire: text(d.account && d.account.name),
        siD: v(d, "solduriInitialeAn", "debitValue"), siC: v(d, "solduriInitialeAn", "creditValue"),
        rD: v(d, "rulajePerioada", "debitValue"), rC: v(d, "rulajePerioada", "creditValue"),
        tsD: v(d, "totalSume", "debitValue"), tsC: v(d, "totalSume", "creditValue"),
        sfD: v(d, "solduriFinale", "debitValue"), sfC: v(d, "solduriFinale", "creditValue"),
      });
    }
    await noteaza(true, `balanță ${peFirma.nume} ${de} → ${la}: ${out.length} conturi, ${pagini} ${pagini === 1 ? "pagină" : "pagini"}`);
    return {
      deLa: de, panaLa: la, firma: peFirma, conturi: out, pagini, randuriBrute: randuri.length,
      totalSfD: bani(out.reduce((s, c) => s + c.sfD, 0)), totalSfC: bani(out.reduce((s, c) => s + c.sfC, 0)),
    };
  });
}

// Aceeași etichetă și aceeași tabelă ca la balanța urcată din fișier (modules/balanta.js).
function eticheta(deLa, panaLa) {
  const anIntreg = deLa.endsWith("-01-01") && panaLa.endsWith("-12-31") && deLa.slice(0, 4) === panaLa.slice(0, 4);
  return anIntreg ? `Anul ${deLa.slice(0, 4)}` : `${deLa} → ${panaLa}`;
}
async function salveazaInIstoric(b) {
  if (!b || !b.conturi || !b.conturi.length) return { ok: false, eroare: "Balanța e goală; n-am salvat nimic." };
  const et = eticheta(b.deLa, b.panaLa);
  await db.prepare("DELETE FROM balante_snapshot WHERE eticheta = ?").run(et);
  for (let i = 0; i < b.conturi.length; i += 100) {
    const lot = b.conturi.slice(i, i + 100);
    const args = [];
    for (const c of lot) args.push(et, b.deLa, b.panaLa, c.cont, c.denumire, c.siD, c.siC, c.rD, c.rC, c.tsD, c.tsC, c.sfD, c.sfC, "SmartBill Conta, prin API");
    await db
      .prepare(`INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c, fisier) VALUES ${lot.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`)
      .run(...args);
  }
  return { ok: true, eticheta: et, conturi: b.conturi.length };
}

// ---- fișa contului ----------------------------------------------------------
// Rândurile așa cum le dă SmartBill (rowType: account-info, foregoing-balance, acc-note, volume-balance, total-balance).
function fisaCont({ simbol, de, la, firma } = {}) {
  if (!eZi(de) || !eZi(la) || de > la || !text(simbol)) return Promise.reject(new EroareConta("Contul sau perioada fișei nu sunt bune.", 400));
  return peRand(async () => {
    const peFirma = await firmaPentru(firma);
    const gasite = await conturi(text(simbol), peFirma.custCompanyId);
    const cont = gasite.find((c) => c.simbol === text(simbol));
    if (!cont) throw new EroareConta(`Contul ${text(simbol)} nu e în planul de conturi din SmartBill Conta.`, 400);
    const filter = { type: "ID", query: "", currencyId: "1", useCurrencyFilterStrictly: false, showAccountsWithoutTransactions: false, accountId: cont.id, accountRanges: [], groupByCorrespondingAccount: false, groupByDocument: false, startDate: dataApi(de, false), endDate: dataApi(la, true) };
    const randuri = [];
    let start = 0, pagini = 0;
    for (;;) {
      const r = await cere("/reporting/accountSheetPaginated", { filter, pagination: Object.assign(start === 0 ? { refreshCache: true } : {}, { start, end: start + PAGINA - 1 }) }, peFirma.custCompanyId);
      pagini++;
      for (const x of r.rows || []) randuri.push(x);
      const p = r.pagination || {};
      const end = p.end == null ? start + PAGINA - 1 : nr(p.end);
      if (end + 1 >= nr(p.totalItemCount) || !(r.rows || []).length || pagini > 2000) break;
      start = end + 1;
    }
    return { cont, de, la, randuri, pagini };
  });
}

// ---- raportul de tranzacții (notele contabile) ------------------------------
const COLOANE = ["documentDate", "documentNumber", "documentTypeId", "completed", "debitAccountIdentifier", "debitAccountName", "creditAccountIdentifier", "creditAccountName", "amountInNationalCurrencyProcessed", "currencySymbolProcessed", "partnerName", "productCode", "productName", "explanation"];
// `filtre` = condiții în plus, în forma din documentație: [{ target, type, value }].
// `tintaData` = câmpul pe care se pune perioada (din oficiu data contabilă).
async function tranzactii({ de, la, maxim, firma, filtre, coloane, tintaData, cuCiorne } = {}) {
  if (!eZi(de) || !eZi(la) || de > la) throw new EroareConta("Perioada tranzacțiilor nu e bună.", 400);
  const peFirma = await firmaPentru(firma);
  const conditii = [{ target: text(tintaData) || "accountingDate", type: "date_in_range", value: { start: dataApi(de, false), startDate: dataApi(de, false), end: dataApi(la, true), endDate: dataApi(la, true) } }];
  if (!cuCiorne) conditii.push({ target: "completed", type: "equals", value: true });
  for (const f of filtre || []) if (f && text(f.target) && text(f.type)) conditii.push({ target: text(f.target), type: text(f.type), value: f.value });
  const baza = {
    filter: { dynamic: { type: "conjunction", value: conditii } },
    displayOptions: { orderBy: ["accountingDate", "documentId", "id"].map((f) => ({ fieldName: f, sortDirection: "ASCENDING" })), columns: Array.isArray(coloane) && coloane.length ? coloane : COLOANE },
  };
  const FETCH = 80, limita = Math.max(1, nr(maxim) || 20000);
  const randuri = [];
  let endKey = null, pagini = 0;
  for (;;) {
    const pagination = Object.assign({ fetchCount: FETCH }, endKey ? { endKey } : {});
    const r = await cere("/reporting/transactionsRegistry", Object.assign({}, baza, { pagination }), peFirma.custCompanyId);
    pagini++;
    const rr = r.rows || [];
    for (const x of rr) randuri.push(x);
    const k = (r.pagination || {}).endKey;
    if (rr.length < FETCH || !k || randuri.length >= limita) break;
    endKey = { accountingDate: k.accountingDate, documentId: k.documentId, id: k.id }; // fără „empty": altfel 400
  }
  return { de, la, firma: peFirma, randuri, pagini, trunchiat: randuri.length >= limita };
}

module.exports = { BAZA, conecteaza, deconecteaza, alegeFirma, firmaPentru, firmeLegate, aducePlanul, aducePlanurile, invata, invataInFundal, stareInvatare, stare, conturi, balanta, salveazaInIstoric, eticheta, fisaCont, tranzactii, EroareConta, _transport, _pauza: 2500 };
