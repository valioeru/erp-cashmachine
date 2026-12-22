"use strict";
// Extrasul BT din CSV și arhiva ZIP din BT24 (lib/extras-bt.js). Date inventate, fără bază de date.
const zlib = require("zlib");
const BT = require("./lib/extras-bt");

let esecuri = 0;
const bine = (nume, ok, ce) => { console.log(`  ${ok ? "ok    " : "ESEC  "} ${nume}${ok ? "" : "  -> " + JSON.stringify(ce)}`); if (!ok) esecuri++; };

const IBAN1 = "RO11BTRLRONCRT0000000001", IBAN2 = "RO22BTRLRONCRT0000000002", IBANX = "RO33RNCB0000000000000003";
const csv = ({ cont, initial, debit, credit, final, randuri }) => [
  '"Lista de tranzactii",,,,,,', ",,,,,,", `"Numar cont:",${cont},,,,,`, '"Descriere cont:","Cont de disponibil",,,,,', '"Moneda cont:",RON,,,,,', '"Numar extras:",7,,,,,',
  '"De la:",02/12/2026,,,,,', '"Pana la:",02/12/2026,,,,,', `"Sold initial:",${initial},,,,,`, `"Rulaj total cont DEBIT:",${debit},,,,,`, `"Rulaj total cont CREDIT:",${credit},,,,,`,
  `"Sold final cont:",${final},,,,,`, '"Sume blocate:",0.00,,,,,', ",,,,,,",
  '"Data tranzactie","Data valuta",Referinta,"Tip tranzactie",Descriere,Debit,Credit', ...randuri, "",
].join("\r\n");

const BUN = csv({ cont: IBAN1, initial: "100.00", debit: "1150.51", credit: "21500.00", final: "20449.49", randuri: [
  `02/12/2026,30/11/2026,REF1,"Incasare Instant","C.I.F.:27244210;Transfer intern;PROBA SRL;${IBANX};RNCBROBU;",,21500.00`,
  `02/12/2026,02/12/2026,REF2,"Plata Instant","Fact;191;furnizor proba srl;${IBANX};RNCBROBU;",1150.00,`,
  '02/12/2026,02/12/2026,REF2,"Comision Plata Instant",,0.51,',
] });

// O arhivă ZIP mică, scrisă de mână: un fișier comprimat, unul stocat.
function zip(fisiere) {
  const locale = [], centrale = [];
  let poz = 0;
  for (const f of fisiere) {
    const nume = Buffer.from(f.nume, "utf8"), brut = Buffer.from(f.data);
    const date = f.stocat ? brut : zlib.deflateRawSync(brut);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(f.stocat ? 0 : 8, 8);
    l.writeUInt32LE(date.length, 18); l.writeUInt32LE(brut.length, 22); l.writeUInt16LE(nume.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(f.stocat ? 0 : 8, 10);
    c.writeUInt32LE(date.length, 20); c.writeUInt32LE(brut.length, 24); c.writeUInt16LE(nume.length, 28); c.writeUInt32LE(poz, 42);
    locale.push(l, nume, date); centrale.push(c, nume);
    poz += 30 + nume.length + date.length;
  }
  const dir = Buffer.concat(centrale);
  const sf = Buffer.alloc(22);
  sf.writeUInt32LE(0x06054b50, 0); sf.writeUInt16LE(fisiere.length, 8); sf.writeUInt16LE(fisiere.length, 10); sf.writeUInt32LE(dir.length, 12); sf.writeUInt32LE(poz, 16);
  return Buffer.concat([...locale, dir, sf]);
}

console.log("\n1. Extrasul");
bine("recunoaște CSV-ul BT și nu ia altceva drept BT", BT.eBt(Buffer.from(BUN)) && !BT.eBt(Buffer.from("Issuing date of the statement,")));
let x = BT.citeste(Buffer.from(BUN), { titular: "PROBA SRL" });
bine("contul, perioada, soldurile și titularul dat", x.banca === "BT" && x.cont === IBAN1 && x.de === "2026-12-02" && x.la === "2026-12-02" && x.sold_initial === 100 && x.sold_final === 20449.49 && x.titular === "PROBA SRL" && x.valuta === "RON", x);
bine("trei tranzacții, cu semnul lor", x.tranzactii.map((t) => t.suma).join() === "21500,-1150,-0.51", x.tranzactii.map((t) => t.suma));
bine("încasarea: plătitorul, CUI-ul și IBAN-ul lui, data valutei", x.tranzactii[0].partener === "PROBA SRL" && x.tranzactii[0].cui === "27244210" && x.tranzactii[0].iban === IBANX && x.tranzactii[0].data_valuta === "2026-11-30" && x.tranzactii[0].tip === "Incasare", x.tranzactii[0]);
bine("plata: beneficiarul și explicația, fără IBAN în text", x.tranzactii[1].partener === "furnizor proba srl" && x.tranzactii[1].detalii === "Plata Instant: Fact 191" && x.tranzactii[1].tip === "Plata", x.tranzactii[1]);
bine("comisionul e comision", x.tranzactii[2].tip === "Comision" && x.tranzactii[2].partener === "", x.tranzactii[2]);
const r = BT.caRanduri(x);
bine("rândurile pentru import: dată, descriere cu referința, sumă", r.length === 4 && r[1][0] === "2026-12-02" && r[1][2] === "21500.00" && /\[REF1\]$/.test(r[1][1]) && !r.some((l) => /RO\d{2}[A-Z]{4}/.test(l[1])), r);
bine("plata și comisionul ei au aceeași referință, dar rânduri diferite", r[2][1] !== r[3][1]);

console.log("\n2. Felul operațiunii și descrierile de credit");
bine("rata, dobânda, comisionul de credit, pachetul și transferul între conturi", [
  BT.tipul("Rambursare principal credit", false), BT.tipul("Dobanda credit", false), BT.tipul("Rambursare dobanda penalizatoare principal restant", false),
  BT.tipul("Comision gestiune lunar credite", false), BT.tipul("Pachet PJ", false), BT.tipul("Transfer pentru recuperare restante la creditele/debitele in sold", true),
].join("|") === "Rata credit|Dobanda|Dobanda|Comision|Comision|Transfer");
let p = BT.partenerul(`Cont creditat: ${IBAN2};`);
bine("contul propriu rămâne doar cu ultimele patru cifre", p.explicatie === "Cont creditat: …0002" && !p.partener && !p.iban, p);
p = BT.partenerul("Pentru creditul: D41CMLC240730001; Cr.termen M si L;");
bine("creditul: numărul lui și felul", p.explicatie === "Pentru creditul: D41CMLC240730001 Cr.termen M si L", p);
p = BT.partenerul(`C.I.F.:1900101123456;Imprumut;ION ION;${IBANX};BTRLRO22;BTRLRO22;`);
bine("un CNP nu se păstrează", p.cui === "" && p.partener === "ION ION" && !/1900101123456/.test(p.explicatie), p);

console.log("\n3. Verificarea la ban");
const arunca = (f) => { try { f(); return ""; } catch (e) { return e instanceof BT.ExtrasNecitit ? e.message : "ALTA: " + e.message; } };
bine("soldul final care nu iese oprește importul", /nu se verifică la ban/.test(arunca(() => BT.citeste(Buffer.from(BUN.replace('"Sold final cont:",20449.49', '"Sold final cont:",20449.50'))))));
bine("un rând lipsă se vede la rulaj", /rulajul debit/.test(arunca(() => BT.citeste(Buffer.from(BUN.replace(/^.*Comision Plata Instant.*\r\n/m, ""))))));
bine("alt fișier nu e citit ca BT", /nu e un extras BT/.test(arunca(() => BT.citeste(Buffer.from("Data,Descriere,Suma\n")))));
const GOL = csv({ cont: IBAN2, initial: "5.00", debit: "0.00", credit: "0.00", final: "5.00", randuri: [] });
bine("extrasul fără mișcări e gol, nu greșit", BT.citeste(Buffer.from(GOL)).gol === true);

console.log("\n4. Arhiva");
const NUME = "Statements_2026-12-01_2026-12-21_PROBA_FIRMA_SRL_CSV.ZIP";
bine("titularul din numele arhivei (și cu prefixul pus la urcare)", BT.titularDinNume(NUME) === "PROBA FIRMA SRL" && BT.titularDinNume("/tmp/63cd64de-" + NUME) === "PROBA FIRMA SRL" && BT.titularDinNume("extras.zip") === "");
const z = zip([{ nume: `${IBAN1}_2026-12-02_CURRENT.csv`, data: BUN }, { nume: `${IBAN2}_2026-12-02_CURRENT.csv`, data: GOL, stocat: true }]);
bine("recunoaște arhiva", BT.eZip(z) && !BT.eZip(Buffer.from(BUN)));
const d = BT.dezarhiveaza(z);
bine("scoate ambele fișiere, comprimat și stocat, întregi", d.length === 2 && d[0].data.toString() === BUN && d[1].data.toString() === GOL && d[0].nume.startsWith(IBAN1), d.map((f) => f.nume));
bine("fiecare fișier din arhivă se citește ca extras", d.map((f) => BT.citeste(f.data, { titular: BT.titularDinNume(NUME) }).cont).join() === [IBAN1, IBAN2].join());
bine("arhiva tăiată e refuzată, nu citită pe jumătate", /ZIP/.test(arunca(() => BT.dezarhiveaza(z.subarray(0, z.length - 30)))));

console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
process.exit(esecuri ? 1 : 0);
