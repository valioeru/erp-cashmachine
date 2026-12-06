"use strict";
// Cererile venite prin formularul de pe cashmachine.ro ajung task în ERP.
//
// CEREREA LUI VALI, 06.12.2026: „pune ca și task la unul din agenții de
// vânzări în ERP, cu prioritate maximă, și să apară pop-up că a primit o
// cerere de pe site la care să răspundă azi. Dacă nu e o cerere de vânzări să
// meargă la Mirella, tot task cu prioritate de răspuns azi."
//
// CUM VINE. Site-ul (contact.php, pe găzduirea ROMARG) trimite cererea, de la
// server la server, la POST /api/cerere-site, cu o cheie pe care o știu doar
// el și ERP-ul. Aici stă doar amprenta cheii (SHA-256), nu cheia: cine citește
// codul nu poate trimite cereri false.
//
// CINE O PRIMEȘTE. „Altceva" (singura alegere din formular care nu e de
// vânzare) merge la Mirella. Restul merg la agenții de vânzări, pe rând: o ia
// cel care a primit cel mai demult o cerere de pe site. Dacă nu se găsește
// omul (nicio Mirella activă, niciun agent activ), cererea merge la un
// administrator — nu se pierde.
const crypto = require("crypto");

const AMPRENTA_CHEIE = "9fd0a6f98c6c877f5df440c45674993c2b9b5c9374be34036e9b05dcf7ef1d80";

const text = (v, max) => String(v === null || v === undefined ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, max || 500);

function cheieBuna(cheie) {
  const a = crypto.createHash("sha256").update(String(cheie || "")).digest();
  const b = Buffer.from(AMPRENTA_CHEIE, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Alegerile din formular, în română și engleză. Tot ce nu e „Altceva" e vânzare.
function eVanzare(subiect) {
  return !/^\s*(altceva|something else|other)\b/i.test(String(subiect || ""));
}

// Ziua de azi la București, nu la UTC: o cerere de la 00:30 e de azi.
function aziBucuresti(acum) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit" }).format(acum || new Date());
}

function curata(b) {
  b = b || {};
  return {
    nume: text(b.nume, 120), firma: text(b.firma, 160), email: text(b.email, 160), telefon: text(b.telefon, 40),
    subiect: text(b.subiect, 120), mesaj: text(b.mesaj, 5000), limba: b.limba === "en" ? "en" : "ro",
  };
}

function cheieGrup(c, zi) {
  return "site-" + crypto.createHash("sha1").update([zi, c.email.toLowerCase(), c.mesaj].join("\n")).digest("hex").slice(0, 20);
}

function textTask(c) {
  const cine = c.firma ? c.nume + " (" + c.firma + ")" : c.nume;
  const randuri = [
    "Cerere primită prin formularul de pe cashmachine.ro. De răspuns AZI.",
    "",
    "Nume: " + c.nume,
    c.firma ? "Firma: " + c.firma : null,
    "Email: " + c.email,
    c.telefon ? "Telefon: " + c.telefon : null,
    c.subiect ? "Ce îl interesează: " + c.subiect : null,
    c.limba === "en" ? "Limba: engleză (a scris de pe varianta în engleză a site-ului)" : null,
    "",
    "Mesajul:",
    c.mesaj,
  ].filter((x) => x !== null);
  return { titlu: ("Cerere de pe site: " + cine).slice(0, 200), descriere: randuri.join("\n") };
}

async function alegeOm(db, vanzare) {
  if (vanzare) {
    const a = await db.prepare(
      `SELECT u.id, u.nume FROM utilizatori u
        WHERE u.activ = 1 AND u.rol = 'vanzari'
        ORDER BY COALESCE((SELECT MAX(t.id) FROM taskuri t WHERE t.atribuit_lui = u.id AND t.cerere_site IS NOT NULL), 0), u.id
        LIMIT 1`
    ).get();
    if (a) return a;
  } else {
    const m = await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1 AND nume ILIKE 'mirel%' ORDER BY id LIMIT 1").get();
    if (m) return m;
  }
  return (await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1 AND rol = 'admin' ORDER BY id LIMIT 1").get()) || null;
}

// Scrie taskul și lasă pop-up-ul. Aceeași cerere trimisă de două ori în
// aceeași zi (omul apasă iar, site-ul reîncearcă) nu face două taskuri.
async function primeste(db, corp, acum) {
  const c = curata(corp);
  if (!c.nume || !c.mesaj || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) return { ok: false, eroare: "cerere incompletă" };
  const zi = aziBucuresti(acum);
  const grup = cheieGrup(c, zi);
  const exista = await db.prepare("SELECT id, atribuit_lui FROM taskuri WHERE cerere_site = ? ORDER BY id LIMIT 1").get(grup);
  if (exista) return { ok: true, task: Number(exista.id), dublura: true };
  const vanzare = eVanzare(c.subiect);
  const om = await alegeOm(db, vanzare);
  const t = textTask(c);
  const r = await db.prepare(
    `INSERT INTO taskuri (titlu, descriere, tip, prioritate, status, scadenta, atribuit_lui, cerere_site)
     VALUES (?, ?, 'email', 'urgenta', 'deschis', ?, ?, ?) RETURNING id`
  ).get(t.titlu, t.descriere, zi, om ? om.id : null, grup);
  const id = Number(r.id);
  if (om) {
    try {
      await require("./anunturi").pune({
        utilizatorId: om.id,
        titlu: "Ai primit o cerere de pe site",
        mesaj: "De la " + (c.firma ? c.nume + " (" + c.firma + ")" : c.nume) + (c.subiect ? " — " + c.subiect : "") + ". Trebuie să răspunzi azi. Taskul e la tine, cu prioritate urgentă.",
        legatura: "/taskuri/" + id,
        etichetaLegatura: "Deschide cererea",
        cheie: "cerere-site-" + id,
      });
    } catch (e) { /* taskul rămâne chiar dacă pop-up-ul nu s-a putut scrie */ }
  }
  return { ok: true, task: id, catre: om ? om.nume : null, vanzare };
}

module.exports = { cheieBuna, eVanzare, aziBucuresti, curata, cheieGrup, textTask, alegeOm, primeste };
