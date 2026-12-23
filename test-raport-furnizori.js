"use strict";
// Raportul „Furnizori: volum cumpărat și termen mediu de plată" (lib/raport-furnizori.js).
// Fără bază de date: socotelile, pe fișe de cont inventate.
//
// CE APARA:
//   • fiecare plată stinge cele mai vechi facturi neachitate, iar zilele se mediază cu suma;
//   • termenul e pe anul PLĂȚII; facturile neplătite nu intră;
//   • stornarea scade din facturi, avansul intră cu zero zile, soldul vechi fără dată nu intră;
//   • același furnizor de pe două firme se adună pe un rând; ordinea e descrescătoare pe anul ales.
const RF = require("./lib/raport-furnizori");
let esecuri = 0;
function bine(d, c, x) { if (c) console.log("  ok     " + d); else { console.log("  ESEC   " + d + (x !== undefined ? "  -> " + JSON.stringify(x).slice(0, 260) : "")); esecuri++; } }
const nota = (zi, debit, credit) => ({ rowType: "acc-note", data: { transaction: { documentDate: zi + "T00:00:00", debitValue: debit, creditValue: credit } } });
const sold = (credit, debit) => ({ rowType: "foregoing-balance", data: { creditValue: credit || 0, debitValue: debit || 0 } });
const medie = (t, an) => (t[an] ? Math.round((t[an].sumaZile / t[an].suma) * 10) / 10 : null);

console.log("\n1. Termenul din fișă");
let t = RF.termenDinFisa([nota("2026-01-10", 0, 1000), nota("2026-02-09", 1000, 0)]);
bine("o factură plătită după 30 de zile", medie(t, 2026) === 30 && t[2026].suma === 1000, t);
t = RF.termenDinFisa([nota("2026-01-01", 0, 1000), nota("2026-01-11", 0, 3000), nota("2026-01-31", 2000, 0), nota("2026-03-12", 2000, 0)]);
// plata 1: 1000 la 30 zile + 1000 la 20 zile; plata 2: 2000 la 60 zile → (30000+20000+120000)/4000 = 42,5
bine("plata stinge întâi factura cea mai veche; media e ponderată cu suma", medie(t, 2026) === 42.5, t);
t = RF.termenDinFisa([nota("2025-12-01", 0, 1000), nota("2026-01-30", 1000, 0), nota("2026-02-01", 0, 500)]);
bine("termenul se trece pe anul plății, iar factura neplătită nu intră", !t[2025] && medie(t, 2026) === 60 && t[2026].suma === 1000, t);
t = RF.termenDinFisa([nota("2026-01-01", 0, 1000), nota("2026-01-05", 0, -400), nota("2026-01-21", 600, 0)]);
bine("stornarea scade din factură: se plătesc doar 600, la 20 de zile", medie(t, 2026) === 20 && t[2026].suma === 600, t);
t = RF.termenDinFisa([nota("2026-03-01", 1000, 0), nota("2026-03-10", 0, 1000)]);
bine("avansul (plată înaintea facturii) intră cu zero zile", medie(t, 2026) === 0 && t[2026].suma === 1000, t);
t = RF.termenDinFisa([sold(5000), nota("2026-01-15", 5000, 0), nota("2026-02-01", 0, 800), nota("2026-02-11", 800, 0)]);
bine("plata care stinge un sold vechi, fără dată, nu intră în medie", medie(t, 2026) === 10 && t[2026].suma === 800, t);
t = RF.termenDinFisa([nota("2026-05-05", 700, 0), nota("2026-05-05", 0, 700)]);
bine("factura și plata din aceeași zi: zero zile, nu avans rătăcit", medie(t, 2026) === 0 && t[2026].suma === 700, t);
bine("fișă goală: nimic", Object.keys(RF.termenDinFisa([])).length === 0);

console.log("\n2. Strânsul pe furnizor");
const cache = { randuri: [
  { firma: "1", cont: "401.1", nume: "ALFA PLAST S.R.L.", vol: { 2025: 100, 2026: 900 }, plata: { 2026: { suma: 600, sumaZile: 36000 } }, sold: 300 },
  { firma: "2", cont: "401.7", nume: "Alfa Plast SRL", vol: { 2026: 300 }, plata: { 2026: { suma: 300, sumaZile: 9000 } }, sold: 0 },
  { firma: "1", cont: "401.2", nume: "BETA FOLII S.A.", vol: { 2025: 5000, 2026: 1000 }, plata: { 2025: { suma: 5000, sumaZile: 225000 }, 2026: { suma: 1000, sumaZile: 30000 } }, sold: 0 },
  { firma: "1", cont: "401.3", nume: "GAMA MIC SRL", vol: { 2026: 10 }, plata: null, sold: 10 },
] };
let r = RF.aduna(cache, { an: 2026 });
bine("același furnizor de pe două firme e un singur rând, cu volumele adunate", r.lista.length === 3 && r.lista[0].nume === "ALFA PLAST S.R.L." && r.lista[0].vol[2026] === 1200 && r.lista[0].firme === 2, r.lista[0]);
bine("termenul lui pe grup e media ponderată a celor două firme: (36000+9000)/900 = 50", r.lista[0].termen[2026] === 50);
bine("ordonat descrescător după volumul din 2026", r.lista.map((x) => x.vol[2026]).join() === "1200,1000,10");
bine("furnizorul fără fișă are volum, dar nu are termen", r.lista[2].termen[2026] === null && r.lista[2].faraFisa === true);
bine("totalul: volum 2210 și termen (36000+9000+30000)/1900 = 39", r.total.vol[2026] === 2210 && r.total.termen[2026] === 39, r.total);
r = RF.aduna(cache, { an: 2025 });
bine("pe 2025 ordinea se schimbă: Beta întâi", r.an === 2025 && r.lista[0].nume === "BETA FOLII S.A." && r.lista[0].termen[2025] === 45);
r = RF.aduna(cache, { firma: "2", an: 2026 });
bine("pe o singură firmă rămân doar rândurile ei", r.lista.length === 1 && r.lista[0].vol[2026] === 300 && r.lista[0].termen[2026] === 30);
bine("fără nimic calculat încă nu cade", RF.aduna(null, {}).lista.length === 0);

console.log(esecuri ? "\n" + esecuri + " ESEC(URI)\n" : "\nToate verificările au trecut.\n");
process.exit(esecuri ? 1 : 0);
