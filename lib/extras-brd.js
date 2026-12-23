"use strict";
// EXTRASUL DE CONT BRD, DIN PDF (Vali, 15.12.2026: „fă să meargă și PDF la BRD, doar așa pot exporta").
//
// BRD@ffice dă extrasul numai ca PDF („Extras de cont", tipărit din aplicație). Fișierul ăsta îl citește cu
// lib/pdf-text.js și scoate antetul (titular, cont, valută, perioadă, solduri, suma debitelor și a creditelor) și
// fiecare tranzacție: data, tipul, detaliile, partenerul, CUI-ul, contul lui, referințele și suma cu semn.
//
// CUM ARATĂ UN RÂND ÎN PDF. Coloanele stau la poziții fixe: Nr. · Data înregistrării / Data valutei · Detalii ·
// Beneficiar / Plătitor (sub el CUI/CNP și IBAN) · Referință client / bancă · Suma. O tranzacție ține 3–5 rânduri
// și începe cu numărul ei („12."). Minusul sumelor e scris cu „cratimă moale" (U+00AD), nu cu „-". Detaliile sunt
// rupte la 27 de caractere, chiar în mijlocul cuvântului, deci rândurile pline se lipesc fără spațiu.
//
// NU SE GHICEȘTE. După citire, suma plăților trebuie să dea „Suma debite", suma încasărilor „Suma credite", iar
// soldul inițial plus mișcările, soldul final. Dacă nu se potrivesc la ban, extrasul NU se importă: un rând sărit
// sau o sumă citită greșit ar strica reconcilierea fără niciun semn.
//
// CNP-urile persoanelor fizice (13 cifre, pe rândul „CUI/CNP") nu se păstrează.
const PDF = require("./pdf-text");

class ExtrasNecitit extends Error {}

const curat = (s) => String(s == null ? "" : s).replace(/­/g, "-").replace(/\s+/g, " ").trim();
const eData = (s) => /^\d{2}\.\d{2}\.\d{4}$/.test(s);
const iso = (s) => (eData(s) ? `${s.slice(6)}-${s.slice(3, 5)}-${s.slice(0, 2)}` : "");
const eIban = (s) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s);
// „-45.500,00" / „1.139,82" -> număr. Altceva -> null.
function suma(s) {
  const t = curat(s).replace(/\s/g, "");
  if (!/^-?\d{1,3}(\.\d{3})*,\d{2}$/.test(t) && !/^-?\d+,\d{2}$/.test(t)) return null;
  return Math.round(parseFloat(t.replace(/\./g, "").replace(",", ".")) * 100) / 100;
}

// BRD@ffice pus pe engleză tipărește același extras cu etichetele traduse („Statement", „Booking Date", „Amount";
// Vali, 23.12.2026: „extrase noi de la BRD, nu le pot urca"). Așezarea e aceeași, deci etichetele se aduc la cele
// românești și restul citirii rămâne unul singur.
const EN = {
  "Statement": "Extras de cont", "Date from": "De la data de", "Date to": "Pana la data de", "Account Holder": "Detinator cont", "Account Number": "Numar cont",
  "Currency": "Valuta", "Opening Balance": "Sold initial", "Closing Balance": "Sold final", "Total Debit": "Suma debite", "Total Credit": "Suma credite",
  "No.": "Nr.", "Booking Date": "Data inregistrarii", "Value Date": "Data valutei", "Details": "Detalii", "Beneficiary / Ordering Party": "Beneficiar / Platitor",
  "Customer Reference": "Referinta client", "Bank Reference": "Referinta banca", "Amount": "Suma",
};
const eEngleza = (pagini) => { const t = (pagini[0] ? pagini[0].bucati : []).map((b) => curat(b.s)); return t.includes("Statement") && t.includes("Beneficiary / Ordering Party") && t.includes("Bank Reference"); };
// Doar etichetele din antet și din capul de tabel, adică celulele care sunt întocmai eticheta; textul tranzacțiilor rămâne neatins.
function inRomana(pagini) {
  if (!eEngleza(pagini)) return pagini;
  return pagini.map((p) => Object.assign({}, p, { bucati: p.bucati.map((b) => { const c = curat(b.s); return Object.prototype.hasOwnProperty.call(EN, c) ? Object.assign({}, b, { s: EN[c] }) : b; }) }));
}

const ANTET = new Set(["Nr.", "Data inregistrarii", "Detalii", "Beneficiar / Platitor", "Referinta client", "Suma", "Data valutei", "CUI / CNP", "Referinta banca", "IBAN"]);
const SUBSOL = /^(Acest extras de cont este valabil|Tiparit in data de|Pagina \d+$|This statement is valid without signature|Printed on \d|Page \d+$)/;

// E un extras BRD? (după cum arată, nu după nume)
function eExtrasBrd(pagini) {
  const t = (pagini[0] ? pagini[0].bucati : []).map((b) => curat(b.s));
  return t.includes("Extras de cont") && t.includes("Beneficiar / Platitor") && t.includes("Referinta banca");
}

function citeste(buf) {
  let pagini;
  try { pagini = PDF.pagini(buf); } catch (e) { throw new ExtrasNecitit(e instanceof PDF.PdfNecitit ? e.message : "PDF-ul nu s-a putut citi: " + e.message); }
  return dinPagini(pagini);
}

// Paginile deja citite (bucăți de text cu poziție) -> extrasul. Despărțit de citirea PDF-ului ca să se poată verifica.
function dinPagini(paginiCitite) {
  const pagini = inRomana(paginiCitite || []);
  if (!pagini.length || !pagini.some((p) => p.bucati.length)) throw new ExtrasNecitit("PDF-ul n-are text (pare scanat). Exportă extrasul din BRD@ffice, nu o poză a lui.");
  if (!eExtrasBrd(pagini)) throw new ExtrasNecitit("PDF-ul nu e un extras de cont BRD („Extras de cont” din BRD@ffice). Alte bănci și alte rapoarte BRD (factoring, registru de facturi) nu se citesc aici.");

  const randuri = [];
  for (const p of pagini) for (const r of PDF.randuri(p)) randuri.push({ pagina: p.nr, y: r.y, celule: r.celule.map((c) => ({ x: c.x, s: curat(c.s) })).filter((c) => c.s) });

  // Antetul: eticheta e în stânga, valoarea pe același rând, următoarea celulă.
  const dupa = (eticheta) => {
    for (const r of randuri) {
      const i = r.celule.findIndex((c) => c.s === eticheta);
      if (i >= 0 && r.celule[i + 1]) return r.celule[i + 1].s;
    }
    return "";
  };
  const subEticheta = (eticheta) => {
    for (let k = 0; k < randuri.length - 1; k++) {
      const c = randuri[k].celule.find((x) => x.s === eticheta);
      if (!c) continue;
      // Valoarea e sub etichetă, dar nu mereu aliniată cu ea (pe extrasul în engleză valuta stă cu 15 puncte mai la dreapta): cea mai apropiată celulă.
      const jos = randuri[k + 1].celule.slice().sort((a, b) => Math.abs(a.x - c.x) - Math.abs(b.x - c.x))[0];
      if (jos && Math.abs(jos.x - c.x) < 40) return jos.s;
    }
    return "";
  };
  const antet = {
    titular: subEticheta("Detinator cont"), cont: subEticheta("Numar cont").replace(/\s/g, ""), valuta: subEticheta("Valuta"),
    de: iso(dupa("De la data de")), la: iso(dupa("Pana la data de")),
    sold_initial: suma(dupa("Sold initial")), sold_final: suma(dupa("Sold final")), suma_debite: suma(dupa("Suma debite")), suma_credite: suma(dupa("Suma credite")),
  };
  if (!antet.de || !antet.la || antet.sold_initial == null || antet.sold_final == null || antet.suma_debite == null || antet.suma_credite == null) throw new ExtrasNecitit("N-am găsit antetul extrasului (perioada, soldurile, suma debitelor și a creditelor).");

  // Coloanele, de pe rândul de titluri.
  const titluri = randuri.find((r) => r.celule.some((c) => c.s === "Nr.") && r.celule.some((c) => c.s === "Beneficiar / Platitor") && r.celule.some((c) => c.s === "Suma"));
  if (!titluri) throw new ExtrasNecitit("N-am găsit capul de tabel al tranzacțiilor.");
  const xCol = (t) => titluri.celule.find((c) => c.s === t).x;
  const col = { nr: xCol("Nr."), data: xCol("Data inregistrarii"), det: xCol("Detalii"), ben: xCol("Beneficiar / Platitor"), ref: xCol("Referinta client") };
  const coloana = (x) => (x < col.data - 5 ? "nr" : x < col.det - 5 ? "data" : x < col.ben - 5 ? "det" : x < col.ref - 5 ? "ben" : x < col.ref + 55 ? "ref" : "suma");

  const tranzactii = [];
  let t = null;
  const inchide = () => {
    if (!t) return;
    const det = t.det;
    let detalii = "";
    for (let k = 1; k < det.length; k++) detalii += (k > 1 && det[k - 1].length < 27 ? " " : "") + det[k];
    let nume = [], cui = "", iban = "";
    for (const b of t.ben) {
      const m = /^CUI\/CNP\s*(\S*)$/.exec(b);
      if (m) { const cifre = m[1].replace(/\D/g, ""); cui = cifre.length === 13 ? "" : m[1].replace(/^RO/i, "").trim(); continue; } // CNP-ul nu se păstrează
      if (b === "/") continue;
      if (eIban(b.replace(/\s/g, ""))) { iban = b.replace(/\s/g, ""); continue; }
      nume.push(b);
    }
    tranzactii.push({ nr: t.nr, data: iso(t.date[0] || ""), data_valuta: iso(t.date[1] || t.date[0] || ""), tip: det[0] || "", detalii: detalii.trim(), partener: nume.join(" ").trim(), cui, iban, ref_client: t.ref[0] || "", ref_banca: t.ref[1] || "", suma: t.suma });
    t = null;
  };
  // Fiecare pagină își repetă antetul (titlul, perioada, titularul, contul). Până la capul de tabel al paginii nimic
  // nu ține de tranzacții: altfel perioada și „Numar cont" intrau în ultima tranzacție a paginii dinainte și îi
  // schimbau descrierea, partenerul și contul (23.12.2026).
  let inTabel = false, paginaCurenta = null;
  for (const r of randuri) {
    if (r.pagina !== paginaCurenta) { paginaCurenta = r.pagina; inTabel = false; }
    if (r.celule.some((c) => SUBSOL.test(c.s))) continue;
    if (r.celule.every((c) => ANTET.has(c.s))) { inTabel = true; continue; }
    if (!inTabel) continue;
    const prima = r.celule[0];
    if (prima && coloana(prima.x) === "nr" && /^\d+\.$/.test(prima.s)) {
      inchide();
      t = { nr: Number(prima.s.slice(0, -1)), date: [], det: [], ben: [], ref: [], suma: null };
    }
    if (!t) continue;
    for (const c of r.celule) {
      const k = coloana(c.x);
      if (k === "nr") continue;
      if (k === "data") { if (eData(c.s)) t.date.push(c.s); continue; }
      if (k === "det") { t.det.push(c.s); continue; }
      if (k === "ben") { t.ben.push(c.s); continue; }
      if (k === "ref") { t.ref.push(c.s); continue; }
      const v = suma(c.s);
      if (v != null && t.suma == null) t.suma = v;
    }
  }
  inchide();

  // Verificările: nimic sărit, nimic citit pe jumătate.
  const probleme = [];
  const fara = tranzactii.filter((x) => x.suma == null || !x.data);
  if (fara.length) probleme.push(`${fara.length} tranzacții fără sumă sau fără dată (nr. ${fara.slice(0, 5).map((x) => x.nr).join(", ")})`);
  const numere = tranzactii.map((x) => x.nr);
  const lipsa = [];
  for (let k = 1; k <= Math.max(0, ...numere); k++) if (!numere.includes(k)) lipsa.push(k);
  if (lipsa.length) probleme.push(`lipsesc tranzacțiile cu nr. ${lipsa.slice(0, 8).join(", ")}`);
  const rot = (v) => Math.round(v * 100) / 100;
  const debite = rot(tranzactii.reduce((s, x) => s + (x.suma < 0 ? x.suma : 0), 0));
  const credite = rot(tranzactii.reduce((s, x) => s + (x.suma > 0 ? x.suma : 0), 0));
  if (Math.abs(debite - antet.suma_debite) > 0.005) probleme.push(`plățile citite dau ${debite}, extrasul spune ${antet.suma_debite}`);
  if (Math.abs(credite - antet.suma_credite) > 0.005) probleme.push(`încasările citite dau ${credite}, extrasul spune ${antet.suma_credite}`);
  if (Math.abs(rot(antet.sold_initial + debite + credite) - antet.sold_final) > 0.005) probleme.push(`sold inițial + mișcări = ${rot(antet.sold_initial + debite + credite)}, extrasul spune sold final ${antet.sold_final}`);
  if (probleme.length) throw new ExtrasNecitit("Extrasul BRD nu se verifică la ban, deci nu s-a importat nimic: " + probleme.join("; ") + ".");

  return Object.assign({ banca: "BRD", pagini: pagini.length, tranzactii, debite, credite, limba: pagini === paginiCitite ? "ro" : "en" }, antet);
}

// Extrasul, în forma pe care o așteaptă importul de bancă: cap de tabel + un rând pe tranzacție.
function caRanduri(extras) {
  const out = [["Data", "Descriere", "Suma", "Referinta"]];
  for (const t of extras.tranzactii) {
    const ref = [t.ref_client, t.ref_banca].filter(Boolean).join("/");
    const descriere = [t.tip, t.detalii].filter(Boolean).join(" ") + (t.partener ? " — " + t.partener : "") + (t.cui ? ` (CUI ${t.cui})` : "") + (ref ? ` [${ref}]` : "");
    out.push([t.data, descriere, t.suma.toFixed(2), ref]);
  }
  return out;
}

module.exports = { citeste, dinPagini, caRanduri, suma, ExtrasNecitit };
