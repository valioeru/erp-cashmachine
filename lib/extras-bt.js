"use strict";
// EXTRASUL DE CONT BANCA TRANSILVANIA, DIN CSV (Vali, 22.12.2026: „fă cumva să importăm și BT, fă algoritm").
//
// BT24 dă extrasele ca arhivă ZIP („Statements_2026-12-01_2026-12-21_CASH_MACHINE_SRL_CSV.ZIP"), cu câte un CSV
// pe cont și pe zi cu mișcări. Fiecare CSV începe cu „Lista de tranzactii", apoi un antet pe rânduri
// („Numar cont:", „Moneda cont:", „De la:", „Pana la:", „Sold initial:", „Rulaj total cont DEBIT:", …) și
// tabelul: Data tranzactie, Data valuta, Referinta, Tip tranzactie, Descriere, Debit, Credit.
//
// CE SE VERIFICĂ, la ban, înainte să intre ceva: suma debitelor și a creditelor din tabel trebuie să fie cele
// din antet, iar sold inițial + credite − debite = soldul final. Dacă nu iese, nu se importă nimic.
//
// TITULARUL NU E ÎN FIȘIER. Se ia din numele arhivei (acolo banca îl scrie), altfel îl dă cine cheamă (contul a
// mai fost urcat și i se știe firma, ori omul alege firma la urcare).
//
// Întoarce aceeași formă ca lib/extras-bcr.js. CNP-urile (13 cifre) nu se păstrează; IBAN-urile nu rămân în
// descriere, doar pe tranzacție, la partener.

const { csv, ExtrasNecitit } = require("./extras-bcr");

const ANTET = "lista de tranzactii";
const curat = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const bani = (n) => Math.round(Number(n) * 100) / 100;
const iso = (d) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(curat(d)); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
const eIban = (p) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(String(p || "").replace(/\s/g, ""));
const eBic = (p) => /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(String(p || "").trim());

function eBt(buf) {
  return Buffer.from(buf).subarray(0, 200).toString("utf8").replace(/^\uFEFF/, "").replace(/^"/, "").trim().toLowerCase().startsWith(ANTET);
}

// „20202.22" sau „1,234.56" -> număr; gol -> null.
function suma(s) {
  const t = curat(s);
  if (!t) return null;
  if (!/^-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t.replace(/,/g, ""));
}

// Titularul din numele arhivei: „Statements_2026-12-01_2026-12-21_CASH_MACHINE_SRL_CSV.ZIP" -> „CASH MACHINE SRL".
function titularDinNume(nume) {
  const m = /Statements?_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}_(.+?)_(?:CSV|PDF|XLS|XLSX|MT940)\.zip$/i.exec(String(nume || "").replace(/^.*[\\/]/, "").replace(/^[0-9a-f]{8}-/i, ""));
  return m ? curat(m[1].replace(/_/g, " ")) : "";
}

// Felul operațiunii, din „Tip tranzactie".
function tipul(tip, eCredit) {
  const t = curat(tip);
  if (/^Comision|^Pachet\b|^Taxa\b|\bcomision\b/i.test(t)) return "Comision";
  if (/dobanda/i.test(t)) return "Dobanda";
  if (/^Rambursare principal/i.test(t)) return "Rata credit";
  if (/^Transfer pentru recuperare|^Transfer intre conturi/i.test(t)) return "Transfer";
  if (/POS|card/i.test(t)) return "Card";
  if (/numerar|ATM/i.test(t)) return "Numerar";
  return eCredit ? "Incasare" : "Plata";
}

// Descrierea BT e o înșiruire cu „;": [C.I.F.:n;] text…; NUME; IBAN; BIC; [BIC;]. Numele e bucata dinaintea IBAN-ului.
function partenerul(descriere) {
  const rez = { partener: "", cui: "", iban: "", explicatie: "" };
  const parti = String(descriere || "").split(";").map(curat).filter(Boolean);
  const text = [];
  let iIban = -1;
  parti.forEach((p, i) => { if (iIban === -1 && eIban(p)) iIban = i; });
  parti.forEach((p, i) => {
    const c = /^C\.?I\.?F\.?\s*:\s*(?:RO)?\s*(\d+)$/i.exec(p);
    if (c) { if (c[1].length !== 13) rez.cui = c[1]; return; }
    const pe = /^(Cont (?:debitat|creditat)|Pentru creditul)\s*:\s*(.*)$/i.exec(p);
    if (pe) {
      const v = pe[2].replace(/\s/g, "");
      text.push(eIban(v) ? `${pe[1]}: …${v.slice(-4)}` : `${pe[1]}: ${pe[2]}`);
      return;
    }
    if (iIban !== -1 && i === iIban) { rez.iban = p.replace(/\s/g, ""); return; }
    if (iIban !== -1 && i === iIban - 1) { rez.partener = p; return; }
    if (iIban !== -1 && i > iIban && eBic(p)) return;
    if (eIban(p)) return;
    text.push(p);
  });
  rez.explicatie = text.join(" ").replace(/\b[1-9]\d{12}\b/g, "").replace(/\s+/g, " ").trim();
  return rez;
}

function citeste(buf, opt) {
  if (!eBt(buf)) throw new ExtrasNecitit("Fișierul nu e un extras BT (CSV-ul „Lista de tranzactii” din BT24).");
  const randuri = csv(Buffer.from(buf).toString("utf8").replace(/^\uFEFF/, ""));
  const cheie = (s) => curat(s).toLowerCase().replace(/:$/, "");
  const antetul = new Map();
  let iTabel = -1;
  for (let i = 0; i < randuri.length; i++) {
    const r = randuri[i];
    if (cheie(r[0]) === "data tranzactie") { iTabel = i; break; }
    if (curat(r[0]) && !antetul.has(cheie(r[0]))) antetul.set(cheie(r[0]), curat(r[1]));
  }
  if (iTabel === -1) throw new ExtrasNecitit("Extrasul BT n-are tabelul de tranzacții („Data tranzactie”); banca a schimbat formatul.");
  const cap = randuri[iTabel].map(cheie);
  const C = { data: cap.indexOf("data tranzactie"), valuta: cap.indexOf("data valuta"), ref: cap.indexOf("referinta"), tip: cap.indexOf("tip tranzactie"), descriere: cap.indexOf("descriere"), debit: cap.indexOf("debit"), credit: cap.indexOf("credit") };
  for (const [k, v] of Object.entries(C)) if (v < 0) throw new ExtrasNecitit(`Extrasul BT n-are coloana așteptată (${k}); banca a schimbat formatul.`);

  const cont = (antetul.get("numar cont") || "").replace(/\s/g, "");
  const de = iso(antetul.get("de la")), la = iso(antetul.get("pana la"));
  if (!eIban(cont) || !de || !la) throw new ExtrasNecitit("Extrasul BT n-are contul sau perioada în antet; nu s-a importat nimic.");
  const soldInitial = suma(antetul.get("sold initial")) || 0;
  const soldFinal = suma(antetul.get("sold final cont"));
  const rulajD = suma(antetul.get("rulaj total cont debit"));
  const rulajC = suma(antetul.get("rulaj total cont credit"));
  if (soldFinal === null) throw new ExtrasNecitit("Extrasul BT n-are sold final; nu se poate verifica, deci nu s-a importat nimic.");

  const tranzactii = [];
  let debite = 0, credite = 0;
  randuri.slice(iTabel + 1).forEach((r, i) => {
    const data = iso(r[C.data]);
    if (!data) return;
    const d = suma(r[C.debit]) || 0, c = suma(r[C.credit]) || 0;
    if (!d && !c) return;
    debite = bani(debite + d);
    credite = bani(credite + c);
    const eCredit = c > 0;
    const tipBt = curat(r[C.tip]);
    const p = partenerul(r[C.descriere]);
    tranzactii.push({
      nr: i + 1, data, data_valuta: iso(r[C.valuta]) || data, tip: tipul(tipBt, eCredit),
      detalii: [tipBt, p.explicatie].filter(Boolean).join(": ").slice(0, 300),
      partener: p.partener, cui: p.cui, iban: p.iban, ref_client: "", ref_banca: curat(r[C.ref]), suma: bani(c - d),
    });
  });
  const probleme = [];
  if (rulajD !== null && Math.abs(rulajD - debite) > 0.005) probleme.push(`plățile din tabel fac ${debite}, în antet rulajul debit e ${rulajD}`);
  if (rulajC !== null && Math.abs(rulajC - credite) > 0.005) probleme.push(`încasările din tabel fac ${credite}, în antet rulajul credit e ${rulajC}`);
  const socotit = bani(soldInitial + credite - debite);
  if (Math.abs(socotit - soldFinal) > 0.005) probleme.push(`sold inițial ${soldInitial} + încasări ${credite} − plăți ${debite} = ${socotit}, dar soldul final din extras e ${soldFinal}`);
  if (probleme.length) throw new ExtrasNecitit("Extrasul BT nu se verifică la ban, deci nu s-a importat nimic: " + probleme.join("; ") + ".");

  return {
    banca: "BT", pagini: 1, gol: !tranzactii.length, tranzactii, debite: -debite, credite, sold_initial: soldInitial, sold_final: soldFinal, suma_debite: -debite, suma_credite: credite,
    titular: curat(opt && opt.titular), cont, valuta: antetul.get("moneda cont") || "RON", de, la, numar_extras: antetul.get("numar extras") || "",
  };
}

// Forma pentru import, ca la BCR: [Data, Descriere, Suma, Referinta]. Tipul nu se repetă în față când detaliile
// încep deja cu el; două mișcări la fel în aceeași zi primesc un număr de ordine.
function caRanduri(extras) {
  const vazute = new Map();
  const out = [["Data", "Descriere", "Suma", "Referinta"]];
  for (const t of extras.tranzactii) {
    let descriere = t.detalii + (t.partener ? ` — ${t.partener}` : "") + (t.cui ? ` (CUI ${t.cui})` : "") + (t.ref_banca ? ` [${t.ref_banca}]` : "");
    const cheie = `${t.data}|${t.suma}|${descriere}`;
    const n = (vazute.get(cheie) || 0) + 1;
    vazute.set(cheie, n);
    if (n > 1) descriere += ` (${n})`;
    out.push([t.data, descriere, t.suma.toFixed(2), t.ref_banca]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Arhiva ZIP, citită cu ce are Node (zlib): directorul central de la sfârșit, apoi fiecare fișier.
// Întoarce [{ nume, data }]. Aruncă ExtrasNecitit dacă arhiva e stricată sau criptată.
// ---------------------------------------------------------------------------
function eZip(buf) {
  const b = Buffer.from(buf);
  return b.length > 22 && b.readUInt32LE(0) === 0x04034b50;
}
function dezarhiveaza(buf, opt) {
  const zlib = require("zlib");
  const b = Buffer.from(buf);
  let sf = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (b.readUInt32LE(i) === 0x06054b50) { sf = i; break; }
  if (sf === -1) throw new ExtrasNecitit("Arhiva ZIP nu se poate citi (îi lipsește sfârșitul).");
  const cate = b.readUInt16LE(sf + 10);
  let p = b.readUInt32LE(sf + 16);
  if (cate > 400) throw new ExtrasNecitit("Arhiva are prea multe fișiere (peste 400).");
  const out = [];
  let total = 0;
  for (let k = 0; k < cate; k++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new ExtrasNecitit("Arhiva ZIP e stricată.");
    const steag = b.readUInt16LE(p + 8), metoda = b.readUInt16LE(p + 10), comprimat = b.readUInt32LE(p + 20), marime = b.readUInt32LE(p + 24);
    const nNume = b.readUInt16LE(p + 28), nExtra = b.readUInt16LE(p + 30), nCom = b.readUInt16LE(p + 32), loc = b.readUInt32LE(p + 42);
    const nume = b.subarray(p + 46, p + 46 + nNume).toString("utf8");
    p += 46 + nNume + nExtra + nCom;
    if (nume.endsWith("/")) continue;
    if (steag & 1) throw new ExtrasNecitit("Arhiva ZIP e cu parolă; urcă fișierele dezarhivate.");
    if (marime > 30 * 1024 * 1024 || (total += marime) > 120 * 1024 * 1024) throw new ExtrasNecitit("Arhiva e prea mare.");
    if (loc + 30 > b.length || b.readUInt32LE(loc) !== 0x04034b50) throw new ExtrasNecitit("Arhiva ZIP e stricată.");
    const start = loc + 30 + b.readUInt16LE(loc + 26) + b.readUInt16LE(loc + 28);
    const bruta = b.subarray(start, start + comprimat);
    let data;
    if (metoda === 0) data = Buffer.from(bruta);
    else if (metoda === 8) data = zlib.inflateRawSync(bruta);
    else throw new ExtrasNecitit(`Arhiva ZIP folosește o comprimare necunoscută (${metoda}).`);
    out.push({ nume: nume.replace(/^.*[\\/]/, ""), cale: opt && opt.caleIntreaga ? nume : undefined, data });
  }
  return out;
}

module.exports = { eBt, citeste, caRanduri, suma, partenerul, tipul, titularDinNume, eZip, dezarhiveaza, ExtrasNecitit };
