"use strict";
// CODUL LINIEI SCRISE DE MÂNĂ (servicii, transport, orice nu e în nomenclator)
//
// Vali, 20.12.2026: factura de servicii de administrare către SETSAIL (FCT-3548)
// n-a plecat — „SmartBill a răspuns cu eroare (400): Produsul … nu are codul
// specificat." Contul SmartBill cere cod la fiecare linie, iar o linie scrisă
// de mână n-avea de unde lua unul; până acum factura trebuia făcută din nou, cu
// un produs din nomenclator, adică serviciile nu se puteau factura deloc din
// ERP. Vali: „Fă asta generalizat, să pot emite facturi de servicii etc., să ia
// cod automat."
//
// Regula: linia fără produs primește singură un cod, făcut din denumirea ei —
// „SRV-" și șapte semne. Aceeași denumire dă mereu același cod (diacriticele,
// majusculele și semnele nu contează), deci același serviciu facturat lunar
// poartă același cod, iar două servicii diferite nu se amestecă. Linia cu produs
// rămâne cu codul produsului (lib/scan.js): aici nu se atinge nimic din ce are
// deja cod.
const crypto = require("crypto");

const PREFIX = "SRV-";

function cheie(denumire) {
  return String(denumire == null ? "" : denumire)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cod(denumire) {
  const k = cheie(denumire);
  if (!k) return "";
  const h = crypto.createHash("sha1").update(k).digest();
  // 5 octeți → până la 8 semne în baza 36; se iau 7, cu zerouri în față.
  const n = h.readUIntBE(0, 5).toString(36).toUpperCase().padStart(8, "0").slice(-7);
  return PREFIX + n;
}

const eAutomat = (c) => new RegExp("^" + PREFIX + "[0-9A-Z]{7}$").test(String(c || ""));

module.exports = { cod, cheie, eAutomat, PREFIX };
