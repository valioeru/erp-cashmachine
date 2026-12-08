"use strict";
// Bugetul pe luni: bugetat față de realizat, cash flow și sugestii.
//
// CEREREA LUI VALI, 08.12.2026: „Salvează în buget, în ERP, toate aceste
// calcule, în ceva submeniuri. Împarte la nivel de lună în două, bugetat și
// realizat, și în fiecare lună din anul următor completează realizatul și
// dă-mi variația, plus/minus, în procent și valoare absolută. Sub acest tabel
// dă-mi mereu sugestii cu ce trebuie făcut mai bine și ce crezi că am făcut
// deja bine."
//
// CUM. Bugetul lunii e cel scris în buget_valori (pe categorie sau pe
// subcont; regula e în modules/buget.js, `bugetLuna`). Realizatul lunii vine
// din balanțele încărcate la Rapoarte → Balanțe istorice (`realizatLunar`):
// când se încarcă balanța unei luni, luna aceea se completează singură. O
// lună fără balanță e necunoscută, nu zero.
//
// Sugestiile de sub tabel sunt REGULI aplicate pe cifre, nu păreri: ce a ieșit
// peste sau sub buget, cu cât, și ce înseamnă pentru restul anului. Pagina o
// spune, ca să nu fie luate drept altceva.
const db = require("./db");
const { esc, money } = require("./render");

const nr = (v) => Number(v) || 0;
const LUNI = ["ian", "feb", "mar", "apr", "mai", "iun", "iul", "aug", "sep", "oct", "nov", "dec"];
const LUNI_LUNG = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"];
const B = () => require("../modules/buget");
const rot = (v) => Math.round(nr(v) * 100) / 100;
const pctText = (v) => (v === null || !Number.isFinite(v) ? "—" : (v > 0 ? "+" : "") + (v * 100).toFixed(1).replace(".", ",") + "%");
const lei = (v) => money(v);
const leiPM = (v) => (v > 0 ? "+" : "") + money(v);

// Ce fel de linie e, după conturile ei. Hotărăște cum intră în cash flow și
// cum e judecată în sugestii. `tip` scris de om (variabil / fix) bate regula.
function natura(cat) {
  const c = cat.conturi || [];
  const toate = (re) => c.length > 0 && c.every((x) => re.test(x));
  if (cat.fel === "venit") {
    if (toate(/^71/)) return "stocuri"; // venit fără încasare
    if (toate(/^76/)) return "financiar";
    if (toate(/^758/)) return "active";
    return "vanzari";
  }
  if (toate(/^681/)) return "amortizare";
  if (toate(/^666/)) return "dobanzi";
  if (toate(/^69/)) return "impozit";
  if (toate(/^64/)) return "personal";
  if (toate(/^612/)) return "chirii";
  return "alte";
}
function tipImplicit(cat) {
  if (cat.fel === "venit") return "venit";
  const c = cat.conturi || [];
  return c.some((x) => /^(60|624|627|628|622|69)/.test(x)) ? "variabil" : "fix";
}

// Diferența față de buget. `bun`: true = în favoarea firmei, false = împotrivă.
function variatie(fel, bugetat, realizat) {
  if (realizat === null || realizat === undefined) return { abs: null, pct: null, bun: null };
  const abs = rot(realizat - bugetat);
  const pct = Math.abs(bugetat) > 0.005 ? abs / Math.abs(bugetat) : null;
  const bun = Math.abs(abs) < 0.005 ? null : fel === "cheltuiala" ? abs < 0 : abs > 0;
  return { abs, pct, bun };
}

// Tot tabloul anului: fiecare categorie cu bugetatul și realizatul celor 12 luni.
async function situatia(an) {
  const M = B();
  const cats = await M.categoriile(an);
  const tipuri = await db.prepare("SELECT id, tip FROM buget_categorii WHERE an = ?").all(an).catch(() => []);
  const tipDe = new Map(tipuri.map((t) => [Number(t.id), t.tip || ""]));
  const valori = await M.valorileBuget(an);
  const { peLuna, acoperite } = await M.realizatLunar(an);
  const linii = cats.map((c) => {
    const bug = [], real = [], sursa = [];
    for (let l = 1; l <= 12; l++) {
      const e = M.bugetLuna(c, l, valori);
      bug.push(rot(e.suma));
      sursa.push(e.din);
      real.push(acoperite[l - 1] ? rot(c.conturi.reduce((s, cont) => s + nr((peLuna.get(cont) || [])[l - 1]), 0)) : null);
    }
    const tip = c.fel === "venit" ? "venit" : ["variabil", "fix"].includes(tipDe.get(c.id)) ? tipDe.get(c.id) : tipImplicit(c);
    return { id: c.id, fel: c.fel, nume: c.nume, nota: c.nota || "", conturi: c.conturi, tip, natura: natura(c), bug, real, sursa, anual: rot(bug.reduce((a, b) => a + b, 0)) };
  });
  const suma = (fel, camp, i) => rot(linii.filter((x) => x.fel === fel).reduce((s, x) => s + nr(x[camp][i]), 0));
  const tot = { venit: { bug: [], real: [] }, cheltuiala: { bug: [], real: [] }, rezultat: { bug: [], real: [] } };
  for (let i = 0; i < 12; i++) {
    for (const fel of ["venit", "cheltuiala"]) {
      tot[fel].bug.push(suma(fel, "bug", i));
      tot[fel].real.push(acoperite[i] ? suma(fel, "real", i) : null);
    }
    tot.rezultat.bug.push(rot(tot.venit.bug[i] - tot.cheltuiala.bug[i]));
    tot.rezultat.real.push(acoperite[i] ? rot(tot.venit.real[i] - tot.cheltuiala.real[i]) : null);
  }
  const ultima = acoperite.lastIndexOf(true) + 1; // 0 = nicio lună cu balanță
  return { an, linii, tot, acoperite, ultimaLuna: ultima };
}

// Cumulat de la 1 ianuarie până la `luna`, doar pe lunile cu balanță.
function cumulat(x, luna, acoperite) {
  let b = 0, r = 0, are = false;
  for (let i = 0; i < luna; i++) {
    if (!acoperite[i]) continue;
    b += nr(x.bug[i]);
    r += nr(x.real[i]);
    are = true;
  }
  return { bug: rot(b), real: are ? rot(r) : null };
}

// ---- Ipotezele (cash flow și note) ---------------------------------------------
const IPOTEZE_IMPLICITE = { termen_clienti: "2", termen_furnizori: "2", numerar_initial: "0", rata_credite: "0", rata_leasing: "0", note: "" };
async function ipoteze(an) {
  const r = await db.prepare("SELECT cheie, valoare FROM buget_ipoteze WHERE an = ?").all(an).catch(() => []);
  const o = Object.assign({}, IPOTEZE_IMPLICITE);
  for (const x of r) o[x.cheie] = x.valoare == null ? "" : String(x.valoare);
  return o;
}
async function scrieIpoteza(an, cheie, valoare) {
  await db.prepare("DELETE FROM buget_ipoteze WHERE an = ? AND cheie = ?").run(an, cheie);
  await db.prepare("INSERT INTO buget_ipoteze (an, cheie, valoare) VALUES (?, ?, ?)").run(an, cheie, String(valoare == null ? "" : valoare));
}
const numarIp = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };

// Numerarul și ratele REALIZATE, din balanțele anului: soldul conturilor de
// bancă și casă la sfârșitul fiecărei luni și rulajul debitor al creditelor pe
// termen lung (162) și al leasingului (167) — adică ce s-a rambursat.
async function dinBalante(an) {
  const M = B();
  const { bune } = await M.snapshoturileAnului(an);
  const numerar = new Array(12).fill(null), rate = new Array(12).fill(null);
  let rateInainte = 0, lunaInainte = 0;
  for (const e of bune) {
    const luna = Number(String(e.pana).slice(5, 7));
    if (!luna) continue;
    const randuri = await db
      .prepare("SELECT cont, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c FROM balante_snapshot WHERE eticheta = ? AND (cont LIKE '512%' OR cont LIKE '531%' OR cont LIKE '162%' OR cont LIKE '167%')")
      .all(e.eticheta)
      .catch(() => []);
    const toate = await db.prepare("SELECT COUNT(*) AS n FROM balante_snapshot WHERE eticheta = ? AND (ts_d <> 0 OR ts_c <> 0)").get(e.eticheta).catch(() => null);
    const areTot = Boolean(toate && nr(toate.n));
    // Sinteticul care are și analitice s-ar număra de două ori.
    const frunze = randuri.filter((x) => !randuri.some((y) => y.cont !== x.cont && String(y.cont).startsWith(String(x.cont))));
    let cash = 0, rc = 0;
    for (const x of frunze) {
      if (/^(512|531)/.test(x.cont)) cash += nr(x.sf_d) - nr(x.sf_c);
      else rc += M.rulajul(x, areTot).d;
    }
    numerar[luna - 1] = rot(cash);
    rate[luna - 1] = rot(rc - rateInainte);
    for (let l = lunaInainte + 1; l < luna; l++) if (rate[l - 1] === null) rate[l - 1] = null;
    rateInainte = rc;
    lunaInainte = luna;
  }
  return { numerar, rate };
}

// Cash flow-ul bugetat, lună cu lună. Fără TVA.
//   – vânzările se încasează după `termen_clienti` luni; cheltuielile variabile
//     se plătesc după `termen_furnizori` luni; pentru primele luni, baza e
//     realizatul din noiembrie–decembrie al anului dinainte (o lună fără
//     balanță ia media lunilor cunoscute);
//   – variația stocurilor și amortizarea nu sunt bani, deci nu intră;
//   – restul se plătește în luna lui.
async function cashflow(an, sit) {
  const M = B();
  const ip = await ipoteze(an);
  const tc = Math.max(0, Math.min(3, Math.round(numarIp(ip.termen_clienti))));
  const tf = Math.max(0, Math.min(3, Math.round(numarIp(ip.termen_furnizori))));
  const eVanzare = (x) => x.fel === "venit" && (x.natura === "vanzari" || x.natura === "active");
  const eVariabil = (x) => x.fel === "cheltuiala" && x.tip === "variabil" && x.natura === "alte";
  const sumaBug = (f) => Array.from({ length: 12 }, (_, i) => rot(sit.linii.filter(f).reduce((s, x) => s + nr(x.bug[i]), 0)));
  // Anul dinainte, pe aceleași conturi: baza decalajelor.
  const inainte = await M.realizatLunar(an - 1);
  const dinAnterior = (f) => {
    const conturi = sit.linii.filter(f).flatMap((x) => x.conturi);
    const luni = Array.from({ length: 12 }, (_, i) => (inainte.acoperite[i] ? conturi.reduce((s, c) => s + nr((inainte.peLuna.get(c) || [])[i]), 0) : null));
    const stiute = luni.filter((v) => v !== null);
    const media = stiute.length ? stiute.reduce((a, b) => a + b, 0) / stiute.length : 0;
    return luni.map((v) => (v === null ? media : v));
  };
  const cuDecalaj = (bug, ant, t) => Array.from({ length: 12 }, (_, i) => rot(i - t >= 0 ? bug[i - t] : ant[12 + i - t]));
  const vanz = sumaBug(eVanzare), vari = sumaBug(eVariabil);
  const r = {
    // Baza din anul dinainte: doar vânzările obișnuite. Vânzările de active
    // de anul trecut nu se repetă și ar umfla estimarea lunilor fără balanță.
    incasari: cuDecalaj(vanz, dinAnterior((x) => x.fel === "venit" && x.natura === "vanzari"), tc),
    financiare: sumaBug((x) => x.fel === "venit" && x.natura === "financiar"),
    furnizori: cuDecalaj(vari, dinAnterior(eVariabil), tf).map((v) => -v),
    personal: sumaBug((x) => x.natura === "personal").map((v) => -v),
    chirii: sumaBug((x) => x.natura === "chirii").map((v) => -v),
    alteFixe: sumaBug((x) => x.fel === "cheltuiala" && x.tip !== "variabil" && x.natura === "alte").map((v) => -v),
    dobanzi: sumaBug((x) => x.natura === "dobanzi").map((v) => -v),
    impozit: sumaBug((x) => x.natura === "impozit").map((v) => -v),
    investitii: Array.from({ length: 12 }, (_, i) => -Math.abs(numarIp(ip["investitii_" + (i + 1)]))),
    rateCredite: new Array(12).fill(-Math.abs(numarIp(ip.rata_credite))),
    rateLeasing: new Array(12).fill(-Math.abs(numarIp(ip.rata_leasing))),
  };
  r.exploatare = Array.from({ length: 12 }, (_, i) => rot(r.incasari[i] + r.financiare[i] + r.furnizori[i] + r.personal[i] + r.chirii[i] + r.alteFixe[i] + r.dobanzi[i] + r.impozit[i]));
  r.net = Array.from({ length: 12 }, (_, i) => rot(r.exploatare[i] + r.investitii[i] + r.rateCredite[i] + r.rateLeasing[i]));
  r.inceput = []; r.sfarsit = [];
  let sold = numarIp(ip.numerar_initial);
  for (let i = 0; i < 12; i++) { r.inceput.push(rot(sold)); sold += r.net[i]; r.sfarsit.push(rot(sold)); }
  r.amortizare = sumaBug((x) => x.natura === "amortizare");
  r.stocuri = sumaBug((x) => x.natura === "stocuri");
  return { ip, tc, tf, randuri: r, realizat: await dinBalante(an) };
}

// Indicele de sezonalitate al anului dinainte: veniturile fără vânzările de
// active și fără variația stocurilor... adică exact pe ce s-a împărțit bugetul.
async function sezonalitate(an, sit) {
  const M = B();
  const inainte = await M.realizatLunar(an - 1);
  const conturi = sit.linii.filter((x) => x.fel === "venit" && x.natura !== "active").flatMap((x) => x.conturi);
  const luni = Array.from({ length: 12 }, (_, i) => (inainte.acoperite[i] ? rot(conturi.reduce((s, c) => s + nr((inainte.peLuna.get(c) || [])[i]), 0)) : null));
  const stiute = luni.filter((v) => v !== null);
  if (!stiute.length) return null;
  const media = stiute.reduce((a, b) => a + b, 0) / stiute.length;
  const pline = luni.map((v) => (v === null ? media : v));
  const total = pline.reduce((a, b) => a + b, 0);
  return { an: an - 1, luni, estimate: luni.map((v) => v === null), pline, indice: pline.map((v) => (total ? v / total : 1 / 12)) };
}

// ---- Sugestiile ------------------------------------------------------------------
// Întoarce { bine: [..], deFacut: [..], pe: "realizat" | "plan" }.
function sugestii(sit, luna, cf) {
  const bine = [], deFacut = [];
  const i = luna - 1;
  const areReal = luna >= 1 && sit.acoperite[i];
  const numeLuna = LUNI_LUNG[i] || "";
  const prag = (v, b) => Math.abs(v) >= 1000 && (Math.abs(b) < 0.005 || Math.abs(v / b) >= 0.05);
  if (areReal) {
    const T = sit.tot;
    const vV = variatie("venit", T.venit.bug[i], T.venit.real[i]);
    const vC = variatie("cheltuiala", T.cheltuiala.bug[i], T.cheltuiala.real[i]);
    const vR = variatie("venit", T.rezultat.bug[i], T.rezultat.real[i]);
    (vV.abs >= 0 ? bine : deFacut).push(`Veniturile din ${numeLuna}: ${lei(T.venit.real[i])} față de ${lei(T.venit.bug[i])} bugetat (${leiPM(vV.abs)}, ${pctText(vV.pct)}).`);
    (vR.abs >= 0 ? bine : deFacut).push(`Rezultatul lunii: ${lei(T.rezultat.real[i])} față de ${lei(T.rezultat.bug[i])} bugetat (${leiPM(vR.abs)}).`);
    if (vC.abs <= 0) bine.push(`Cheltuielile lunii sunt sub buget cu ${lei(-vC.abs)} (${pctText(vC.pct)}).`);
    // Pe linii: cele mai mari abateri, în fiecare sens.
    const abateri = sit.linii.map((x) => ({ x, v: variatie(x.fel, x.bug[i], x.real[i]) })).filter((a) => a.v.abs !== null && prag(a.v.abs, a.x.bug[i]));
    const bune = abateri.filter((a) => a.v.bun === true).sort((a, b) => Math.abs(b.v.abs) - Math.abs(a.v.abs)).slice(0, 4);
    const rele = abateri.filter((a) => a.v.bun === false).sort((a, b) => Math.abs(b.v.abs) - Math.abs(a.v.abs)).slice(0, 6);
    for (const a of bune) {
      bine.push(a.x.fel === "venit"
        ? `${a.x.nume}: peste buget cu ${lei(a.v.abs)} (${pctText(a.v.pct)}).`
        : `${a.x.nume}: sub buget cu ${lei(-a.v.abs)} (${pctText(a.v.pct)}).`);
    }
    for (const a of rele) {
      if (a.x.fel === "venit") deFacut.push(`${a.x.nume}: sub buget cu ${lei(-a.v.abs)} (${pctText(a.v.pct)}). De văzut care clienți sau produse au lipsit față de plan.`);
      else if (a.x.natura === "active" || Math.abs(a.x.bug[i]) < 0.005) deFacut.push(`${a.x.nume}: ${lei(a.x.real[i])} cheltuiți, fără nimic bugetat. Dacă se repetă, linia trebuie pusă în buget.`);
      else if (a.x.tip === "fix") deFacut.push(`${a.x.nume} (cheltuială fixă): peste buget cu ${lei(a.v.abs)} (${pctText(a.v.pct)}). Nu scade singură când scad vânzările — de verificat ce s-a adăugat.`);
      else deFacut.push(`${a.x.nume}: peste buget cu ${lei(a.v.abs)} (${pctText(a.v.pct)}).`);
    }
    // Cheltuielile variabile față de venituri: proporția bugetată față de cea realizată.
    const venB = T.venit.bug[i], venR = T.venit.real[i];
    const varB = sit.linii.filter((x) => x.tip === "variabil").reduce((s, x) => s + nr(x.bug[i]), 0);
    const varR = sit.linii.filter((x) => x.tip === "variabil").reduce((s, x) => s + nr(x.real[i]), 0);
    if (venB > 0 && venR > 0) {
      const pB = varB / venB, pR = varR / venR;
      const dif = pR - pB;
      const t = `Cheltuielile variabile au fost ${(pR * 100).toFixed(1).replace(".", ",")}% din venituri, față de ${(pB * 100).toFixed(1).replace(".", ",")}% în buget`;
      if (dif > 0.01) deFacut.push(`${t}: la veniturile lunii, diferența înseamnă ${lei(dif * venR)} cost în plus. De verificat prețurile de achiziție, deșeul și prețurile de vânzare.`);
      else if (dif < -0.01) bine.push(`${t}: ${lei(-dif * venR)} păstrați în marjă.`);
    }
    // De la începutul anului și ce rămâne de recuperat.
    const cR = cumulat({ bug: T.rezultat.bug, real: T.rezultat.real }, luna, sit.acoperite);
    if (cR.real !== null && luna > 1) {
      const gol = rot(cR.real - cR.bug);
      if (gol >= 0) bine.push(`De la începutul anului, rezultatul e peste buget cu ${lei(gol)} (${lei(cR.real)} față de ${lei(cR.bug)}).`);
      else {
        const ramase = 12 - luna;
        deFacut.push(`De la începutul anului, rezultatul e sub buget cu ${lei(-gol)}${ramase ? `. Ca anul să iasă pe buget, fiecare dintre cele ${ramase} luni rămase trebuie să aducă în medie ${lei(-gol / ramase)} peste planul ei` : ""}.`);
      }
    }
    if (cf && cf.realizat.numerar[i] !== null && cf.realizat.numerar[i] !== undefined) {
      const dn = rot(cf.realizat.numerar[i] - cf.randuri.sfarsit[i]);
      (dn >= 0 ? bine : deFacut).push(`Numerar la sfârșitul lunii: ${lei(cf.realizat.numerar[i])} față de ${lei(cf.randuri.sfarsit[i])} în cash flow-ul bugetat (${leiPM(dn)}).`);
    }
    return { bine, deFacut, pe: "realizat" };
  }
  // Încă nu e nicio lună cu balanță: se judecă planul, nu execuția.
  const T = sit.tot;
  const venAn = T.venit.bug.reduce((a, b) => a + b, 0), chAn = T.cheltuiala.bug.reduce((a, b) => a + b, 0);
  const rezAn = venAn - chAn;
  if (venAn > 0) {
    const sezonier = new Set(T.venit.bug.map((v) => Math.round(v))).size > 1;
    if (sezonier) bine.push("Bugetul e împărțit pe luni după sezon, nu egal pe 12: fiecare lună are ținta ei, deci abaterile se văd din prima lună.");
    else deFacut.push("Bugetul e împărțit egal pe 12 luni. Lunile slabe vor părea sub plan și cele tari peste, fără să spună nimic — împarte-l după sezon (Ipoteze).");
    bine.push(`Rezultatul bugetat pe an e ${lei(rezAn)}, adică ${((rezAn / venAn) * 100).toFixed(1).replace(".", ",")}% din venituri.`);
    const slabe = T.rezultat.bug.map((v, k) => ({ k, v, m: T.venit.bug[k] ? v / T.venit.bug[k] : 0 })).filter((x) => x.v < 0 || x.m < 0.03);
    if (slabe.length) deFacut.push(`Luni cu rezultat bugetat negativ sau sub 3% din venituri: ${slabe.map((x) => `${LUNI[x.k]} (${lei(x.v)})`).join(", ")}. În ele, orice abatere duce pe pierdere — acolo trebuie ținute cheltuielile fixe.`);
    const top3 = T.venit.bug.map((v, k) => ({ k, v })).sort((a, b) => b.v - a.v).slice(0, 3);
    const parte = top3.reduce((s, x) => s + x.v, 0) / venAn;
    if (parte > 0.35) deFacut.push(`${(parte * 100).toFixed(0)}% din veniturile anului sunt așteptate în trei luni (${top3.map((x) => LUNI[x.k]).join(", ")}). Dacă ele ies slab, anul nu mai are de unde recupera: stocul, oamenii și finanțarea pentru ele se pregătesc din vară.`);
    const varAn = sit.linii.filter((x) => x.tip === "variabil").reduce((s, x) => s + x.anual, 0);
    const fixAn = chAn - varAn;
    deFacut.push(`Cheltuielile variabile sunt bugetate la ${((varAn / venAn) * 100).toFixed(1).replace(".", ",")}% din venituri, iar cele fixe la ${lei(fixAn / 12)} pe lună în medie. Proporția variabilelor e cifra de urmărit lună de lună: un punct procentual în plus înseamnă ${lei(venAn / 100)} pe an.`);
    const pers = sit.linii.filter((x) => x.natura === "personal");
    if (pers.length) {
      const p1 = pers.reduce((s, x) => s + x.bug[0], 0), p12 = pers.reduce((s, x) => s + x.bug[11], 0);
      if (p1 > 0 && p12 / p1 > 1.05) deFacut.push(`Salariile și contribuțiile cresc în buget de la ${lei(p1)} în ianuarie la ${lei(p12)} în decembrie (${pctText(p12 / p1 - 1)}). Creșterea e bugetată; de urmărit ca vânzările pe om să crească la fel.`);
    }
  } else {
    deFacut.push("Bugetul anului nu are încă venituri scrise.");
  }
  if (cf) {
    const neg = cf.randuri.sfarsit.map((v, k) => ({ k, v })).filter((x) => x.v < 0);
    if (neg.length) {
      const minim = neg.reduce((a, b) => (b.v < a.v ? b : a));
      deFacut.push(`În cash flow-ul bugetat, numerarul e negativ în ${neg.length} ${neg.length === 1 ? "lună" : "luni"} (${neg.map((x) => LUNI[x.k]).join(", ")}), cu minimul în ${LUNI_LUNG[minim.k]}: ${lei(minim.v)}. Atât trebuie să fie disponibil pe linia de credit sau din factoring.`);
    } else if (cf.randuri.sfarsit.some((v) => v !== 0)) {
      bine.push("În cash flow-ul bugetat, numerarul rămâne pozitiv în toate lunile.");
    }
  }
  deFacut.push("Încă nu e nicio lună cu balanță încărcată pe anul ăsta. După ce se încarcă balanța lunii (Rapoarte → Balanțe istorice), realizatul și sugestiile pe execuție apar aici singure.");
  return { bine, deFacut, pe: "plan" };
}

function sugestiiHtml(s) {
  const lista = (a, gol) => (a.length ? `<ul style="margin:6px 0 0;padding-left:20px;line-height:1.6">${a.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : `<p style="margin:6px 0 0;color:var(--text-muted)">${gol}</p>`);
  return `<div data-sugestii="${s.pe}" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:14px;margin-top:16px">
    <div style="border:1px solid var(--border);border-left:4px solid var(--success);border-radius:10px;padding:12px 14px" data-bine>
      <h3 style="margin:0;font-size:16px">Ce merge bine</h3>${lista(s.bine, "Nimic de remarcat pe cifrele de acum.")}</div>
    <div style="border:1px solid var(--border);border-left:4px solid var(--warn);border-radius:10px;padding:12px 14px" data-de-facut>
      <h3 style="margin:0;font-size:16px">Ce trebuie făcut mai bine</h3>${lista(s.deFacut, "Nicio abatere peste prag.")}</div>
  </div>
  <p style="font-size:12px;color:var(--text-muted);margin:8px 0 0">Sugestiile sunt scoase automat din cifre${s.pe === "plan" ? " — deocamdată din buget, fiindcă anul n-are încă luni cu balanță" : ": abaterile de peste 5% și 1.000 lei față de buget"}. Nu țin loc de analiza cu contabila.</p>`;
}

function subnav(an, activ) {
  const l = [[`/buget/${an}`, "Pe categorii"], [`/buget/${an}/luni`, "Pe luni: bugetat și realizat"], [`/buget/${an}/cashflow`, "Cash flow"], [`/buget/${an}/ipoteze`, "Ipoteze"]];
  return `<div class="subnav" data-subnav-buget>${l.map(([h, t]) => `<a href="${h}" class="subnav-link${activ === h ? " activ" : ""}">${t}</a>`).join("")}</div>`;
}

module.exports = { situatia, cumulat, variatie, sugestii, sugestiiHtml, cashflow, sezonalitate, ipoteze, scrieIpoteza, dinBalante, natura, tipImplicit, subnav, pctText, numarIp, LUNI, LUNI_LUNG, IPOTEZE_IMPLICITE };
