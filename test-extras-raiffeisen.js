"use strict";
// Extrasul Raiffeisen din Excel (lib/extras-raiffeisen.js). Date inventate, fără bază de date.
const zlib = require("zlib");
const R = require("./lib/extras-raiffeisen");
let esecuri = 0;
const bine = (nume, ok, ce) => { console.log(`  ${ok ? "ok    " : "ESEC  "} ${nume}${ok ? "" : "  -> " + JSON.stringify(ce)}`); if (!ok) esecuri++; };

function zip(fisiere) {
  const locale = [], centrale = [];
  let poz = 0;
  for (const f of fisiere) {
    const nume = Buffer.from(f.nume, "utf8"), brut = Buffer.from(f.data), date = zlib.deflateRawSync(brut);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8); l.writeUInt32LE(date.length, 18); l.writeUInt32LE(brut.length, 22); l.writeUInt16LE(nume.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(date.length, 20); c.writeUInt32LE(brut.length, 24); c.writeUInt16LE(nume.length, 28); c.writeUInt32LE(poz, 42);
    locale.push(l, nume, date); centrale.push(c, nume);
    poz += 30 + nume.length + date.length;
  }
  const dir = Buffer.concat(centrale), sf = Buffer.alloc(22);
  sf.writeUInt32LE(0x06054b50, 0); sf.writeUInt16LE(fisiere.length, 8); sf.writeUInt16LE(fisiere.length, 10); sf.writeUInt32LE(dir.length, 12); sf.writeUInt32LE(poz, 16);
  return Buffer.concat([...locale, dir, sf]);
}
const LIT = "ABCDEFGHIJKL";
const xml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
// rânduri: { nrRand: [valori] }; numerele merg ca <v>, textele ca inlineStr; una prin sharedStrings.
function xlsx(randuri) {
  const foaie = Object.entries(randuri).map(([n, v]) => `<row r="${n}">${v.map((x, i) => x === "" || x == null ? "" : typeof x === "number" ? `<c r="${LIT[i]}${n}"><v>${x}</v></c>` : x === "@COMUN" ? `<c r="${LIT[i]}${n}" t="s"><v>0</v></c>` : `<c r="${LIT[i]}${n}" t="inlineStr"><is><t>${xml(x)}</t></is></c>`).join("")}</row>`).join("\n");
  return zip([
    { nume: "[Content_Types].xml", data: "<Types/>" },
    { nume: "xl/sharedStrings.xml", data: "<sst><si><t>PROBA &amp; FIII SRL</t></si></sst>" },
    { nume: "xl/worksheets/sheet1.xml", data: `<?xml version="1.0"?><worksheet><sheetData>\n${foaie}\n</sheetData></worksheet>` },
  ]);
}
const IBAN = "RO11RZBR0000060000000001", IBANP = "RO22BACX0000000000000002";
const CAP = ["Data inregistrare", "Data tranzactiei", "Suma debit", "Suma credit", "Nr. OP", "Cod fiscal beneficiar", "Ordonator final", "Beneficiar final", "Nume/Denumire \n ordonator/beneficiar", "Denumire Banca \nordonator/ beneficiar", "Nr. cont in/din care se \n efectueaza tranzactiile", "Descrierea tranzactiei"];
const fisier = (sold, extra) => xlsx(Object.assign({
  1: ["Perioada:", "de la 02/12/2026 la 21/12/2026"], 6: ["Nume client:", "@COMUN"], 9: ["Cod unic:", "12345678"], 10: ["Cod BIC Raiffeisen Bank:", "RZBRROBU"],
  13: ["Cod IBAN:", IBAN, "Tip cont:", "curent", "Valuta:", "LEI"], 15: ["Sold initial", "Rulaj debitor", "Rulaj creditor", "Sold final"], 16: sold, 18: CAP,
  20: ["07/12/2026", "07/12/2026", 38.13, "", "", " ", "", "", "PROBA SRL", "RAIFFEISEN BANK S.A.", "25712480", "PLATA IMPRUMUT   2507030000123"],
  21: ["14/12/2026", "13/12/2026", "", 3892.57, "6", "6705752", "", "", "CLIENT PROBA SRL", "UNICREDIT", IBANP, "OPINS/6/6705752 |FACTURA 3404"],
  22: ["15/12/2026", "15/12/2026", 39, "", "", " ", "", "", "", "", "", "abonament Pachet START NOV"],
  25: ["The credit balance existing in this account is classified…"],
}, extra || {}));

console.log("\n1. Extrasul");
const BUN = fisier(["100.00", "77.13", "3892.57", "3915.44"]);
bine("recunoaște Excel-ul Raiffeisen; un .zip oarecare sau alt nume nu", R.eRaiffeisen(BUN, "24581818_01122026.XLSX") && !R.eRaiffeisen(BUN, "extras.zip") && !R.eRaiffeisen(Buffer.from("Data,Suma"), "a.xlsx"));
const x = R.citeste(BUN);
bine("titularul (din sharedStrings), contul, perioada, valuta, soldurile", x.banca === "Raiffeisen" && x.titular === "PROBA & FIII SRL" && x.cont === IBAN && x.de === "2026-12-02" && x.la === "2026-12-21" && x.valuta === "RON" && x.sold_initial === 100 && x.sold_final === 3915.44, x);
bine("trei tranzacții, cu semnul lor", x.tranzactii.map((t) => t.suma).join() === "-38.13,3892.57,-39", x.tranzactii.map((t) => t.suma));
bine("rata de împrumut: fără numărul de 13 cifre și fără IBAN", x.tranzactii[0].tip === "Rata credit" && x.tranzactii[0].detalii === "PLATA IMPRUMUT" && x.tranzactii[0].iban === "", x.tranzactii[0]);
bine("încasarea: clientul, CUI-ul, IBAN-ul, nr. OP, data valutei și explicația de după bară", x.tranzactii[1].partener === "CLIENT PROBA SRL" && x.tranzactii[1].cui === "6705752" && x.tranzactii[1].iban === IBANP && x.tranzactii[1].ref_banca === "6" && x.tranzactii[1].data_valuta === "2026-12-13" && x.tranzactii[1].detalii === "FACTURA 3404" && x.tranzactii[1].tip === "Incasare", x.tranzactii[1]);
bine("abonamentul e comision", x.tranzactii[2].tip === "Comision");
const r = R.caRanduri(x);
bine("rândurile pentru import, fără IBAN în descriere", r.length === 4 && r[2][0] === "2026-12-14" && r[2][2] === "3892.57" && /\[OP 6\]$/.test(r[2][1]) && !r.some((l) => /RO\d{2}[A-Z]{4}/.test(l[1])), r);

console.log("\n2. Verificarea la ban");
const arunca = (f) => { try { f(); return ""; } catch (e) { return e instanceof R.ExtrasNecitit ? e.message : "ALTA: " + e.message; } };
bine("soldul final care nu iese oprește importul", /nu se verifică la ban/.test(arunca(() => R.citeste(fisier(["100.00", "77.13", "3892.57", "3915.45"])))));
bine("un rând în plus se vede la rulaj", /rulajul debitor/.test(arunca(() => R.citeste(fisier(["100.00", "77.13", "3892.57", "3915.44"], { 23: ["16/12/2026", "16/12/2026", 5.51, "", "", "", "", "", "", "", "", "Comision OPIB Interbancar"] })))));
bine("un Excel care nu e extras e refuzat cu vorbe", /nu e un extras Raiffeisen/.test(arunca(() => R.citeste(xlsx({ 1: ["Produs", "Cantitate"], 2: ["x", 3] })))));
bine("extrasul fără mișcări e gol, nu greșit", R.citeste(fisier(["5.00", "0.00", "0.00", "5.00"], { 20: [], 21: [], 22: [] })).gol === true);

console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
process.exit(esecuri ? 1 : 0);
