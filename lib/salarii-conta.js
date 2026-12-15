"use strict";
// STATELE DE SALARII DIN SMARTBILL CONTA, ADUSE ÎN ERP (Vali, 15.12.2026: „statele de salarii importă-le din
// Conta automat după 25 ale lunii, dacă sunt gata; verifică zilnic între 25 și ultima zi din lună").
//
// Conta nu dă statele prin API-ul public, deci le citește un agent programat, din pagina „State de salarii", și
// le predă aici: totalurile lunii (zile lucrate, câți salariați, cost total, nete, CAS, sănătate, impozit, CAM) și,
// pe fiecare salariat, brutul, reținerile și netul. Aici se țin DOAR nume și sume: niciun CNP, nicio serie de
// contract. Orice șir de 13 cifre care ar ajunge în date e aruncat înainte de scriere.
//
// „Definitiv" = statul e BLOCAT în Conta. Unul nedefinitiv se poate rescrie la următoarea citire; unul definitiv
// se mai rescrie doar tot cu unul definitiv (dacă a fost deblocat și refăcut acolo).
const db = require("./db");

const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => {
  const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const bani = (v) => Math.round(nr(v) * 100) / 100;
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
const eLuna = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(text(s));
const areCnp = (s) => /\d{13}/.test(String(s == null ? "" : s).replace(/[\s.-]/g, ""));

// Numele, făcut de comparat: fără diacritice, litere mici, cuvintele în ordine alfabetică („OERU VALENTIN" = „Valentin Oeru").
const cheieNume = (s) =>
  text(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]+/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");

// Ce s-a adus până acum, cel mai nou întâi.
async function lista({ firma } = {}) {
  const f = nr(firma);
  return db
    .prepare(`SELECT s.*, f.nume AS firma FROM salarii_state_conta s LEFT JOIN firme f ON f.id = s.firma_id ${f ? "WHERE s.firma_id = ?" : ""} ORDER BY s.luna DESC, s.firma_id`)
    .all(...(f ? [f] : []))
    .catch(() => []);
}

async function stat(firma, luna) {
  return db.prepare("SELECT * FROM salarii_state_conta WHERE firma_id = ? AND luna = ?").get(nr(firma), text(luna)).catch(() => null);
}

// Predarea unui stat citit din Conta.
// { firma, luna: "2026-12", zile, salariati, cost_total, nete, cas, cass, impozit, cas_angajator, cam, definitiv,
//   angajati: [{ nume, functie, brut, cas, cass, impozit, net }], user }
async function importa(d = {}) {
  const firma = nr(d.firma);
  const luna = text(d.luna);
  if (!firma || !(await db.prepare("SELECT id FROM firme WHERE id = ?").get(firma).catch(() => null))) return { ok: false, eroare: "Firma nu există." };
  if (!eLuna(luna)) return { ok: false, eroare: "Luna se scrie aaaa-ll (de exemplu 2026-12)." };
  const total = { zile: Math.round(nr(d.zile)), salariati: Math.round(nr(d.salariati)), cost_total: bani(d.cost_total), nete: bani(d.nete), cas: bani(d.cas), cass: bani(d.cass), impozit: bani(d.impozit), cas_angajator: bani(d.cas_angajator), cam: bani(d.cam) };
  if (!(total.cost_total > 0) || !(total.nete > 0)) return { ok: false, eroare: "Statul n-are costul total sau netul: nu se aduce un stat gol." };
  if (total.nete > total.cost_total) return { ok: false, eroare: "Netul e mai mare decât costul total: cifrele sunt încurcate, nu s-a scris nimic." };
  const definitiv = d.definitiv === true || d.definitiv === 1 || text(d.definitiv) === "1" ? 1 : 0;
  const vechi = await stat(firma, luna);
  if (vechi && nr(vechi.definitiv) === 1 && !definitiv) return { ok: false, eroare: `Statul pe ${luna} e deja adus ca definitiv (blocat în Conta); nu se rescrie cu unul nedefinitiv.` };

  const angajatiErp = await db.prepare("SELECT id, nume, firma_id FROM angajati").all().catch(() => []);
  const dupaNume = new Map();
  for (const a of angajatiErp) {
    const k = cheieNume(a.nume);
    if (!k) continue;
    // La nume egale are întâietate angajatul firmei statului.
    if (!dupaNume.has(k) || Number(a.firma_id) === firma) dupaNume.set(k, a);
  }
  const randuri = Array.isArray(d.angajati) ? d.angajati : [];
  const potriviti = [];
  const nepotriviti = [];
  const respinse = [];
  for (const r of randuri) {
    const nume = text(r && r.nume);
    if (!nume) continue;
    // Niciun CNP nu intră în ERP, nici din greșeală.
    if (areCnp(nume) || areCnp(r.functie)) { respinse.push("un rând cu un șir de 13 cifre în nume sau funcție"); continue; }
    const brut = bani(r.brut), net = bani(r.net);
    if (!(brut > 0) || !(net > 0) || net > brut) { respinse.push(`${nume}: brut ${brut}, net ${net}`); continue; }
    const a = dupaNume.get(cheieNume(nume));
    if (!a) { nepotriviti.push(nume); continue; }
    const are = await db.prepare("SELECT id FROM salarii WHERE angajat_id = ? AND luna = ?").get(a.id, luna).catch(() => null);
    if (are) await db.prepare("UPDATE salarii SET salariu_brut = ?, bonusuri = 0, deduceri = 0, cas = ?, cass = ?, impozit = ?, salariu_net = ? WHERE id = ?").run(brut, bani(r.cas), bani(r.cass), bani(r.impozit), net, are.id);
    else await db.prepare("INSERT INTO salarii (angajat_id, luna, salariu_brut, bonusuri, deduceri, cas, cass, impozit, salariu_net, platit) VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?, 0)").run(a.id, luna, brut, bani(r.cas), bani(r.cass), bani(r.impozit), net);
    potriviti.push(a.nume);
  }

  await db.prepare("DELETE FROM salarii_state_conta WHERE firma_id = ? AND luna = ?").run(firma, luna);
  await db
    .prepare("INSERT INTO salarii_state_conta (firma_id, luna, zile, salariati, cost_total, nete, cas, cass, impozit, cas_angajator, cam, definitiv, pe_angajati, nepotriviti, importat_la, importat_de) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(firma, luna, total.zile, total.salariati, total.cost_total, total.nete, total.cas, total.cass, total.impozit, total.cas_angajator, total.cam, definitiv, potriviti.length, nepotriviti.join("; ").slice(0, 900) || null, acum(), (d.user && d.user.nume) || null);
  console.log(`[salarii-conta] statul ${luna}, firma ${firma}: ${definitiv ? "definitiv" : "nedefinitiv"}, cost ${total.cost_total}, ${potriviti.length} salariați scriși, ${nepotriviti.length} negăsiți în ERP`);
  return { ok: true, firma, luna, definitiv, total, potriviti: potriviti.length, nepotriviti, respinse, rescris: Boolean(vechi) };
}

module.exports = { importa, lista, stat, cheieNume, areCnp };
