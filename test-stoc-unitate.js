"use strict";
// Stoc la zi: marfa ținută în bucăți, produsul vândut la set (Vali, 17.12.2026: „la Produse e ok prețul,
// dar la Stoc la zi e de 100 de ori mai mic"). Nu era alt preț, ci altă unitate; pagina le scrie acum pe amândouă.
// Aici e doar regula care citește din denumire câte bucăți are unitatea produsului. Fără bază de date.
const Module = require("module");
const orig = Module._load;
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://test@127.0.0.1:5433/erp";
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const S = require("./modules/stoc-la-zi.js");
let esecuri = 0;
const egal = (d, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log((ok ? "  ok     " : "  ESEC   ") + d + (ok ? "" : "  -> " + JSON.stringify(a))); if (!ok) esecuri++; };
const B = S.bucatiPeUnitate;
egal("„100 buc/set” la un produs vândut la set: 100", B("Plic AWB C5 240 mm 175 mm 30 microni 100 buc/set CM", "set"), 100);
egal("pachet, cutie, cu punct sau cu „bucăți”", [B("Pungă 50 buc/pachet", "pachet"), B("Mănuși 200 buc./cutie", "cutie"), B("Saci 25 bucăți/rolă", "rola")], [50, 200, 25]);
egal("produsul vândut la bucată: nimic de transformat", B("Plic 100 buc/set", "buc"), 0);
egal("denumirea nu spune câte bucăți, sau spune pentru altă unitate: nimic (nu se ghicește)", [B("Folie 23 microni", "rola"), B("Saci 25 buc/rola", "set"), B("", "set"), B(null, null)], [0, 0, 0, 0]);
console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
process.exit(esecuri ? 1 : 0);
