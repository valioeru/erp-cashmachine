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
const LA_CAT_TIMP = 60000;
function inPagina() {
  return `<style>
.anunt-fundal{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:5000;padding:16px}
.anunt-cutie{background:#fff;color:#111;border-radius:12px;max-width:460px;width:100%;padding:22px 22px 18px;box-shadow:0 20px 50px rgba(0,0,0,.3);border-top:5px solid #1a7f4b}
.anunt-cutie h2{margin:0 0 8px;font-size:18px}
.anunt-cutie p{margin:0 0 6px;line-height:1.45}
.anunt-cand{color:#667085;font-size:12px}
.anunt-butoane{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:14px}
.anunt-cate{color:#667085;font-size:12px;margin-right:auto;align-self:center}
@media print{.anunt-fundal{display:none}}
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
    var ok = document.createElement("button"); ok.type = "button"; ok.className = "btn secondary"; ok.textContent = "Am văzut"; ok.onclick = inchide;
    b.appendChild(ok);
    if (a.legatura && a.legatura.charAt(0) === "/" && a.legatura.charAt(1) !== "/") {
      var l = document.createElement("a"); l.className = "btn"; l.href = a.legatura; l.textContent = a.eticheta_legatura || "Deschide";
      l.onclick = function () { marcheaza(a.id); };
      b.appendChild(l);
    }
    c.appendChild(b); f.appendChild(c); document.body.appendChild(f); deschis = f;
    try { ok.focus(); } catch (e) {}
  }
  function intreaba() {
    if (document.hidden) return;
    fetch("/anunturi/ale-mele", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : { anunturi: [] }; })
      .then(function (d) {
        var are = {}; coada.forEach(function (x) { are[x.id] = 1; });
        var cur = deschis ? Number(deschis.getAttribute("data-anunt")) : 0;
        (d.anunturi || []).forEach(function (x) { if (!are[x.id] && !vazute[x.id] && x.id !== cur) coada.push(x); });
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
