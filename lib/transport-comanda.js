"use strict";
// Costul de transport al unei comenzi și refacturarea lui către client.
//
// CEREREA LUI VALI, 16.12.2026: „agenții primesc cotații de preț iar la marja
// lor se scade trimiterea la Pall-Ex sau Sameday … tot ei bifează «trimite cu
// Pall-Ex» automat dar în acest caz îi anunță că va fi inclus pe factură
// costul și introduce tariful Pall-Ex + 3%. Se generează linie separată cu
// refacturare transport pe factură. Altfel rămâne ca până acum, aleg cum să
// plece comanda de la început. Costul de transport se ia în calcul la nivel de
// comandă peste tot în ERP. La generare aviz lângă apare și generare AWB
// Pall-Ex sau ce s-a ales în comandă."
//
// Pe comandă:
//   transport_cost        costul transportului, în lei, fără TVA — din cotația
//                         primită de agent (Pall-Ex, Sameday). Obligatoriu când
//                         livrarea e cu Pall-Ex sau Sameday; la „transportator
//                         terț" se poate scrie, nu e obligatoriu.
//   transport_refacturat  1 = clientul plătește transportul: pe factură apare un
//                         rând separat „Refacturare transport" = cost + 3%.
//   transport_factura_id  factura pe care s-a pus deja rândul (o singură dată pe
//                         comandă, chiar dacă se facturează în mai multe tranșe).
//
// Marja: costul transportului se scade din marja comenzii. Când e refacturat,
// clientul îl plătește cu 3% peste, deci la marjă se adaugă și vânzarea
// (cost × 1,03) și costul — rămâne câștigul de 3%.

const db = () => require("./db");
const LM = require("./livrare-mod");

const PROCENT = 3;
const COD_PRODUS = "REFACT-TRANSPORT";
const DENUMIRE = "Refacturare transport";

const n = (v) => {
  const x = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(x) ? x : NaN;
};
const bani = (v) => Math.round(Number(v) * 100) / 100;

// Valoarea rândului de pe factură: costul + 3%, rotunjit la ban.
const deRefacturat = (cost) => bani(Number(cost) * (1 + PROCENT / 100));

// Ce a venit din formular. cost: număr > 0 sau null (gol); invalid = text care nu e număr.
function citeste(body = {}) {
  const brut = String(body.transport_cost == null ? "" : body.transport_cost).trim();
  const x = n(brut);
  return {
    brut,
    cost: brut === "" ? null : x > 0 ? bani(x) : null,
    invalid: brut !== "" && !(x > 0),
    refacturat: String(body.transport_refacturat || "") === "1" ? 1 : 0,
  };
}

// Mesajul de eroare pentru formular, sau "" dacă e în regulă.
function eroare(livrareMod, t) {
  if (t.invalid) return "Costul transportului trebuie să fie un număr mai mare ca 0 (lei, fără TVA).";
  if (LM.eCurier(livrareMod) && !(t.cost > 0)) {
    return `Scrie costul transportului cu ${LM.text({ livrare_mod: livrareMod }).replace(/^Trimitem cu /, "")} din cotația primită (lei, fără TVA). Se scade din marja comenzii.`;
  }
  if (t.refacturat && !(t.cost > 0)) return "Ca să refacturezi transportul clientului, scrie întâi costul lui.";
  return "";
}

// Ce rămâne de pus pe comandă: la livrare fără transport plătit de noi (agent,
// client, intern) costul nu se păstrează, ca să nu scadă din marjă din greșeală.
function deSalvat(livrareMod, t) {
  const arePret = LM.eCurier(livrareMod) || livrareMod === "tert";
  return { cost: arePret ? t.cost : null, refacturat: arePret && t.cost > 0 ? t.refacturat : 0 };
}

async function salveaza(comandaId, livrareMod, t, user) {
  const s = deSalvat(livrareMod, t);
  const vechi = await db().prepare("SELECT transport_cost, transport_refacturat FROM comenzi WHERE id = ?").get(comandaId);
  const schimbat = !vechi || Number(vechi.transport_cost || 0) !== Number(s.cost || 0) || Number(vechi.transport_refacturat || 0) !== s.refacturat;
  if (!schimbat) return false;
  await db()
    .prepare("UPDATE comenzi SET transport_cost = ?, transport_refacturat = ?, transport_cost_de = ?, transport_cost_la = to_char(now(), 'YYYY-MM-DD HH24:MI') WHERE id = ?")
    .run(s.cost, s.refacturat, (user && user.nume) || null, comandaId);
  return true;
}

// Textul de pe comandă și din istoric.
function text(c) {
  const cost = Number(c && c.transport_cost);
  if (!(cost > 0)) return "";
  const lei = cost.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return Number(c.transport_refacturat) === 1
    ? `${lei} lei — refacturat clientului cu ${PROCENT}%: ${deRefacturat(cost).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei pe factură`
    : `${lei} lei — plătit de noi, scăzut din marjă`;
}

// Marja comenzii cu transportul socotit (lib/marja-comanda.js întoarce m).
function marjaCuTransport(m, c) {
  const cost = Number(c && c.transport_cost);
  if (!m || !m.stiuta || !(cost > 0)) return m;
  const vanzare = Number(m.vanzare) * Number(m.acoperire);
  const costMarfa = vanzare - (Number(m.pct) / 100) * vanzare;
  const refact = Number(c.transport_refacturat) === 1 ? deRefacturat(cost) : 0;
  const v2 = vanzare + refact;
  if (!(v2 > 0)) return m;
  const pct = ((v2 - costMarfa - cost) / v2) * 100;
  return Object.assign({}, m, { pct, transport: { cost, refacturat: refact > 0, refact, pctFara: m.pct } });
}

// Câmpurile din formularul comenzii. Se arată când livrarea e cu Pall-Ex,
// Sameday sau transportator terț; la Pall-Ex/Sameday costul e obligatoriu.
function campuri(v = {}) {
  const esc = require("./render").esc;
  const cost = v.transport_cost == null ? "" : String(v.transport_cost);
  return `<div data-transport-comanda style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px;display:none">
      <label class="field" style="max-width:320px"><span>Cost transport (cotație), lei fără TVA <span data-transport-obligatoriu style="color:var(--danger)">*</span></span>
        <input type="text" inputmode="decimal" name="transport_cost" value="${esc(cost)}" placeholder="ex. 350"></label>
      <label style="display:flex;align-items:flex-start;gap:8px;margin-top:6px">
        <input type="checkbox" name="transport_refacturat" value="1"${Number(v.transport_refacturat) === 1 ? " checked" : ""} style="width:auto;margin-top:3px">
        <span>Refacturăm transportul clientului
          <div data-transport-anunt style="font-size:13px;color:var(--text-muted)">Costul transportului + ${PROCENT}% va fi inclus pe factură, pe un rând separat „${DENUMIRE}". Spune-i clientului.</div></span>
      </label>
      <div style="font-size:12px;color:var(--text-muted);margin-top:4px">Nebifat: transportul îl plătim noi și se scade din marja comenzii.
        Cotație rapidă Pall-Ex: <a href="https://mynexus.pallex.com/ConsignmentQuotes/ConsignmentQuote" target="_blank" rel="noopener">MyNexus</a>.</div>
    </div>
    <script>(function(){
      var s=document.currentScript, box=s.previousElementSibling, f=s.closest('form'); if(!f||!box) return;
      var CU=${JSON.stringify(LM.CURIERI)}, TERT='tert';
      function ales(){ var r=f.querySelector('input[name=livrare_mod]:checked'); return r?r.value:''; }
      function arata(){ var m=ales(), cur=CU.indexOf(m)>=0; box.style.display=(cur||m===TERT)?'':'none';
        var c=box.querySelector('input[name=transport_cost]'); c.required=cur;
        box.querySelector('[data-transport-obligatoriu]').style.display=cur?'':'none'; }
      f.addEventListener('change', function(e){ if(e.target && e.target.name==='livrare_mod') arata(); });
      arata();
    })();</script>`;
}

// ---- factura ------------------------------------------------------------

// Produsul de serviciu „Refacturare transport" (cod REFACT-TRANSPORT). Se face
// singur prima dată: SmartBill vrea un cod pe fiecare rând.
async function produs() {
  const d = db();
  const p = await d.prepare("SELECT id, cota_tva FROM produse WHERE UPPER(TRIM(cod)) = ? ORDER BY id LIMIT 1").get(COD_PRODUS);
  if (p) return p;
  const nou = await d
    .prepare("INSERT INTO produse (cod, denumire, unitate_masura, pret_vanzare, pret_achizitie, cota_tva) VALUES (?, ?, 'serv', 0, 0, 21) RETURNING id")
    .run(COD_PRODUS, DENUMIRE);
  return { id: nou.lastInsertRowid, cota_tva: 21 };
}

// Factura deja purtătoare a rândului e încă valabilă? (o ciornă ștearsă sau o
// factură anulată eliberează comanda, ca rândul să intre pe factura următoare)
async function dejaFacturat(c) {
  const id = Number(c && c.transport_factura_id);
  if (!(id > 0)) return false;
  const f = await db().prepare("SELECT id, status FROM facturi WHERE id = ?").get(id).catch(() => null);
  return Boolean(f && String(f.status || "") !== "anulata");
}

// Pune rândul „Refacturare transport" pe factură, dacă e cazul. Întoarce
// valoarea pusă sau 0. Comanda trebuie să aibă coloanele de transport (c.*).
async function adaugaPeFactura(facturaId, c) {
  const cost = Number(c && c.transport_cost);
  if (!(facturaId > 0) || !(cost > 0) || Number(c.transport_refacturat) !== 1) return 0;
  const proaspat = await db().prepare("SELECT id, transport_cost, transport_refacturat, transport_factura_id FROM comenzi WHERE id = ?").get(c.id);
  if (!proaspat || (await dejaFacturat(proaspat))) return 0;
  const p = await produs();
  const valoare = deRefacturat(Number(proaspat.transport_cost));
  await db()
    .prepare("INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (?, ?, ?, 1, ?, ?)")
    .run(facturaId, p.id, `${DENUMIRE} comanda ${c.numar || "#" + c.id}`, valoare, Number(p.cota_tva) > 0 ? Number(p.cota_tva) : 21);
  await db().prepare("UPDATE comenzi SET transport_factura_id = ? WHERE id = ?").run(facturaId, c.id);
  return valoare;
}

module.exports = { PROCENT, COD_PRODUS, DENUMIRE, deRefacturat, citeste, eroare, deSalvat, salveaza, text, marjaCuTransport, campuri, produs, dejaFacturat, adaugaPeFactura };
