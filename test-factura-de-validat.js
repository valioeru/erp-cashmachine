"use strict";
// Cine primește pop-up la factura nouă de validat (Vali, 03.12.2026: „Gabi să
// primească și ea pop-up când are facturi noi de aprobat").
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://postgres@127.0.0.1:5433/erp";
const fs = require("fs");
const path = require("path");
const A = require("./lib/anunturi");
let ok = 0, rau = 0;
const egal = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) ok++; else { rau++; console.log("NU:", m, "=>", JSON.stringify(a), "≠", JSON.stringify(b)); } };
const oameni = [
  { id: 1, rol: "admin", sectiuni: "" },
  { id: 2, rol: "financiar" },
  { id: 3, rol: "achizitii", sectiuni: "/avize, /facturi" },   // bifa „Facturare", ca Gabi
  { id: 4, rol: "vanzari", sectiuni: "/crm" },
  { id: 5, rol: "financiar", activ: 0 },
  { id: 6, rol: "vanzari", sectiuni: "/facturi" },
];
egal(A.validatoriDin(oameni, 4), [2, 3, 6], "financiarul și cine are bifa Facturare; nu adminul, nu agentul simplu, nu contul oprit");
egal(A.validatoriDin(oameni, 6), [2, 3], "cel care a făcut factura nu-și primește propriul anunț");
egal(A.validatoriDin([], 1), [], "fără oameni, nimic");
const com = fs.readFileSync(path.join(__dirname, "modules", "comenzi.js"), "utf8");
egal((com.match(/facturaDeValidat\(\{ facturaId, user: ctx\.user \}\)/g) || []).length, 2, "amândouă drumurile de facturare din comandă anunță");
console.log(`${ok} verificări bune, ${rau} greșite`);
process.exit(rau ? 1 : 0);
