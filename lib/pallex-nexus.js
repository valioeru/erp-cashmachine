"use strict";
// Clientul Pall-Ex Nexus RestAPI (specificația „Pall-Ex Group Nexus Rest API
// Spec v2.2.3", 11.07.2026, primită de la Vali pe 16.12.2026).
//
//   TEST:      https://s-nexus-rest-api-test.pallex.com/v1
//   PRODUCȚIE: https://rest-api-nexus.pallex.com/v1
//
// Autentificare: POST /account/login { username, password } → bearerToken
// (1 oră) + refreshToken (24 h); POST /account/refresh { refreshToken } → un
// bearerToken nou. Userul de API e special („Customer RestAPI username") și îl
// dă doar Pall-Ex Group IT — cerut la suport.it@pallex.ro pe 16.12.2026.
//
// Datele de acces stau DOAR în variabilele serviciului de pe Render, puse de
// Vali: PALLEX_API_URL, PALLEX_API_USER, PALLEX_API_PAROLA. Nu se scriu în cod,
// în bază sau în loguri.
//
// Deocamdată: autentificarea și citirea (lookups, partide). Crearea partidei
// din aviz (POST /Consignments) se leagă după ce avem userul de test și am
// citit serviciile, tipurile de palet și orașele valabile pentru România.

const URL_TEST = "https://s-nexus-rest-api-test.pallex.com/v1";

const cfg = () => ({
  url: String(process.env.PALLEX_API_URL || "").trim().replace(/\/+$/, ""),
  user: String(process.env.PALLEX_API_USER || "").trim(),
  parola: String(process.env.PALLEX_API_PAROLA || ""),
});
const configurat = () => {
  const c = cfg();
  return Boolean(c.url && c.user && c.parola);
};

let jeton = null; // { bearer, refresh, bearerLa, refreshLa } — doar în memorie

async function apel(cale, { metoda = "GET", corp, bearer } = {}) {
  const c = cfg();
  const r = await fetch(c.url + cale, {
    method: metoda,
    headers: Object.assign({ Accept: "application/json" }, corp ? { "Content-Type": "application/json" } : {}, bearer ? { Authorization: "Bearer " + bearer } : {}),
    body: corp ? JSON.stringify(corp) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let date = null;
  try { date = text ? JSON.parse(text) : null; } catch (_) { date = null; }
  if (!r.ok) {
    const e = new Error(`Pall-Ex Nexus ${metoda} ${cale}: ${r.status} ${(date && (date.detail || date.title)) || text.slice(0, 200)}`);
    e.status = r.status;
    e.date = date;
    throw e;
  }
  return date;
}

async function login() {
  const c = cfg();
  const d = await apel("/account/login", { metoda: "POST", corp: { username: c.user, password: c.parola } });
  if (!d || !d.bearerToken) throw new Error("Pall-Ex Nexus: autentificarea n-a întors un jeton.");
  jeton = { bearer: d.bearerToken, refresh: d.refreshToken, bearerLa: Date.now(), refreshLa: Date.now() };
  return jeton;
}

async function bearerValid() {
  if (!configurat()) throw new Error("Pall-Ex Nexus nu e configurat: lipsesc PALLEX_API_URL / PALLEX_API_USER / PALLEX_API_PAROLA pe Render.");
  const ora = 55 * 60 * 1000;
  if (jeton && Date.now() - jeton.bearerLa < ora) return jeton.bearer;
  if (jeton && jeton.refresh && Date.now() - jeton.refreshLa < 23 * 3600 * 1000) {
    try {
      const d = await apel("/account/refresh", { metoda: "POST", corp: { refreshToken: jeton.refresh } });
      if (d && d.bearerToken) {
        jeton.bearer = d.bearerToken;
        jeton.bearerLa = Date.now();
        return jeton.bearer;
      }
    } catch (_) { /* cade pe login */ }
  }
  return (await login()).bearer;
}

// Un apel autentificat; la 401 se reface jetonul o dată.
async function cere(cale, opt = {}) {
  try {
    return await apel(cale, Object.assign({}, opt, { bearer: await bearerValid() }));
  } catch (e) {
    if (e.status !== 401) throw e;
    jeton = null;
    return apel(cale, Object.assign({}, opt, { bearer: await bearerValid() }));
  }
}

// Verificare la prima configurare: login + câteva liste (servicii, tipuri de palet).
async function verifica() {
  const t = await login();
  const rez = { ok: Boolean(t.bearer), url: cfg().url, test: cfg().url === URL_TEST };
  for (const [k, cale] of [["servicii", "/services"], ["paleti", "/palletTypes"]]) {
    try {
      const d = await cere(cale);
      rez[k] = Array.isArray(d) ? d.length : d && Array.isArray(d.data) ? d.data.length : "?";
    } catch (e) {
      rez[k] = "eroare: " + e.message.slice(0, 120);
    }
  }
  return rez;
}

module.exports = { URL_TEST, configurat, cere, verifica, _reset: () => { jeton = null; } };
