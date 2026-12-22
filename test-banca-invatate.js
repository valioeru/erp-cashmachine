"use strict";
// Ce învață Banca din ce face omul (lib/banca-invatate.js). Partea de chei, fără bază de date.
const BI = require("./lib/banca-invatate");
let esecuri = 0;
const bine = (nume, ok, ce) => { console.log(`  ${ok ? "ok    " : "ESEC  "} ${nume}${ok ? "" : "  -> " + JSON.stringify(ce)}`); if (!ok) esecuri++; };
const t = (o) => Object.assign({ firma_id: 1, suma: -100, tip: "Plata", descriere: "Plata OP: Fact 191 — furnizor srl [REF1]", partener_nume: "FURNIZOR PROBA SRL", partener_cui: "", partener_iban: "" }, o);

console.log("\n1. Cheia tranzacției „la fel”");
bine("altă sumă, altă factură, altă referință: aceeași cheie", BI.cheieNota(t({})) === BI.cheieNota(t({ suma: -55.5, descriere: "Plata OP: Fact 207 — furnizor srl [REF9] (2)" })) && BI.cheieNota(t({})) !== "");
bine("încasarea și plata nu sunt la fel", BI.cheieNota(t({})) !== BI.cheieNota(t({ suma: 100 })));
bine("alt fel de operațiune nu e la fel", BI.cheieNota(t({})) !== BI.cheieNota(t({ tip: "Card" })));
bine("altă firmă nu e la fel", BI.cheieNota(t({})) !== BI.cheieNota(t({ firma_id: 2 })));
bine("numele cu și fără SRL, cu litere mari sau mici, e același partener", BI.cheiePartener(t({})) === BI.cheiePartener(t({ partener_nume: "Furnizor Proba S.R.L." })), [BI.cheiePartener(t({})), BI.cheiePartener(t({ partener_nume: "Furnizor Proba S.R.L." }))]);
bine("IBAN-ul bate CUI-ul, CUI-ul bate numele", BI.cheiePartener(t({ partener_iban: "RO11BTRL0000000000000001", partener_cui: "123456" })).startsWith("iban:") && BI.cheiePartener(t({ partener_cui: "RO 123456" })) === "cui:123456");
bine("un CNP nu ajunge cheie", !/1900101123456/.test(BI.cheiePartener(t({ partener_cui: "1900101123456" }))));
bine("fără partener se ia descrierea fără numere", BI.cheieNota(t({ partener_nume: "", tip: "Dobanda", descriere: "Dobanda credit: Pentru creditul: D41CMLC240730001 Cr.termen M si L [D41ZTRF263360906]" })) === BI.cheieNota(t({ partener_nume: "", tip: "Dobanda", descriere: "Dobanda credit: Pentru creditul: D41CMLC240730001 Cr.termen M si L [D41ZTRF270000001]" })));
bine("fără partener și cu descriere prea scurtă nu se învață nimic", BI.cheieNota(t({ partener_nume: "", descriere: "Plata 12" })) === "");

console.log("\n2. Ce se dă înapoi");
const harta = new Map([[BI.cheieNota(t({})), { fel: "nota", debit: "628.03", credit: "@banca", operatiune: "banca_plata", partener_id: null, pus_de: "Stefania" }], [BI.cheiePart(t({})), { fel: "partener", partener_id: 77 }]]);
const n = BI.notaPentru(t({ suma: -9 }), harta, 1, "5121.BT");
bine("conturile învățate, cu contul de bancă al extrasului de acum", n && n.debit === "628.03" && n.credit === "5121.BT" && n.de === "Stefania", n);
bine("o tranzacție care nu e la fel nu primește nimic", BI.notaPentru(t({ partener_nume: "ALT FURNIZOR SRL" }), harta, 1, "5121.BT") === null);
bine("partenerul legat de mână se regăsește la următoarea plată către același nume", BI.partenerPentru(t({ suma: -1, descriere: "altceva" }), harta, 1) === 77 && BI.partenerPentru(t({ suma: 5 }), harta, 1) === null);

console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
process.exit(esecuri ? 1 : 0);
