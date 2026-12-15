"use strict";
// EXTRASUL DE CONT BCR, DIN CSV (Vali, 15.12.2026: „trei conturi RON, USD și EUR de la BCR, fă formatul de extrase și pentru asta").
//
// George Business dă extrasul ca CSV cu antet în engleză („Issuing date of the statement, …"). Fiecare rând e o
// tranzacție și repetă datele extrasului: perioada, valuta, contul, titularul. Soldurile vin pe zile: primul rând
// al zilei poartă soldul de deschidere, iar unul din rândurile zilei soldul final și totalurile zilei.
//
// CE SE VERIFICĂ, la ban, înainte să intre ceva: soldul de deschidere al primei zile + încasările − plățile trebuie
// să dea soldul final al ultimei zile. Dacă nu iese, nu se importă nimic — un extras citit pe jumătate e mai rău
// decât unul necitit.
//
// Un extras fără nicio mișcare (conturile de USD și EUR fără rulaj) are un singur rând, numai cu soldul disponibil,
// fără cont și fără perioadă: nu e nimic de importat din el și o spunem pe față.
//
// Întoarce aceeași formă ca lib/extras-brd.js, ca importul din Bancă să nu știe de la ce bancă e fișierul.
// CNP-urile (cod fiscal de 13 cifre) nu se păstrează.

class ExtrasNecitit extends Error {}

const ANTET = "issuing date of the statement";

function eBcr(buf) {
  return Buffer.from(buf).subarray(0, 200).toString("utf8").replace(/^﻿/, "").trim().toLowerCase().startsWith(ANTET);
}

// CSV cu ghilimele (câmpurile cu virgulă sunt între ghilimele, ghilimeaua din text e dublată).
function csv(text) {
  const randuri = [];
  let rand = [];
  let camp = "";
  let inGhil = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inGhil) {
      if (c === '"') {
        if (text[i + 1] === '"') { camp += '"'; i++; } else inGhil = false;
      } else camp += c;
    } else if (c === '"') inGhil = true;
    else if (c === ",") { rand.push(camp); camp = ""; }
    else if (c === "\n") { rand.push(camp); randuri.push(rand); rand = []; camp = ""; }
    else if (c !== "\r") camp += c;
  }
  if (camp !== "" || rand.length) { rand.push(camp); randuri.push(rand); }
  return randuri;
}

// „7,437.51" -> 7437.51 (mii cu virgulă, zecimale cu punct — invers față de BRD).
function suma(s) {
  const t = String(s == null ? "" : s).trim();
  if (!t) return null;
  if (!/^-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t.replace(/,/g, ""));
}
const bani = (n) => Math.round(Number(n) * 100) / 100;
const iso = (d) => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(d || "").trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
const curat = (s) => String(s || "").replace(/\s+/g, " ").trim();

// Felul operațiunii, din începutul detaliilor.
function tipul(detalii, eCredit) {
  const d = detalii;
  if (/^(Comision|Taxa|Incasare Comision)\b/i.test(d) || /\bcom (CR|DR) pentru tranzactia\b/i.test(d)) return "Comision";
  if (/Tranzactie comerciant/i.test(d)) return "Card";
  if (/Retragere numerar|ATM/i.test(d) && !/Platitor:/i.test(d)) return "Numerar";
  if (/Dobanda/i.test(d)) return "Dobanda";
  return eCredit ? "Incasare" : "Plata";
}

// Partenerul: la plată beneficiarul, la încasare plătitorul. Din „-Platitor: NUME; IBAN; CODFISC n; BANCA-Beneficiar: NUME; IBAN-Detalii: text".
function partenerul(detalii, eCredit) {
  const rez = { partener: "", cui: "", iban: "", explicatie: "" };
  const det = /-Detalii:\s*(.*)$/i.exec(detalii);
  if (det) rez.explicatie = curat(det[1]);
  const bucata = (eticheta) => {
    const m = new RegExp(eticheta + ":\\s*(.*?)(?=-Beneficiar:|-Platitor:|-Detalii:|$)", "i").exec(detalii);
    if (!m) return null;
    const parti = m[1].split(";").map(curat).filter(Boolean);
    const o = { nume: parti[0] || "", iban: "", cui: "" };
    for (const p of parti.slice(1)) {
      if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(p.replace(/\s/g, ""))) o.iban = p.replace(/\s/g, "");
      const c = /^CODFISC\s*(?:RO)?\s*(\d+)/i.exec(p);
      if (c && c[1].length !== 13) o.cui = c[1];
    }
    return o;
  };
  const p = bucata(eCredit ? "Platitor" : "Beneficiar");
  if (p) { rez.partener = p.nume; rez.cui = p.cui; rez.iban = p.iban; return rez; }
  const loc = /Locatie:\s*\S+\s+[A-Z]{2}\s+(.*?)\.\s*Data_Ora/i.exec(detalii);
  if (loc) rez.partener = curat(loc[1]);
  return rez;
}

function citeste(buf) {
  if (!eBcr(buf)) throw new ExtrasNecitit("Fișierul nu e un extras BCR (CSV-ul din George Business).");
  const randuri = csv(Buffer.from(buf).toString("utf8").replace(/^﻿/, "")).filter((r) => r.some((c) => String(c).trim() !== ""));
  const cap = randuri[0].map((c) => curat(c).toLowerCase());
  const col = (nume) => cap.findIndex((c) => c.startsWith(nume));
  const C = {
    de: col("starting date"), la: col("end date"), valuta: col("currency"), cont: col("statement issued for account"), titular: col("account owner"),
    deschidere: col("first opening"), data: col("transaction completion date"), detalii: col("transaction's details"), ref: col("operation's reference"),
    debit: col("debit (amount)"), credit: col("credit (amount)"), final: col("final accounting balance"),
  };
  for (const [k, v] of Object.entries(C)) if (v < 0) throw new ExtrasNecitit(`Extrasul BCR n-are coloana așteptată (${k}); banca a schimbat formatul.`);

  const miscari = randuri.slice(1).filter((r) => curat(r[C.cont]) && iso(r[C.data]));
  if (!miscari.length) return { banca: "BCR", gol: true, tranzactii: [] };

  const prim = miscari[0];
  const antet = { titular: curat(prim[C.titular]), cont: curat(prim[C.cont]).replace(/\s/g, ""), valuta: curat(prim[C.valuta]), de: iso(prim[C.de]), la: iso(prim[C.la]) };
  if (miscari.some((r) => curat(r[C.cont]).replace(/\s/g, "") !== antet.cont)) throw new ExtrasNecitit("Extrasul BCR are rânduri din mai multe conturi; exportă câte un fișier pe cont.");

  const tranzactii = [];
  let soldInitial = null;
  let soldFinal = null;
  let debite = 0;
  let credite = 0;
  miscari.forEach((r, i) => {
    const d = suma(r[C.debit]) || 0;
    const c = suma(r[C.credit]) || 0;
    const desch = suma(r[C.deschidere]);
    const fin = suma(r[C.final]);
    if (soldInitial === null && desch) soldInitial = desch;
    if (fin) soldFinal = fin;
    if (!d && !c) return;
    debite = bani(debite + d);
    credite = bani(credite + c);
    const detalii = curat(r[C.detalii]);
    const eCredit = c > 0;
    const p = partenerul(detalii, eCredit);
    tranzactii.push({
      nr: i + 1, data: iso(r[C.data]), data_valuta: iso(r[C.data]), tip: tipul(detalii, eCredit), detalii: (p.explicatie || detalii).replace(/\b[1-9]\d{12}\b/g, "").replace(/\s+/g, " ").trim().slice(0, 300),
      partener: p.partener, cui: p.cui, iban: p.iban, ref_client: "", ref_banca: curat(r[C.ref]).split(" ")[0] || "", suma: bani(c - d),
    });
  });
  if (soldInitial === null) soldInitial = 0;
  if (soldFinal === null) throw new ExtrasNecitit("Extrasul BCR n-are sold final; nu se poate verifica, deci nu s-a importat nimic.");
  const socotit = bani(soldInitial + credite - debite);
  if (Math.abs(socotit - soldFinal) > 0.005)
    throw new ExtrasNecitit(`Extrasul BCR nu se verifică la ban, deci nu s-a importat nimic: sold inițial ${soldInitial} + încasări ${credite} − plăți ${debite} = ${socotit}, dar soldul final din extras e ${soldFinal}.`);

  return Object.assign({ banca: "BCR", pagini: 1, tranzactii, debite: -debite, credite, sold_initial: soldInitial, sold_final: soldFinal, suma_debite: -debite, suma_credite: credite }, antet);
}

// Forma pentru import: aceeași ca la BRD. Două mișcări la fel în aceeași zi (aceeași sumă, același text) primesc
// un număr de ordine, ca importul să nu o ia pe a doua drept dublură a primei.
function caRanduri(extras) {
  const vazute = new Map();
  const out = [["Data", "Descriere", "Suma", "Referinta"]];
  for (const t of extras.tranzactii) {
    let descriere = `${t.tip} ${t.detalii}`.trim() + (t.partener ? ` — ${t.partener}` : "") + (t.cui ? ` (CUI ${t.cui})` : "") + (t.ref_banca ? ` [${t.ref_banca}]` : "");
    const cheie = `${t.data}|${t.suma}|${descriere}`;
    const n = (vazute.get(cheie) || 0) + 1;
    vazute.set(cheie, n);
    if (n > 1) descriere += ` (${n})`;
    out.push([t.data, descriere, t.suma.toFixed(2), t.ref_banca]);
  }
  return out;
}

module.exports = { eBcr, citeste, caRanduri, suma, csv, partenerul, tipul, ExtrasNecitit };
