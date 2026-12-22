"use strict";
// EXTRASUL DE CONT RAIFFEISEN, DIN XLSX (Vali, 22.12.2026: „asta e pentru Raiff, tot așa fă algoritm").
//
// Raiffeisen Online dă extrasul ca fișier Excel cu o singură foaie („Pagina 1"): sus antetul pe rânduri
// („Perioada:", „Nume client:", „Cod unic:", „Cod IBAN: … Tip cont: … Valuta: …"), apoi rândul cu
// „Sold initial | Rulaj debitor | Rulaj creditor | Sold final" și valorile lor dedesubt, apoi tabelul:
// Data inregistrare, Data tranzactiei, Suma debit, Suma credit, Nr. OP, Cod fiscal beneficiar, Ordonator final,
// Beneficiar final, Nume ordonator/beneficiar, Banca, Nr. cont, Descrierea tranzactiei.
//
// CE SE VERIFICĂ, la ban, înainte să intre ceva: debitele și creditele din tabel trebuie să fie rulajele din
// antet, iar sold inițial + credite − debite = soldul final. Dacă nu iese, nu se importă nimic.
//
// Fișierul .xlsx e citit aici, cu ce are Node (arhivă ZIP + XML), fără bibliotecă de Excel: foaia e simplă,
// iar importul nu trebuie să depindă de ce e instalat pe server.
//
// Întoarce aceeași formă ca lib/extras-bcr.js. Numerele de 13 cifre (CNP, dar și numărul de împrumut din
// „PLATA IMPRUMUT") nu se păstrează.

const { ExtrasNecitit } = require("./extras-bcr");
const { eZip, dezarhiveaza } = require("./extras-bt");

const curat = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const bani = (n) => Math.round(Number(n) * 100) / 100;
const iso = (d) => { const m = /^(\d{2})[/.](\d{2})[/.](\d{4})$/.exec(curat(d)); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
const eIban = (p) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(String(p || "").replace(/\s/g, ""));
const cheie = (s) => curat(s).toLowerCase().replace(/:$/, "");
const nr = (s) => { const t = curat(s).replace(/,/g, ""); return t && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };

// ---------------------------------------------------------------------------
// Prima foaie a unui .xlsx, ca rânduri de texte. Celulele goale rămân "".
// ---------------------------------------------------------------------------
const dinXml = (t) => String(t).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
const texteDin = (xml) => [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => dinXml(m[1])).join("");
function coloana(ref) {
  let n = 0;
  for (const c of String(ref).replace(/\d+$/, "")) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}
function randuriXlsx(buf) {
  if (!eZip(buf)) throw new ExtrasNecitit("Fișierul nu e un .xlsx.");
  const fisiere = dezarhiveaza(buf, { caleIntreaga: true });
  const gaseste = (re) => fisiere.find((f) => re.test(f.cale || f.nume));
  const foaie = gaseste(/^xl\/worksheets\/sheet1\.xml$/i) || gaseste(/^xl\/worksheets\/[^/]+\.xml$/i);
  if (!foaie) throw new ExtrasNecitit("Fișierul Excel n-are nicio foaie.");
  const sh = gaseste(/^xl\/sharedStrings\.xml$/i);
  const comune = sh ? [...sh.data.toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texteDin(m[1])) : [];
  const out = [];
  for (const r of foaie.data.toString("utf8").matchAll(/<row\b[^>]*?(?:\sr="(\d+)")?[^>]*>([\s\S]*?)<\/row>/g)) {
    const rand = [];
    for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = (/\sr="([A-Z]+\d+)"/.exec(c[1]) || [])[1];
      const tip = (/\st="([^"]+)"/.exec(c[1]) || [])[1] || "n";
      const corp = c[2] || "";
      const v = (/<v>([\s\S]*?)<\/v>/.exec(corp) || [])[1];
      let val = "";
      if (tip === "inlineStr") val = texteDin(corp);
      else if (tip === "s") val = comune[Number(v)] || "";
      else if (v !== undefined) val = dinXml(v);
      const i = ref ? coloana(ref) : rand.length;
      while (rand.length < i) rand.push("");
      rand[i] = val;
    }
    const n = r[1] ? Number(r[1]) - 1 : out.length;
    while (out.length < n) out.push([]);
    out[n] = rand;
  }
  return out;
}

// E un extras Raiffeisen? (un .xlsx în care scrie „Cod BIC Raiffeisen Bank" sau BIC-ul RZBRROBU)
function eRaiffeisen(buf, numeFisier) {
  if (!eZip(buf)) return false;
  if (numeFisier && !/\.xlsx$/i.test(String(numeFisier))) return false;
  try {
    const r = randuriXlsx(buf).slice(0, 20);
    return r.some((x) => /raiffeisen|RZBRROBU/i.test(x.join(" "))) && r.some((x) => cheie(x[0]) === "cod iban");
  } catch (e) { return false; }
}

function tipul(descriere, eCredit) {
  const d = curat(descriere);
  if (/^Comision|^abonament|^Taxa\b|\bcomision\b/i.test(d)) return "Comision";
  if (/dobanda/i.test(d)) return "Dobanda";
  if (/^PLATA IMPRUMUT|^Rambursare/i.test(d)) return "Rata credit";
  if (/POS|card/i.test(d)) return "Card";
  if (/numerar|ATM/i.test(d)) return "Numerar";
  return eCredit ? "Incasare" : "Plata";
}

function citeste(buf) {
  let randuri;
  try { randuri = randuriXlsx(buf); } catch (e) { throw e instanceof ExtrasNecitit ? e : new ExtrasNecitit("Fișierul Excel nu se poate citi: " + e.message); }
  const antet = new Map();
  let iTabel = -1, iSold = -1;
  for (let i = 0; i < randuri.length; i++) {
    const r = randuri[i] || [];
    const k = cheie(r[0]);
    if (k === "data inregistrare") { iTabel = i; break; }
    if (k === "sold initial") { iSold = i; continue; }
    if (k === "cod iban") { for (let j = 0; j + 1 < r.length; j += 2) if (curat(r[j])) antet.set(cheie(r[j]), curat(r[j + 1])); continue; }
    if (k && !antet.has(k)) antet.set(k, curat(r[1]));
  }
  if (iTabel === -1 || iSold === -1) throw new ExtrasNecitit("Fișierul nu e un extras Raiffeisen (n-are „Sold initial” și tabelul cu „Data inregistrare”).");
  const capSold = randuri[iSold].map(cheie), valSold = randuri[iSold + 1] || [];
  const dinSold = (nume) => { const i = capSold.indexOf(nume); return i === -1 ? null : nr(valSold[i]); };
  const soldInitial = dinSold("sold initial"), soldFinal = dinSold("sold final"), rulajD = dinSold("rulaj debitor"), rulajC = dinSold("rulaj creditor");
  const cont = (antet.get("cod iban") || "").replace(/\s/g, "");
  const per = /de la\s+(\d{2}[/.]\d{2}[/.]\d{4})\s+la\s+(\d{2}[/.]\d{2}[/.]\d{4})/i.exec(antet.get("perioada") || "");
  if (!eIban(cont) || !per) throw new ExtrasNecitit("Extrasul Raiffeisen n-are contul sau perioada în antet; nu s-a importat nimic.");
  if (soldInitial === null || soldFinal === null) throw new ExtrasNecitit("Extrasul Raiffeisen n-are soldurile; nu se poate verifica, deci nu s-a importat nimic.");

  const cap = randuri[iTabel].map(cheie);
  const col = (inceput) => cap.findIndex((c) => c.startsWith(inceput));
  const C = { data: col("data inregistrare"), valuta: col("data tranzactiei"), debit: col("suma debit"), credit: col("suma credit"), op: col("nr. op"), cui: col("cod fiscal"), nume: col("nume/denumire"), banca: col("denumire banca"), iban: col("nr. cont"), descriere: col("descrierea tranzactiei") };
  for (const [k, v] of Object.entries(C)) if (v < 0) throw new ExtrasNecitit(`Extrasul Raiffeisen n-are coloana așteptată (${k}); banca a schimbat formatul.`);

  const titular = antet.get("nume client") || "";
  const tranzactii = [];
  let debite = 0, credite = 0;
  randuri.slice(iTabel + 1).forEach((r, i) => {
    const data = iso(r && r[C.data]);
    if (!data) return;
    const d = nr(r[C.debit]) || 0, c = nr(r[C.credit]) || 0;
    if (!d && !c) return;
    debite = bani(debite + d);
    credite = bani(credite + c);
    const eCredit = c > 0;
    const descriere = curat(r[C.descriere]);
    // „OPINS/6/6705752 |FACTURA 3404" -> „FACTURA 3404": partea dinaintea barei repetă nr. OP și codul fiscal.
    const explicatie = (descriere.includes("|") ? curat(descriere.split("|").slice(1).join("|")) || descriere : descriere).replace(/\b\d{13}\b/g, "").replace(/\s+/g, " ").trim();
    const ibanP = curat(r[C.iban]).replace(/\s/g, "");
    const cuiP = curat(r[C.cui]).replace(/^RO/i, "").replace(/\D/g, "");
    const op = curat(r[C.op]);
    tranzactii.push({
      nr: i + 1, data, data_valuta: iso(r[C.valuta]) || data, tip: tipul(descriere, eCredit), detalii: explicatie.slice(0, 300),
      partener: curat(r[C.nume]), cui: cuiP.length >= 4 && cuiP.length !== 13 ? cuiP : "", iban: eIban(ibanP) ? ibanP : "", ref_client: op, ref_banca: op, suma: bani(c - d),
    });
  });
  const probleme = [];
  if (rulajD !== null && Math.abs(rulajD - debite) > 0.005) probleme.push(`plățile din tabel fac ${debite}, în antet rulajul debitor e ${rulajD}`);
  if (rulajC !== null && Math.abs(rulajC - credite) > 0.005) probleme.push(`încasările din tabel fac ${credite}, în antet rulajul creditor e ${rulajC}`);
  const socotit = bani(soldInitial + credite - debite);
  if (Math.abs(socotit - soldFinal) > 0.005) probleme.push(`sold inițial ${soldInitial} + încasări ${credite} − plăți ${debite} = ${socotit}, dar soldul final din extras e ${soldFinal}`);
  if (probleme.length) throw new ExtrasNecitit("Extrasul Raiffeisen nu se verifică la ban, deci nu s-a importat nimic: " + probleme.join("; ") + ".");

  const valuta = (antet.get("valuta") || "RON").toUpperCase();
  return {
    banca: "Raiffeisen", pagini: 1, gol: !tranzactii.length, tranzactii, debite: -debite, credite, sold_initial: soldInitial, sold_final: soldFinal, suma_debite: -debite, suma_credite: credite,
    titular, cont, valuta: valuta === "LEI" ? "RON" : valuta, de: iso(per[1]), la: iso(per[2]),
  };
}

function caRanduri(extras) {
  const vazute = new Map();
  const out = [["Data", "Descriere", "Suma", "Referinta"]];
  for (const t of extras.tranzactii) {
    let descriere = `${t.tip} ${t.detalii}`.trim() + (t.partener ? ` — ${t.partener}` : "") + (t.cui ? ` (CUI ${t.cui})` : "") + (t.ref_banca ? ` [OP ${t.ref_banca}]` : "");
    const k = `${t.data}|${t.suma}|${descriere}`;
    const n = (vazute.get(k) || 0) + 1;
    vazute.set(k, n);
    if (n > 1) descriere += ` (${n})`;
    out.push([t.data, descriere, t.suma.toFixed(2), t.ref_banca]);
  }
  return out;
}

module.exports = { eRaiffeisen, citeste, caRanduri, randuriXlsx, tipul, ExtrasNecitit };
