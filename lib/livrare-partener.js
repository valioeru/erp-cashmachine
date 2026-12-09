"use strict";
// Ce se poate alege la „Livrare la" pentru un partener, citit din bază:
// adresele lui de livrare și persoanele de contact (lib/livrare-la.js face
// socoteala, fără bază). Folosit de avize; comenzile au aceeași citire în
// modules/comenzi.js (livrareLaPartener).
const db = require("./db");
const LL = require("./livrare-la");

async function optiuni(partenerId) {
  const id = Number(partenerId) || 0;
  if (!(id > 0)) return null;
  const p = await db
    .prepare("SELECT id, nume, adresa, localitate, judet, adresa_livrare, livrare_contact, livrare_telefon, persoana_contact, telefon, email FROM parteneri WHERE id = ?")
    .get(id);
  if (!p) return null;
  const contacte = await db
    .prepare("SELECT nume, functie, telefon, email FROM mk_contacte WHERE partener_id = ? AND COALESCE(activ, 1) = 1 ORDER BY id")
    .all(id)
    .catch(() => []);
  const alteAdrese = await require("./adrese-livrare").alePartenerului(id).catch(() => []);
  return LL.optiuni(p, contacte, alteAdrese);
}

// Livrarea cu care pornește un aviz: a comenzii lui, dacă are una cu adresă
// sau persoană scrisă; altfel cea obișnuită a clientului.
async function pentruAviz({ partenerId, comandaId }) {
  const unRand = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (Number(comandaId) > 0) {
    const c = await db.prepare("SELECT livrare_adresa, livrare_contact, livrare_telefon FROM comenzi WHERE id = ?").get(Number(comandaId)).catch(() => null);
    if (c && (unRand(c.livrare_adresa) || unRand(c.livrare_contact))) {
      return { adresa: unRand(c.livrare_adresa), contact: unRand(c.livrare_contact), telefon: unRand(c.livrare_telefon), sursa: "comanda" };
    }
  }
  const o = await optiuni(partenerId).catch(() => null);
  const im = (o && o.implicit) || {};
  return { adresa: unRand(im.livrare_adresa), contact: unRand(im.livrare_contact), telefon: unRand(im.livrare_telefon), sursa: "client" };
}

module.exports = { optiuni, pentruAviz };
