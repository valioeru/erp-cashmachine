"use strict";
// Factura trimisă clientului pe email, de agent, de pe adresa lui.
//
// CEREREA LUI VALI, 03.12.2026, cu poza facturii deschise de un agent: „să
// aibă aici buton de trimite către client; dacă are mai multe adrese să aleagă
// pe ce adresă și trimite agentul de pe emailul lui, inclusiv cu text, subiect".
//
// Aici e partea fără bază de date: adresele dintre care se alege, subiectul și
// textul propuse, curățarea destinatarilor. Rutele sunt în modules/facturi.js.
// Emailul pleacă prin lib/mail.js (trimiteDeLa) — din căsuța agentului, deci
// ajunge și în Trimise la el — cu PDF-ul fiscal din SmartBill atașat.

const text = (v) => String(v == null ? "" : v).trim();
const E_ADRESA = /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]+$/;
const eAdresa = (s) => E_ADRESA.test(text(s));

// Adresele clientului, fără dubluri: întâi a firmei (câmpul poate ține mai
// multe, despărțite prin virgulă), apoi ale oamenilor de contact.
//   partener — { email, persoana_contact }
//   contacte — [{ nume, functie, email }]
function adrese(partener, contacte) {
  const out = [];
  const vazut = new Set();
  const pune = (adresa, cine) => {
    const a = text(adresa).toLowerCase();
    if (!eAdresa(a) || vazut.has(a)) return;
    vazut.add(a);
    out.push({ adresa: a, cine: text(cine) });
  };
  for (const a of text(partener && partener.email).split(/[,;\s]+/)) pune(a, "adresa firmei");
  for (const c of contacte || []) pune(c && c.email, [text(c && c.nume), text(c && c.functie)].filter(Boolean).join(", "));
  return out;
}

// Destinatarii scriși în formular: cei bifați plus ce s-a scris de mână.
function destinatari(bifate, scrise) {
  const toate = [].concat(bifate || []).concat(text(scrise).split(/[,;\s]+/));
  return [...new Set(toate.map((x) => text(x).toLowerCase()).filter(eAdresa))];
}

const dataRo = (s) => {
  const m = text(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
const bani = (v) => (Number(v) || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Numele facturii așa cum îl știe clientul: cel fiscal, din SmartBill.
function numeFactura(f) {
  const s = text(f && f.smartbill_serie), n = text(f && f.smartbill_numar);
  if (s && n) return `${s} ${n}`;
  return [text(f && f.serie), text(f && f.numar)].filter(Boolean).join(" ");
}

// Subiectul și textul propuse; agentul le poate schimba înainte de trimitere.
//   f — factura (serie, număr, date); total — cu TVA; moneda; firma — cine emite;
//   agent — { nume, email_semnatura }; contact — numele omului, dacă se știe.
function propunere({ factura, total, moneda, firma, agent, contact }) {
  const nume = numeFactura(factura);
  const emitent = text(firma) || "Cash Machine SRL";
  const scadenta = dataRo(factura && factura.data_scadenta);
  const semnatura = text(agent && agent.email_semnatura) || `Cu stimă,\n${text(agent && agent.nume) || emitent}\n${emitent}`;
  const randuri = [
    contact ? `Bună ziua, ${text(contact)},` : "Bună ziua,",
    "",
    `Vă trimitem atașat factura ${nume}${dataRo(factura && factura.data_emiterii) ? " din " + dataRo(factura.data_emiterii) : ""}` +
      (Number(total) > 0 ? `, în valoare de ${bani(total)} ${text(moneda) || "lei"} (cu TVA)` : "") + ".",
    scadenta ? `Termenul de plată este ${scadenta}.` : "",
    "",
    "Pentru orice întrebare legată de factură sau de livrare, vă stau la dispoziție.",
    "",
    "Vă mulțumim!",
    "",
    semnatura,
  ];
  return {
    subiect: `Factura ${nume} — ${emitent}`,
    corp: randuri.filter((r, i) => !(r === "" && randuri[i - 1] === "")).join("\n").replace(/\n{3,}/g, "\n\n"),
  };
}

const numeFisier = (f) => `Factura-${numeFactura(f).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "ERP"}.pdf`;

module.exports = { adrese, destinatari, propunere, numeFactura, numeFisier, eAdresa };
