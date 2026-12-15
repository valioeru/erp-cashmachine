"use strict";
// Numele conturilor, pentru descrierea care apare când ții mouse-ul pe un cont (Vali, 15.12.2026: „la mouseover peste
// conturi scrie descrierea lui"). Întâi denumirea din SmartBill Conta (analiticul are acolo numele partenerului sau al
// băncii), apoi planul general; un analitic necunoscut primește numele sinteticului lui.
const db = require("./db");
const { esc } = require("./render");

// ATENȚIE, FIECARE FIRMĂ ARE PLANUL EI: același simbol (4111.00473) e alt partener la Cash Machine și altul la
// Warehouse All. Numele analiticului se ia DOAR din planul firmei notei; fără firmă știută nu se ghicește din planul
// alteia — rămâne numele sinteticului. (Prima variantă amesteca firmele și arăta numele altui client: 15.12.2026.)
async function incarca() {
  const plan = new Map();
  for (const c of await db.prepare("SELECT simbol, denumire FROM plan_conturi").all().catch(() => [])) if (c.denumire) plan.set(String(c.simbol), String(c.denumire));
  const firme = new Map((await db.prepare("SELECT id, cui FROM firme").all().catch(() => [])).map((f) => [Number(f.id), String(f.cui || "").replace(/\D/g, "")]));
  const conta = new Map();
  for (const c of await db.prepare("SELECT firma_cif, simbol, denumire FROM conta_conturi WHERE COALESCE(TRIM(denumire), '') <> ''").all().catch(() => [])) conta.set(`${c.firma_cif}|${c.simbol}`, String(c.denumire));
  const nume = (simbol, firmaId) => {
    const s = String(simbol || "").trim();
    if (!s) return "";
    const cif = firme.get(Number(firmaId)) || "";
    if (cif && conta.has(`${cif}|${s}`)) return conta.get(`${cif}|${s}`);
    if (plan.has(s)) return plan.get(s);
    const sintetic = s.split(".")[0];
    const numeSintetic = (cif && conta.get(`${cif}|${sintetic}`)) || plan.get(sintetic) || "";
    return numeSintetic ? `${numeSintetic} (analitic ${s.slice(sintetic.length + 1)})` : "";
  };
  // Contul scris îngroșat, cu descrierea lui la mouseover.
  // La analitice, lângă cod stă și un nume scurt (Vali, 15.12.2026: „după codul numeric pune și «lecom»"): un cod ca
  // 401.2500094 nu spune nimănui nimic, „401.2500094 LECOM BIROTICA" da. Numele vine din planul firmei notei.
  const scurt = (simbol, firmaId) => {
    const s = String(simbol || "").trim();
    if (!s.includes(".")) return "";
    const cif = firme.get(Number(firmaId)) || "";
    const d = cif ? conta.get(`${cif}|${s}`) || "" : "";
    if (!d || /^[A-Z]{2}\d{2}[A-Z0-9 ]{10,}$/i.test(d.trim())) return ""; // IBAN-ul unui cont de bancă nu se scrie pe ecran
    const cuvinte = d.replace(/["„”'.,]/g, " ").split(/\s+/).filter((w) => w && !/^(S\.?C\.?|SC|SRL|SA|S\.?R\.?L\.?|S\.?A\.?|COMPANIA|NATIONALA|SOCIETATEA)$/i.test(w));
    return cuvinte.slice(0, 2).join(" ").slice(0, 22).toUpperCase();
  };
  const html = (simbol, firmaId) => {
    const d = nume(simbol, firmaId), sc = scurt(simbol, firmaId);
    return `<b${d ? ` title="${esc(d)}" data-cont-descris` : ""}>${esc(simbol || "")}</b>${sc ? ` <span data-cont-nume style="font-size:11px;color:var(--text-muted);white-space:nowrap">${esc(sc)}</span>` : ""}`;
  };
  return { nume, html, scurt };
}

// CÂMPUL DE CONT CU EXPLICAȚIE (Vali, 15.12.2026: „când alegi cont să poți introduce număr sau nume și să se vadă
// cumva și explicația lui"). Sub fiecare câmp legat de o listă de conturi apare, pe măsură ce scrii:
//   • numele contului, când ai scris un număr care există în listă;
//   • până la opt conturi care se potrivesc — după număr SAU după nume — pe care le alegi cu un clic.
// Merge pe orice <input list="…"> al cărui <datalist> are opțiuni „număr" + text (numele contului).
function scriptAjutor() {
  return `<script>(function(){
    function curat(s){return String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');}
    document.querySelectorAll('input[list]').forEach(function(inp){
      var dl=document.getElementById(inp.getAttribute('list')); if(!dl||!/^cont_/.test(inp.name||'')) return;
      var box=document.createElement('div'); box.setAttribute('data-ajutor-cont',inp.name); box.style.cssText='font-size:12.5px;margin-top:3px;min-height:18px;color:var(--text-muted)';
      inp.insertAdjacentElement('afterend',box);
      var opt=null;
      function optiuni(){ if(!opt) opt=[].map.call(dl.options,function(o){return {v:o.value,n:o.textContent||o.label||'',c:curat(o.value+' '+(o.textContent||o.label||''))};}); return opt; }
      function arata(){
        var t=inp.value.trim(); box.textContent=''; if(!t) return;
        var O=optiuni(), exact=O.filter(function(o){return o.v.toLowerCase()===t.toLowerCase();})[0];
        if(exact){ var b=document.createElement('b'); b.style.color='var(--text)'; b.textContent=exact.v+' — '+(exact.n||'fără denumire'); box.appendChild(b); return; }
        var q=curat(t), gasite=O.filter(function(o){return o.c.indexOf(q)>=0;}).slice(0,8);
        if(!gasite.length){ box.textContent='niciun cont cu „'+t+'” în listă — poți scrie contul și de mână'; return; }
        gasite.forEach(function(o){ var a=document.createElement('a'); a.href='#'; a.style.cssText='display:block;padding:1px 0'; a.textContent=o.v+' — '+o.n;
          a.addEventListener('click',function(e){e.preventDefault(); inp.value=o.v; arata(); inp.focus();}); box.appendChild(a); });
      }
      inp.addEventListener('input',arata); inp.addEventListener('change',arata); arata();
    });
  })();</script>`;
}

module.exports = { incarca, scriptAjutor };
