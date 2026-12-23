"use strict";
// Anunțurile pentru un om anume: mesajul pop-up care îi apare în ERP, pe
// orice pagină ar fi, și rămâne până apasă „Am văzut".
//
// CEREREA LUI VALI, 02.12.2026: „După validare de către financiar, agentul
// primește un mesaj pop-up cu factura […] a fost validată și este gata."
//
// Primul folosit e cel de la validarea facturii (modules/facturi.js), dar
// mecanismul e general: oricine poate lăsa un anunț cu `pune`.
//
// CUM AJUNGE LA OM. Pagina (layout din lib/render.js) întreabă serverul la
// încărcare și apoi o dată pe minut, cât fila e la vedere, dacă omul are
// anunțuri nevăzute (GET /anunturi/ale-mele). Dacă are, le arată pe rând
// într-o fereastră peste pagină. „Am văzut" (sau deschiderea legăturii) îl
// marchează văzut; până atunci apare din nou la fiecare pagină — un anunț
// închis din greșeală nu se pierde.
//
// Un anunț nu se scrie de două ori: `cheie` (de exemplu „factura-validata-812")
// e unică pe om.

const db = () => require("./db");
const text = (v) => String(v === null || v === undefined ? "" : v).trim();
const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");

// Legătura unui anunț duce doar înăuntrul ERP-ului.
const legaturaBuna = (l) => (/^\/(?!\/)[^\s"'<>\\]*$/.test(text(l)) ? text(l) : null);

async function pune({ utilizatorId, titlu, mesaj, legatura, etichetaLegatura, cheie, deLa }) {
  const u = Number(utilizatorId);
  if (!(u > 0) || !text(titlu)) return 0;
  const r = await db().prepare(
    `INSERT INTO anunturi_utilizator (utilizator_id, titlu, mesaj, legatura, eticheta_legatura, cheie, de_la, creat_la)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM anunturi_utilizator WHERE utilizator_id = ? AND cheie = ? AND cheie IS NOT NULL)
     RETURNING id`
  ).get(u, text(titlu).slice(0, 200), text(mesaj).slice(0, 1000) || null, legaturaBuna(legatura), text(etichetaLegatura).slice(0, 60) || null,
    text(cheie).slice(0, 120) || null, Number(deLa) > 0 ? Number(deLa) : null, acum(), u, text(cheie).slice(0, 120) || null);
  return r && r.id ? Number(r.id) : 0;
}

async function nevazute(utilizatorId) {
  const u = Number(utilizatorId);
  if (!(u > 0)) return [];
  return db().prepare(
    "SELECT id, titlu, mesaj, legatura, eticheta_legatura, creat_la FROM anunturi_utilizator WHERE utilizator_id = ? AND vazut_la IS NULL ORDER BY id LIMIT 10"
  ).all(u).catch(() => []);
}

// Doar omul căruia îi e adresat îl poate marca văzut.
async function vazut(utilizatorId, id) {
  await db().prepare("UPDATE anunturi_utilizator SET vazut_la = ? WHERE id = ? AND utilizator_id = ? AND vazut_la IS NULL")
    .run(acum(), Number(id), Number(utilizatorId));
}

// ---------------------------------------------------------------------------
// Anunțul de la validarea facturii. Îl primesc agentul facturii și cel care a
// făcut-o (dacă sunt oameni diferiți) — nu și cel care a validat-o: el știe.
// `f` = factura (id, serie, numar, agent_id, creata_de), cu numărul din
// SmartBill dacă a plecat. Nu aruncă: validarea nu are voie să cadă din cauza
// unui anunț.
// ---------------------------------------------------------------------------
function destinatariFactura(f, validatorId) {
  return [...new Set([f && f.agent_id, f && f.creata_de].map(Number).filter((x) => x > 0 && x !== Number(validatorId)))];
}
function textFactura({ factura, client, validator, smartbill }) {
  const erp = [text(factura.serie) || "FCT", text(factura.numar)].filter(Boolean).join(" ");
  const fiscal = smartbill && text(smartbill.numar) ? [text(smartbill.serie), text(smartbill.numar)].filter(Boolean).join(" ") : "";
  const nume = fiscal || erp;
  return {
    titlu: `Factura ${nume} a fost validată`,
    mesaj: `Factura ${nume}${client ? " pentru " + text(client) : ""} a fost validată${validator ? " de " + text(validator) : ""} și e gata: o poți deschide, tipări sau descărca.` +
      (fiscal ? "" : " Încă nu are număr din SmartBill; foaia din ERP poartă numărul " + erp + "."),
  };
}
async function facturaValidata({ factura, validator }) {
  try {
    const catre = destinatariFactura(factura, validator && validator.id);
    if (!catre.length) return 0;
    const f = await db().prepare(
      "SELECT f.id, f.serie, f.numar, f.smartbill_serie, f.smartbill_numar, p.nume AS client FROM facturi f LEFT JOIN parteneri p ON p.id = f.partener_id WHERE f.id = ?"
    ).get(Number(factura.id));
    if (!f) return 0;
    const t = textFactura({ factura: f, client: f.client, validator: validator && validator.nume, smartbill: { serie: f.smartbill_serie, numar: f.smartbill_numar } });
    let n = 0;
    for (const u of catre) {
      if (await pune({ utilizatorId: u, titlu: t.titlu, mesaj: t.mesaj, legatura: `/facturi/${f.id}`, etichetaLegatura: "Deschide factura", cheie: `factura-validata-${f.id}`, deLa: validator && validator.id })) n++;
    }
    return n;
  } catch (e) {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Bucata de pagină: stilul și scriptul care aduc și arată anunțurile. Intră în
// layout doar pentru omul autentificat. Textele se pun cu textContent — ce a
// scris altcineva într-un anunț nu ajunge niciodată HTML.
// ---------------------------------------------------------------------------
// 16.12.2026: „Mesajele trimise către colegi să apară pop-up direct pe
// ecranul lor”: întrebarea merge la 15 secunde (era un minut) și și când fila
// nu e la vedere; atunci, dacă omul a dat voie, apare notificarea browserului
// (peste orice program), iar fereastra din pagină îl așteaptă când revine.
const LA_CAT_TIMP = 15000;
function inPagina() {
  return `<style>
.anunt-fundal{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5000;padding:16px}
.anunt-cutie{background:#fff;color:#111;border-radius:12px;max-width:460px;width:100%;padding:22px 22px 18px;box-shadow:0 20px 50px rgba(0,0,0,.3);border-top:5px solid #1a7f4b}
.anunt-cutie h2{margin:0 0 8px;font-size:18px}
.anunt-cutie p{margin:0 0 6px;line-height:1.45}
.anunt-cand{color:#667085;font-size:12px}
.anunt-butoane{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:14px}
.anunt-cate{color:#667085;font-size:12px;margin-right:auto;align-self:center}
.anunt-jos{margin-top:12px;padding-top:10px;border-top:1px solid #eaecf0;font-size:12px;text-align:right}
.anunt-jos a{color:#667085}
[data-notificari-cate]{display:none;background:#b42318;color:#fff;border-radius:9px;font-size:11px;font-weight:600;line-height:18px;min-width:18px;padding:0 5px;text-align:center;margin-left:5px}
@media print{.anunt-fundal{display:none}}
/* Pe telefon, caseta omului din capul paginii se rupe pe două rânduri în loc să iasă din ecran. */
@media (max-width:640px){.userbox{flex-wrap:wrap;justify-content:flex-end;row-gap:6px;max-width:100%}.userbox-nume{white-space:normal}}
</style>
<script>
(function () {
  var coada = [], deschis = null, vazute = {};
  function marcheaza(id) { vazute[id] = 1; try { fetch("/anunturi/" + id + "/vazut", { method: "POST", credentials: "same-origin" }); } catch (e) {} }
  function arata() {
    if (deschis || !coada.length) return;
    var a = coada.shift();
    var f = document.createElement("div"); f.className = "anunt-fundal"; f.setAttribute("data-anunt", a.id);
    var c = document.createElement("div"); c.className = "anunt-cutie"; c.setAttribute("role", "alertdialog"); c.setAttribute("aria-modal", "true"); c.setAttribute("aria-labelledby", "anunt-titlu");
    var h = document.createElement("h2"); h.id = "anunt-titlu"; h.textContent = a.titlu || "";
    c.appendChild(h);
    if (a.mesaj) { var p = document.createElement("p"); p.textContent = a.mesaj; c.appendChild(p); }
    if (a.creat_la) { var k = document.createElement("div"); k.className = "anunt-cand"; // Ora e ținută în UTC; omul o vede pe ceasul lui.
      var d = new Date(String(a.creat_la).replace(" ", "T") + "Z");
      k.textContent = isNaN(d) ? String(a.creat_la) : d.toLocaleString("ro-RO", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); c.appendChild(k); }
    var b = document.createElement("div"); b.className = "anunt-butoane";
    if (coada.length) { var n = document.createElement("span"); n.className = "anunt-cate"; n.textContent = "mai " + (coada.length === 1 ? "e unul" : "sunt " + coada.length); b.appendChild(n); }
    function inchide() { marcheaza(a.id); f.remove(); deschis = null; arata(); }
    // Mai multe adunate (omul a lipsit o vreme): le poate închide pe toate deodată.
    if (coada.length) {
      var toate = document.createElement("button"); toate.type = "button"; toate.className = "btn secondary"; toate.textContent = "Am văzut toate";
      toate.onclick = function () { coada.forEach(function (x) { marcheaza(x.id); }); coada = []; inchide(); };
      b.appendChild(toate);
    }
    var ok = document.createElement("button"); ok.type = "button"; ok.className = "btn secondary"; ok.textContent = "Am văzut"; ok.onclick = inchide;
    b.appendChild(ok);
    if (a.legatura && a.legatura.charAt(0) === "/" && a.legatura.charAt(1) !== "/") {
      var l = document.createElement("a"); l.className = "btn"; l.href = a.legatura; l.textContent = a.eticheta_legatura || "Deschide";
      l.onclick = function () { marcheaza(a.id); };
      b.appendChild(l);
    }
    c.appendChild(b);
    // De aici se ajunge la pagina cu toate și la bifa care oprește pop-up-urile.
    var jos = document.createElement("div"); jos.className = "anunt-jos";
    var nt = document.createElement("a"); nt.href = "/notificari"; nt.textContent = "Toate notificările · oprește pop-up-urile";
    jos.appendChild(nt);
    if (window.Notification && Notification.permission === "default") {
      var vb = document.createElement("a"); vb.href = "#"; vb.setAttribute("data-anunt-voie", "1"); vb.style.marginRight = "12px";
      vb.textContent = "Arată-mi mesajele și când lucrez în alt program";
      vb.onclick = function (e) { e.preventDefault(); ceVoie(); vb.remove(); };
      jos.insertBefore(vb, nt);
    }
    c.appendChild(jos);
    f.appendChild(c); document.body.appendChild(f); deschis = f;
    try { ok.focus(); } catch (e) {}
  }
  // Notificarea browserului, când fila nu e la vedere (omul e în alt program
  // sau în altă filă). O singură dată pe anunț, chiar cu mai multe file deschise.
  function ceVoie() { try { if (window.Notification && Notification.permission === "default") Notification.requestPermission(); } catch (e) {} }
  function anuntatDeja(id) {
    try { var k = "anunt-notif-" + id; if (localStorage.getItem(k)) return true; localStorage.setItem(k, "1"); return false; } catch (e) { return false; }
  }
  function notifica(x) {
    try {
      if (!window.Notification || Notification.permission !== "granted" || anuntatDeja(x.id)) return;
      var n = new Notification(x.titlu || "Mesaj în ERP", { body: x.mesaj || "", tag: "anunt-" + x.id, requireInteraction: true });
      n.onclick = function () { try { window.focus(); } catch (e) {} n.close(); };
    } catch (e) {}
  }
  function intreaba() {
    fetch("/anunturi/ale-mele", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : { anunturi: [] }; })
      .then(function (d) {
        // Numărul de lângă „Notificări", din capul paginii.
        var semn = document.querySelector("[data-notificari-cate]");
        if (semn) { var n = Number(d.necitite) || 0; semn.textContent = n ? String(n) : ""; semn.style.display = n ? "inline-block" : "none"; }
        var pt = document.querySelector("[data-pontaj-semn]");
        if (pt) pt.style.display = d.pontaj_lipsa ? "inline-block" : "none";
        var are = {}; coada.forEach(function (x) { are[x.id] = 1; });
        var cur = deschis ? Number(deschis.getAttribute("data-anunt")) : 0;
        (d.anunturi || []).forEach(function (x) {
          if (document.hidden) notifica(x);
          if (!are[x.id] && !vazute[x.id] && x.id !== cur) coada.push(x);
        });
        arata();
      })
      .catch(function () {});
  }
  intreaba();
  setInterval(intreaba, ${LA_CAT_TIMP});
  document.addEventListener("visibilitychange", function () { if (!document.hidden) intreaba(); });
})();
</script>`;
}

module.exports = { pune, nevazute, vazut, legaturaBuna, destinatariFactura, textFactura, facturaValidata, inPagina, LA_CAT_TIMP };

// ---------------------------------------------------------------------------
// Anunțurile de după aprobări și hotărâri (Vali, 02.12.2026: „pune tot timpul
// pop-up-uri după diverse aprobări etc."). O singură regulă peste tot: află
// omul pe care îl privește hotărârea, niciodată cel care a apăsat butonul.
// Niciuna dintre funcțiile de mai jos nu aruncă: un anunț care nu se poate
// scrie nu are voie să oprească aprobarea însăși.
// ---------------------------------------------------------------------------
async function anunta({ catre, fara, titlu, mesaj, legatura, etichetaLegatura, cheie }) {
  let n = 0;
  try {
    const cui = [...new Set((Array.isArray(catre) ? catre : [catre]).map(Number).filter((x) => x > 0 && x !== Number(fara)))];
    for (const u of cui) {
      if (await pune({ utilizatorId: u, titlu, mesaj, legatura, etichetaLegatura, cheie, deLa: fara })) n++;
    }
  } catch (e) {
    console.error("[anunturi] nu am putut scrie anunțul:", e.message);
  }
  return n;
}

// Factura nouă, ciornă, care așteaptă validarea: află cei care validează —
// rolul financiar și oricine are bifa „Facturare" (Vali, 03.12.2026: „Gabi să
// primească și ea pop-up când are facturi noi de aprobat"). Nu și cel care a
// făcut-o. Administratorii nu primesc: ei văd ciornele în capul listei din
// Facturare și ar primi un pop-up la fiecare factură a fiecărui agent.
function validatoriDin(utilizatori, faraId) {
  return (utilizatori || [])
    .filter((u) => u && Number(u.id) !== Number(faraId) && Number(u.activ == null ? 1 : u.activ) === 1)
    .filter((u) => u.rol === "financiar" || (u.rol !== "admin" && String(u.sectiuni || "").split(",").map((x) => x.trim()).includes("/facturi")))
    .map((u) => Number(u.id));
}
async function facturaDeValidat({ facturaId, user }) {
  try {
    const f = await db().prepare(
      "SELECT f.id, f.status, c.numar AS comanda, p.nume AS client FROM facturi f LEFT JOIN parteneri p ON p.id = f.partener_id LEFT JOIN comenzi c ON c.id = f.comanda_id WHERE f.id = ?"
    ).get(Number(facturaId));
    if (!f || String(f.status) !== "ciorna") return 0;
    const oameni = await db().prepare("SELECT id, rol, sectiuni, activ FROM utilizatori").all();
    const catre = validatoriDin(oameni, user && user.id);
    if (!catre.length) return 0;
    return anunta({
      catre,
      fara: user && user.id,
      titlu: "Factură nouă de validat",
      mesaj: `${user && user.nume ? text(user.nume) : "Un agent"} a făcut o factură${f.client ? " pentru " + text(f.client) : ""}${f.comanda ? ", din comanda " + text(f.comanda) : ""}. Așteaptă validarea ta: abia atunci capătă număr și pleacă în SmartBill.`,
      legatura: `/facturi/${f.id}`,
      etichetaLegatura: "Deschide factura",
      cheie: `factura-de-validat-${f.id}`,
    });
  } catch (e) {
    console.error("[anunturi] factura de validat:", e.message);
    return 0;
  }
}

// Unele cereri țin minte doar numele celui care le-a făcut („cerut_de").
// Omul se găsește după nume doar dacă e unul singur cu numele ăla.
async function dupaNume(nume) {
  const n = text(nume);
  if (!n) return 0;
  const r = await db().prepare("SELECT id FROM utilizatori WHERE LOWER(TRIM(nume)) = LOWER(?) AND COALESCE(activ, 1) = 1").all(n).catch(() => []);
  return r.length === 1 ? Number(r[0].id) : 0;
}

// Un anunț despre o comandă de vânzare: pleacă la agentul ei și la cel care a
// scris-o (plus cine e dat în `siCatre`). `ce` = ce s-a întâmplat, pe scurt
// („gata de livrare"); `detaliu` = o propoziție în plus, dacă e cazul.
async function despreComanda(comandaId, user, { ce, detaliu, cheie, siCatre, doarCatre } = {}) {
  try {
    const c = await db().prepare(
      "SELECT c.id, c.numar, c.agent_id, c.creata_de, p.nume AS client FROM comenzi c LEFT JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?"
    ).get(Number(comandaId));
    if (!c) return 0;
    const nume = text(c.numar) || "#" + c.id;
    return anunta({
      catre: doarCatre ? [].concat(doarCatre) : [c.agent_id, c.creata_de].concat(siCatre || []),
      fara: user && user.id,
      titlu: `Comanda ${nume}: ${ce}`,
      mesaj: `Comanda ${nume}${c.client ? " pentru " + text(c.client) : ""}: ${ce}${user && user.nume ? " (" + text(user.nume) + ")" : ""}.` + (text(detaliu) ? " " + text(detaliu) : ""),
      legatura: `/comenzi/${c.id}`,
      etichetaLegatura: "Deschide comanda",
      cheie: cheie ? `comanda-${c.id}-${cheie}` : null,
    });
  } catch (e) {
    console.error("[anunturi] comanda:", e.message);
    return 0;
  }
}

// Orice schimbare de status pe comandă se anunță (Vali, 02.12.2026: „și
// schimbările de status pe comandă să fie cu pop-up-uri"). Pentru câteva stări
// vorba e spusă mai omenește decât numele stării; restul iau textul stării din
// lib/comenzi-stari.js. Cine primește prea multe își oprește pop-up-urile din
// pagina „Notificări" și le citește acolo.
const STADII_ANUNTATE = {
  productie_finalizata: "producția a terminat",
  in_stoc_depozit: "marfa e în depozit",
  gata_livrare: "gata de livrare",
  in_livrare: "a plecat la client",
  livrata: "livrată",
  livrata_partial: "livrată parțial",
};
function textStare(stare) {
  const s = text(stare);
  if (STADII_ANUNTATE[s]) return STADII_ANUNTATE[s];
  let t = "";
  try { const CS = require("./comenzi-stari"); t = (CS.TEXTE && CS.TEXTE[s]) || (CS.TEXTE_ALTE && CS.TEXTE_ALTE[s]) || ""; } catch (e) { t = ""; }
  return text(t) || s.replace(/_/g, " ");
}
// `comanda` poate fi rândul comenzii sau doar id-ul ei.
async function stadiuComanda(comanda, stare, user, detaliu) {
  const id = comanda && typeof comanda === "object" ? comanda.id : comanda;
  if (!(Number(id) > 0) || !text(stare)) return 0;
  const ce = STADII_ANUNTATE[text(stare)] || `status schimbat în „${textStare(stare)}”`;
  return despreComanda(id, user, { ce, detaliu });
}

// ---------------------------------------------------------------------------
// Pagina „Notificări" și bifa de pop-up-uri (Vali, 02.12.2026: „dacă sunt prea
// multe, agentul să dezactiveze pop-up-urile și să vadă o pagină de notificări
// cu toate una sub alta, dată, oră etc., inclusiv istoric; din această pagină
// să bifeze că vrea sau nu și pop-up-uri").
// Fără rând în tabel = pop-up-uri pornite, ca până acum.
// ---------------------------------------------------------------------------
async function vreaPopup(utilizatorId) {
  const r = await db().prepare("SELECT popup FROM anunturi_preferinte WHERE utilizator_id = ?").get(Number(utilizatorId)).catch(() => null);
  return !r || Number(r.popup) !== 0;
}
async function punePopup(utilizatorId, da) {
  const u = Number(utilizatorId);
  if (!(u > 0)) return;
  await db().prepare(
    "INSERT INTO anunturi_preferinte (utilizator_id, popup, schimbat_la) VALUES (?, ?, ?) ON CONFLICT (utilizator_id) DO UPDATE SET popup = EXCLUDED.popup, schimbat_la = EXCLUDED.schimbat_la"
  ).run(u, da ? 1 : 0, acum());
}
async function cateNevazute(utilizatorId) {
  const r = await db().prepare("SELECT COUNT(*) AS n FROM anunturi_utilizator WHERE utilizator_id = ? AND vazut_la IS NULL").get(Number(utilizatorId)).catch(() => null);
  return Number((r && r.n) || 0);
}
// Toate, cele mai noi întâi, cu numele celui de la care vin.
async function toate(utilizatorId, limita) {
  return db().prepare(
    `SELECT a.id, a.titlu, a.mesaj, a.legatura, a.eticheta_legatura, a.creat_la, a.vazut_la, u.nume AS de_la_nume
       FROM anunturi_utilizator a LEFT JOIN utilizatori u ON u.id = a.de_la
      WHERE a.utilizator_id = ? ORDER BY a.id DESC LIMIT ?`
  ).all(Number(utilizatorId), Math.max(1, Math.min(1000, Number(limita) || 300))).catch(() => []);
}
async function vazuteToate(utilizatorId) {
  await db().prepare("UPDATE anunturi_utilizator SET vazut_la = ? WHERE utilizator_id = ? AND vazut_la IS NULL").run(acum(), Number(utilizatorId));
}
// Ora e ținută în UTC („YYYY-MM-DD HH:MM:SS"); omul o citește pe ora României.
function oraRo(utc) {
  const d = new Date(text(utc).replace(" ", "T") + "Z");
  if (isNaN(d)) return text(utc);
  return d.toLocaleString("ro-RO", { timeZone: "Europe/Bucharest", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Cererea de aprovizionare (către producție sau către un furnizor): află cine
// a cerut-o și, dacă e pentru o comandă, agentul comenzii.
async function despreAprovizionare(a, user, { ce, detaliu, legatura }) {
  try {
    if (!a) return 0;
    const cerut = await dupaNume(a.cerut_de);
    const p = a.produs_id ? await db().prepare("SELECT denumire FROM produse WHERE id = ?").get(Number(a.produs_id)).catch(() => null) : null;
    const marfa = [a.cantitate ? String(a.cantitate).replace(".", ",") : "", text(a.um), p ? text(p.denumire) : ""].filter(Boolean).join(" ");
    let n = 0;
    if (a.comanda_id) n += await despreComanda(a.comanda_id, user, { ce, detaliu: [marfa, text(detaliu)].filter(Boolean).join(" — "), siCatre: [cerut] });
    else n += await anunta({ catre: [cerut], fara: user && user.id, titlu: `Cererea ta de marfă: ${ce}`, mesaj: `${marfa || "Cererea"}: ${ce}${user && user.nume ? " (" + text(user.nume) + ")" : ""}.` + (text(detaliu) ? " " + text(detaliu) : ""), legatura: legatura || "/depozit/aprovizionare", etichetaLegatura: "Deschide cererile" });
    return n;
  } catch (e) {
    console.error("[anunturi] aprovizionare:", e.message);
    return 0;
  }
}

module.exports = Object.assign(module.exports, { facturaDeValidat, validatoriDin, anunta, dupaNume, despreComanda, stadiuComanda, despreAprovizionare, STADII_ANUNTATE, textStare, vreaPopup, punePopup, cateNevazute, toate, vazuteToate, oraRo });
