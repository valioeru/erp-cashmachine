"use strict";
// Numele conturilor, pentru descrierea care apare când ții mouse-ul pe un cont (Vali, 15.12.2026: „la mouseover peste
// conturi scrie descrierea lui"). Întâi denumirea din SmartBill Conta (analiticul are acolo numele partenerului sau al
// băncii), apoi planul general; un analitic necunoscut primește numele sinteticului lui.
const db = require("./db");
const { esc } = require("./render");

async function incarca() {
  const m = new Map();
  for (const c of await db.prepare("SELECT simbol, denumire FROM plan_conturi").all().catch(() => [])) if (c.denumire) m.set(String(c.simbol), String(c.denumire));
  for (const c of await db.prepare("SELECT simbol, denumire FROM conta_conturi WHERE COALESCE(TRIM(denumire), '') <> ''").all().catch(() => [])) m.set(String(c.simbol), String(c.denumire));
  const nume = (simbol) => {
    const s = String(simbol || "").trim();
    if (!s) return "";
    if (m.has(s)) return m.get(s);
    const sintetic = s.split(".")[0];
    return m.has(sintetic) ? `${m.get(sintetic)} (analitic ${s.slice(sintetic.length + 1)})` : "";
  };
  // Contul scris îngroșat, cu descrierea lui la mouseover.
  const html = (simbol) => { const d = nume(simbol); return `<b${d ? ` title="${esc(d)}" data-cont-descris` : ""}>${esc(simbol || "")}</b>`; };
  return { nume, html };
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
