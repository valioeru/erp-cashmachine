"use strict";
// AWB-ul curierului (Pall-Ex, Sameday), făcut de lângă aviz.
//
// Vali, 16.12.2026: „La generare aviz lângă apare și generare AWB Pall-Ex sau
// ce s-a ales în comandă." Curierul vine din „Cum se face livrarea?" de pe
// comanda avizului (lib/livrare-mod.js).
//
// AWB-ul se ține ca o cursă de transport (transport_curse, cu aviz_id și
// curier): de acolo îl ia deja foaia avizului ca să-l tipărească cu codul de
// bare (modules/avize.js, awbAviz), iar costul din cotația comenzii rămâne
// costul estimat al cursei.
//
// Până vin datele de acces la API-uri (Pall-Ex Nexus RestAPI — cerute la
// suport.it@pallex.ro pe 16.12.2026; Sameday eAWB), partida se face în portalul
// curierului, iar numărul ei se scrie aici. Cu API-ul, butonul o va trimite
// direct (lib/pallex-nexus.js).

const db = () => require("./db");
const LM = require("./livrare-mod");

const PORTAL = {
  pallex: { nume: "MyNexus", url: "https://mynexus.pallex.com/Consignments/Create", ce: "numărul partidei de marfă (ex. 000001137012)" },
  sameday: { nume: "eAWB Sameday", url: "https://eawb.sameday.ro/", ce: "numărul AWB-ului" },
};

const nr = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const unRand = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n || 200);

// Comanda avizului și curierul ales pe ea; null dacă avizul n-are comandă sau curier.
async function deLaAviz(aviz) {
  if (!aviz || !nr(aviz.comanda_id) || Number(aviz.anulat) === 1) return null;
  const c = await db()
    .prepare("SELECT id, numar, partener_id, livrare_mod, livrare_adresa, livrare_contact, livrare_telefon, transport_cost FROM comenzi WHERE id = ?")
    .get(nr(aviz.comanda_id))
    .catch(() => null);
  if (!c || !LM.eCurier(c.livrare_mod)) return null;
  const existent = await db()
    .prepare("SELECT id, awb, awb_de, awb_la FROM transport_curse WHERE aviz_id = ? AND stare <> 'anulata' ORDER BY id DESC LIMIT 1")
    .get(aviz.id)
    .catch(() => null);
  return { comanda: c, curier: c.livrare_mod, nume: LM.numeCurier(c.livrare_mod), portal: PORTAL[c.livrare_mod], existent: existent || null };
}

// AWB-ul e un cod de curier: litere, cifre, cratimă; 4–40 de semne.
function curata(awb) {
  const a = unRand(awb, 60).replace(/\s/g, "").toUpperCase();
  return /^[A-Z0-9-]{4,40}$/.test(a) ? a : "";
}

// Scrie (sau înlocuiește) AWB-ul avizului.
async function salveaza(aviz, awb, user) {
  const x = await deLaAviz(aviz);
  if (!x) return { ok: false, eroare: "Avizul n-are o comandă trimisă cu Pall-Ex sau Sameday." };
  const cod = curata(awb);
  if (!cod) return { ok: false, eroare: `Scrie ${x.portal.ce}: doar litere, cifre sau cratimă.` };
  const cine = (user && user.nume) || null;
  if (x.existent) {
    await db()
      .prepare("UPDATE transport_curse SET awb = ?, awb_de = ?, awb_la = to_char(now(), 'YYYY-MM-DD HH24:MI') WHERE id = ?")
      .run(cod, cine, x.existent.id);
  } else {
    await db()
      .prepare(
        `INSERT INTO transport_curse (sursa, comanda_id, client, adresa, cost_estimat, awb, stare, curier, aviz_id, awb_de, awb_la, alocata_de, alocata_la, observatii)
         VALUES ('depozit', ?, ?, ?, ?, ?, 'alocata', ?, ?, ?, to_char(now(), 'YYYY-MM-DD HH24:MI'), ?, to_char(now(), 'YYYY-MM-DD HH24:MI'), ?)`
      )
      .run(
        x.comanda.id,
        aviz.client_nume || null,
        aviz.livrare_adresa || x.comanda.livrare_adresa || null,
        Number(x.comanda.transport_cost) > 0 ? Number(x.comanda.transport_cost) : null,
        cod,
        x.curier,
        aviz.id,
        cine,
        cine,
        `AWB ${x.nume} de la avizul ${aviz.serie} ${aviz.numar}`
      );
  }
  return { ok: true, awb: cod, curier: x.nume };
}

// Cutia din bara foii avizului (nu se tipărește).
async function bara(aviz, actiune) {
  const x = await deLaAviz(aviz).catch(() => null);
  if (!x) return "";
  const esc = require("./render").esc;
  const adresa = unRand(aviz.livrare_adresa || x.comanda.livrare_adresa, 400);
  const contact = [unRand(aviz.livrare_contact || x.comanda.livrare_contact, 120), unRand(aviz.livrare_telefon || x.comanda.livrare_telefon, 60)].filter(Boolean).join(" · ");
  const nexus = require("./pallex-nexus").configurat() && x.curier === "pallex";
  return ` <details data-awb-curier="${esc(x.curier)}" style="display:inline-block;vertical-align:top;text-align:left"${x.existent ? "" : " open"}>
      <summary style="cursor:pointer"><strong>${x.existent ? `AWB ${esc(x.nume)}: ${esc(x.existent.awb || "")} — schimbă` : `Generează AWB ${esc(x.nume)}`}</strong></summary>
      <div style="min-width:340px;max-width:560px;padding:8px 0;display:grid;gap:6px">
        <div style="font-size:13px">${nexus ? "" : `1. Fă partida în <a href="${esc(x.portal.url)}" target="_blank" rel="noopener">${esc(x.portal.nume)}</a> cu datele de mai jos.`}</div>
        <div style="font-size:13px;background:#f6f7f9;border-radius:6px;padding:6px 8px">
          <b>${esc(aviz.client_nume || "")}</b><br>${esc(adresa || "— fără adresă de livrare —")}${contact ? "<br>" + esc(contact) : ""}
          <br>Comanda ${esc(x.comanda.numar || "#" + x.comanda.id)} · aviz ${esc(aviz.serie)} ${esc(String(aviz.numar))} — scrie-l la „Ref. client"
        </div>
        <form method="post" action="${esc(actiune)}" style="display:flex;gap:6px;align-items:center">
          <span style="font-size:13px">2.</span>
          <input name="awb" value="${esc((x.existent && x.existent.awb) || "")}" placeholder="${esc(x.portal.ce)}" maxlength="60" required style="flex:1">
          <button type="submit" data-salveaza-awb>Pune AWB-ul pe aviz</button>
        </form>
      </div>
    </details>`;
}

module.exports = { PORTAL, deLaAviz, curata, salveaza, bara };
