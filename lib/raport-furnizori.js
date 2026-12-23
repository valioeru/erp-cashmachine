"use strict";
// Raportul „Furnizori: volum cumpărat și termen mediu de plată" (Vali,
// 23.12.2026: „fă un raport în rapoarte cu volume cumpărate pe furnizori și
// termenul la care am plătit la ei, mediu. Ordonează descrescător, pe anul 2025
// și 2026; nu încărca cu mai multe date momentan").
//
// DE UNDE VIN CIFRELE. Din SmartBill Conta, pe fiecare firmă a grupului, nu din
// plățile ERP-ului: acolo plățile importate poartă data facturii, deci termenul
// ar ieși zero.
//   • VOLUMUL = rulajul creditor al contului analitic 401 al furnizorului în
//     anul respectiv (facturile primite, cu TVA, stornările scăzute).
//   • TERMENUL MEDIU = din fișa contului: fiecare plată stinge cele mai vechi
//     facturi neachitate, iar zilele dintre factură și plată se mediază cu suma
//     plătită. Se socotește pe anul PLĂȚII. Ce e încă neplătit nu intră.
//     Plata făcută înaintea facturii (avans) intră cu zero zile. Plățile care
//     sting solduri mai vechi decât începutul fișei nu intră (nu li se știe data).
//
// Fișa se citește doar pentru primii MAX_FISE furnizori ai fiecărei firme, după
// volum: restul au volumul, dar la termen rămân cu „—". Calculul durează câteva
// minute, deci se face în fundal și se ține minte (setari_app); pagina arată
// ultima variantă calculată.
const SC = () => require("./smartbill-conta");
const db = () => require("./db");

const ANI = [2025, 2026];
const MAX_FISE = 60;
const FISA_DE_LA = "2023-01-01";
const CHEIE = "raport_furnizori_volume";

const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const norm = (s) => text(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\b(S\.?\s?R\.?\s?L\.?|S\.?\s?A\.?|S\.?\s?C\.?|SRL|SA|PFA|I\.?I\.?)\b/g, " ").replace(/[^A-Z0-9]+/g, " ").trim();
const zile = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

// Rândurile fișei din Conta → mișcări simple { zi, debit, credit } și soldul de dinainte.
function miscariDinFisa(randuri) {
  let soldInainte = 0;
  const m = [];
  for (const x of randuri || []) {
    const d = (x && x.data) || {};
    if (x.rowType === "foregoing-balance") { soldInainte = nr(d.creditValue) - nr(d.debitValue); continue; }
    if (x.rowType !== "acc-note") continue;
    const t = d.transaction || d;
    const zi = text(t.documentDate || d.documentDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(zi)) continue;
    m.push({ zi, debit: nr(t.debitValue), credit: nr(t.creditValue) });
  }
  // În aceeași zi, întâi facturile și apoi plățile: altfel plata din ziua facturii ar părea avans.
  m.sort((a, b) => (a.zi < b.zi ? -1 : a.zi > b.zi ? 1 : (b.credit > 0) - (a.credit > 0)));
  return { soldInainte, miscari: m };
}

// Termenul de plată dintr-o fișă de furnizor: { an: { suma, sumaZile } } pe anul plății.
function termenDinFisa(randuri) {
  const { soldInainte, miscari } = miscariDinFisa(randuri);
  const coada = []; // facturi neachitate, cea mai veche întâi
  if (soldInainte > 0.005) coada.push({ zi: null, rest: soldInainte });
  let avans = soldInainte < -0.005 ? -soldInainte : 0; // plătit înainte de factură
  const pe = {};
  const pune = (an, suma, z) => { pe[an] = pe[an] || { suma: 0, sumaZile: 0 }; pe[an].suma += suma; pe[an].sumaZile += suma * z; };
  for (const x of miscari) {
    if (x.credit > 0) {
      let f = x.credit;
      if (avans > 0.005) { const c = Math.min(avans, f); avans -= c; f -= c; }
      if (f > 0.005) coada.push({ zi: x.zi, rest: f });
    } else if (x.credit < 0) {
      // stornare: scade din cea mai nouă factură neachitată
      let s = -x.credit;
      while (s > 0.005 && coada.length) { const u = coada[coada.length - 1]; const c = Math.min(s, u.rest); u.rest -= c; s -= c; if (u.rest < 0.005) coada.pop(); }
      if (s > 0.005) avans += s;
    }
    if (x.debit > 0) {
      let p = x.debit;
      const an = x.zi.slice(0, 4);
      while (p > 0.005 && coada.length) {
        const f = coada[0];
        const c = Math.min(p, f.rest);
        if (f.zi) pune(an, c, Math.max(0, zile(f.zi, x.zi)));
        f.rest -= c; p -= c;
        if (f.rest < 0.005) coada.shift();
      }
      if (p > 0.005) { pune(an, p, 0); avans += p; } // avans: plătit înaintea facturii
    } else if (x.debit < 0) {
      // plată întoarsă: suma redevine datorie, cu data de atunci
      coada.push({ zi: x.zi, rest: -x.debit });
    }
  }
  return pe;
}

// ---- calculul, în fundal -----------------------------------------------------
let _stare = { lucrez: false, pas: 0, total: 0, ce: "", eroare: "", inceput: "" };
const stare = () => Object.assign({}, _stare);

async function citesteCache() {
  const r = await db().prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(CHEIE).catch(() => null);
  try { return r && r.valoare ? JSON.parse(r.valoare) : null; } catch (e) { return null; }
}
async function scrieCache(obiect) {
  const v = JSON.stringify(obiect);
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const are = await db().prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(CHEIE).catch(() => null);
  if (are) await db().prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(v, acum, CHEIE);
  else await db().prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(CHEIE, v, acum);
}

async function calculeaza(azi) {
  const astazi = azi || new Date().toISOString().slice(0, 10);
  const firme = ((await SC().stare()).firme || []).filter((f) => f && f.custCompanyId);
  const rezultat = { la: new Date().toISOString(), pana: astazi, ani: ANI, maxFise: MAX_FISE, firme: firme.map((f) => ({ id: String(f.custCompanyId), nume: f.nume })), randuri: [] };
  // 1. Volumele: balanța analitică a fiecărui an, pe fiecare firmă.
  const peFirma = [];
  for (const f of firme) {
    const conturi = new Map();
    for (const an of ANI) {
      const de = `${an}-01-01`, la = `${an}-12-31` < astazi ? `${an}-12-31` : astazi;
      if (de > astazi) continue;
      _stare.ce = `balanța ${an} · ${f.nume}`;
      const b = await SC().balanta({ de, la, analitica: true, firma: String(f.custCompanyId) });
      for (const c of b.conturi || []) {
        const simbol = text(c.cont);
        if (!/^401\./.test(simbol)) continue;
        const o = conturi.get(simbol) || { cont: simbol, nume: text(c.denumire), vol: {}, sold: 0 };
        o.vol[an] = Math.round(nr(c.rC) * 100) / 100;
        o.sold = Math.round((nr(c.sfC) - nr(c.sfD)) * 100) / 100; // ultimul an citit = soldul la zi
        conturi.set(simbol, o);
      }
    }
    const lista = [...conturi.values()].filter((o) => ANI.some((an) => Math.abs(nr(o.vol[an])) > 0.005));
    lista.sort((a, b) => ANI.reduce((s, an) => s + nr(b.vol[an]), 0) - ANI.reduce((s, an) => s + nr(a.vol[an]), 0));
    peFirma.push({ f, lista });
  }
  // 2. Termenul: fișa primilor MAX_FISE furnizori ai fiecărei firme.
  _stare.total = peFirma.reduce((s, x) => s + Math.min(MAX_FISE, x.lista.length), 0);
  _stare.pas = 0;
  for (const { f, lista } of peFirma) {
    for (let i = 0; i < lista.length; i++) {
      const o = lista[i];
      if (i < MAX_FISE) {
        _stare.ce = `fișa ${o.nume} · ${f.nume}`;
        try {
          const fisa = await SC().fisaCont({ simbol: o.cont, de: FISA_DE_LA, la: astazi, firma: String(f.custCompanyId) });
          const t = termenDinFisa(fisa.randuri);
          o.plata = {};
          for (const an of ANI) if (t[an]) o.plata[an] = { suma: Math.round(t[an].suma * 100) / 100, sumaZile: Math.round(t[an].sumaZile) };
        } catch (e) { o.eroare = text(e.message).slice(0, 120); }
        _stare.pas++;
      }
      rezultat.randuri.push({ firma: String(f.custCompanyId), cont: o.cont, nume: o.nume, vol: o.vol, plata: o.plata || null, sold: o.sold, eroare: o.eroare || undefined });
    }
  }
  await scrieCache(rezultat);
  return rezultat;
}

// Pornește calculul fără să fie așteptat. Un singur calcul o dată.
function porneste() {
  if (_stare.lucrez) return false;
  _stare = { lucrez: true, pas: 0, total: 0, ce: "pornesc", eroare: "", inceput: new Date().toISOString() };
  calculeaza()
    .then(() => { _stare = Object.assign(_stare, { lucrez: false, ce: "gata" }); })
    .catch((e) => { _stare = Object.assign(_stare, { lucrez: false, eroare: text(e && e.message).slice(0, 200) || "eroare" }); });
  return true;
}

// Strânge rândurile pe furnizor (același nume, pe una sau pe toate firmele) și le ordonează.
function aduna(cache, { firma, an } = {}) {
  const dupaAn = ANI.includes(Number(an)) ? Number(an) : ANI[ANI.length - 1];
  const pe = new Map();
  for (const r of (cache && cache.randuri) || []) {
    if (firma && String(r.firma) !== String(firma)) continue;
    const k = norm(r.nume) || r.cont;
    const o = pe.get(k) || { nume: r.nume, vol: {}, plata: {}, sold: 0, firme: new Set(), faraFisa: false };
    for (const a of ANI) {
      o.vol[a] = (o.vol[a] || 0) + nr(r.vol && r.vol[a]);
      if (r.plata && r.plata[a]) { o.plata[a] = o.plata[a] || { suma: 0, sumaZile: 0 }; o.plata[a].suma += nr(r.plata[a].suma); o.plata[a].sumaZile += nr(r.plata[a].sumaZile); }
    }
    if (!r.plata) o.faraFisa = true;
    o.sold += nr(r.sold);
    o.firme.add(String(r.firma));
    pe.set(k, o);
  }
  const lista = [...pe.values()].map((o) => {
    const termen = {};
    for (const a of ANI) termen[a] = o.plata[a] && o.plata[a].suma > 0.5 ? Math.round(o.plata[a].sumaZile / o.plata[a].suma) : null;
    return { nume: o.nume, vol: o.vol, termen, platit: o.plata, sold: Math.round(o.sold * 100) / 100, firme: o.firme.size, faraFisa: o.faraFisa };
  });
  const celalalt = ANI.find((a) => a !== dupaAn);
  lista.sort((a, b) => nr(b.vol[dupaAn]) - nr(a.vol[dupaAn]) || nr(b.vol[celalalt]) - nr(a.vol[celalalt]) || String(a.nume).localeCompare(String(b.nume), "ro"));
  const total = { vol: {}, termen: {} };
  for (const a of ANI) {
    total.vol[a] = Math.round(lista.reduce((s, x) => s + nr(x.vol[a]), 0) * 100) / 100;
    const s = lista.reduce((t, x) => t + nr(x.platit[a] && x.platit[a].suma), 0), sz = lista.reduce((t, x) => t + nr(x.platit[a] && x.platit[a].sumaZile), 0);
    total.termen[a] = s > 0.5 ? Math.round(sz / s) : null;
  }
  return { an: dupaAn, lista, total };
}

module.exports = { ANI, MAX_FISE, miscariDinFisa, termenDinFisa, calculeaza, porneste, stare, citesteCache, aduna, norm };
