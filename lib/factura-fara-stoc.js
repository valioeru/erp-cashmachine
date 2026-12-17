"use strict";
// FACTURA FĂRĂ DESCĂRCARE DE STOC
//
// Vali, 17.12.2026 (cererea contabilei): „Să poți face și facturi de discount
// sau orice alte facturi fără descărcare de stoc."
//
// Regula de până acum (lib/iesit-comanda.js, 04.12.2026): marfa care stă în
// CT-Park nu se facturează fără comandă și fără ieșire din depozit. Rămâne.
// Excepția de aici e o factură care NU mișcă marfa, deși poate purta numele
// unui produs din depozit: un discount dat după facturare, o diferență de
// preț, o corecție, o refacturare. O bifează doar financiarul sau un
// administrator, cu felul ei și cu un motiv scris, care rămân pe factură.
//
// CE SCHIMBĂ BIFA:
//   • factura se emite din Facturare → Factură nouă chiar cu produse de depozit;
//   • cantitatea poate fi și cu minus (prețul putea fi deja);
//   • la validare nu cere ieșire din depozit și nu scrie nicio mișcare de stoc;
//   • nota contabilă: discountul merge pe contul de reduceri acordate (regula
//     „Conturile facturilor" din Financiar → Note contabile), restul ca orice factură.
const db = () => require("./db");

const FELURI = {
  discount: "Discount (reducere acordată după facturare)",
  diferenta_pret: "Diferență de preț",
  alta: "Altă factură care nu mișcă marfa",
};

const poate = (u) => !!(u && ["admin", "financiar"].includes(u.rol));
const este = (f) => !!f && Number(f.fara_stoc) === 1;
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Ce a bifat omul în formular. { da, fel, motiv } sau { eroare }.
function citeste(body, user) {
  const b = body || {};
  if (String(b.fara_stoc || "") !== "1") return { da: false };
  if (!poate(user)) return { eroare: "Factura fără descărcare de stoc o poate face doar financiarul sau un administrator." };
  const fel = FELURI[String(b.fara_stoc_fel || "")] ? String(b.fara_stoc_fel) : "";
  const motiv = String(b.fara_stoc_motiv || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!fel) return { eroare: "Alege ce fel de factură e: discount, diferență de preț sau alta." };
  if (motiv.length < 5) return { eroare: "Scrie pe scurt de ce factura asta nu descarcă stocul (de exemplu: „discount 3% pentru volumul din noiembrie, la factura CSHM 3400”)." };
  return { da: true, fel, motiv };
}

async function scrie(facturaId, f, user) {
  await db()
    .prepare("UPDATE facturi SET fara_stoc = 1, fara_stoc_fel = ?, fara_stoc_motiv = ?, fara_stoc_de = ? WHERE id = ?")
    .run(f.fel, f.motiv, (user && user.nume) || null, Number(facturaId));
  console.log(`[facturi] factura #${facturaId} fără descărcare de stoc (${f.fel}) — ${(user && user.nume) || "?"}: ${f.motiv}`);
}

// Căsuța din formularul de factură nouă; doar cine are voie o vede.
function campuri(user, v) {
  if (!poate(user)) return "";
  const q = v || {};
  return `<fieldset data-fara-stoc style="border:1px solid var(--border,#d0d5dd);border-radius:8px;padding:10px 12px;margin:8px 0 14px">
    <label style="display:flex;gap:8px;align-items:center;font-weight:600;margin:0;cursor:pointer">
      <input type="checkbox" name="fara_stoc" value="1" id="fara-stoc-bifa"${String(q.fara_stoc || "") === "1" ? " checked" : ""} style="width:18px;height:18px">
      Factură fără descărcare de stoc (discount, diferență de preț, altele)
    </label>
    <div id="fara-stoc-detalii" style="display:none;margin-top:8px">
      <p class="ajutor" style="margin:0 0 8px">Factura poate avea pe ea și produse din depozit, dar nu scoate nimic din stoc și nu cere comandă sau ieșire din CT-Park.
        Pentru o reducere scrie cantitatea 1 și prețul cu minus (sau cantitatea cu minus). Felul și motivul rămân scrise pe factură.</p>
      <label class="field"><span>Ce fel de factură e</span>
        <select name="fara_stoc_fel">${Object.entries(FELURI).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join("")}</select></label>
      <label class="field"><span>De ce nu descarcă stocul (obligatoriu)</span>
        <input type="text" name="fara_stoc_motiv" maxlength="300" placeholder="ex. discount 3% pentru volumul din noiembrie, la factura CSHM 3400"></label>
    </div>
    <script>(function(){var b=document.getElementById("fara-stoc-bifa"),d=document.getElementById("fara-stoc-detalii");function v(){d.style.display=b.checked?"block":"none";var a=document.querySelector("[data-doar-fara-stoc]");if(a)a.style.display=b.checked?"none":"";document.querySelectorAll('input[name="cantitate[]"],input[name="pret_unitar[]"]').forEach(function(i){if(b.checked)i.removeAttribute("min");});}b.addEventListener("change",v);v();})();</script>
  </fieldset>`;
}

// Banda de pe pagina facturii.
function banda(f) {
  if (!este(f)) return "";
  return `<div class="flash" data-factura-fara-stoc style="margin-top:10px"><strong>Fără descărcare de stoc</strong> — ${esc(FELURI[f.fara_stoc_fel] || "altă factură")}. ${esc(f.fara_stoc_motiv || "")}${f.fara_stoc_de ? ` <span style="color:var(--text-muted)">(bifat de ${esc(f.fara_stoc_de)})</span>` : ""}<br><span style="font-size:12px;color:var(--text-muted)">Nu scoate nimic din depozit și nu cere ieșire din CT-Park.</span></div>`;
}

module.exports = { FELURI, poate, este, citeste, scrie, campuri, banda };
