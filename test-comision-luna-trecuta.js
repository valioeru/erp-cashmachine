"use strict";
// Comisionul lunii trecute, plătit de admin agentului care n-a făcut cerere.
//
// Vali, 04.12.2026: „Vreau să scazi tu comisionul lui Mihai Moinescu pe
// noiembrie, că îl plătesc eu acum. Și să-mi spui cât să plătesc."
//
// CE APĂRĂ: suma de plătit e socotită ca și cum agentul ar fi cerut (și când
// n-a cerut niciodată prin ERP, deci n-avea contor); după ce plata e scrisă pe
// luna trecută, nu mai rămâne nimic și nu mai curge report în luna nouă; doar
// adminul poate înregistra plata. Fără bază de date.
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://postgres@127.0.0.1:5433/erp";
const Module = require("module");
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const C = require("./modules/comision.js");
const f = C.lunaTrecutaDePlatit;
const luni=[];for(let m=1;m<=12;m++)luni.push('2026-'+String(m).padStart(2,'0'));
const inc=[{luna:'2026-10',incasat:121000,baza:100000},{luna:'2026-11',incasat:60500,baza:50000},{luna:'2026-12',incasat:12100,baza:10000}];
const a=(d,x,y)=>{const ok=JSON.stringify(x)===JSON.stringify(y);console.log((ok?'  ok     ':'  ESEC   ')+d+(ok?'':' -> '+JSON.stringify(x)));if(!ok)process.exitCode=1};
a('n-a cerut niciodată: de plătit = 2% din baza lui noiembrie, fără octombrie', f({luni,incasari:inc,cereri:[],pct:2,lunaAcum:'2026-12'}).dePlatit, 1000);
a('avea contor din octombrie (a cerut 500 din 2000): noiembrie = report 1500 + 1000', f({luni,incasari:inc,cereri:[{luna:'2026-10',suma_ceruta:500}],pct:2,lunaAcum:'2026-12'}).dePlatit, 2500);
a('după ce plata s-a înregistrat pe noiembrie: nu mai e nimic', f({luni,incasari:inc,cereri:[{luna:'2026-11',suma_ceruta:1000}],pct:2,lunaAcum:'2026-12'}).dePlatit, 0);
a('plată parțială: rămâne restul', f({luni,incasari:inc,cereri:[{luna:'2026-11',suma_ceruta:400}],pct:2,lunaAcum:'2026-12'}).dePlatit, 600);
const socoteala = C.socoteala;
a('…și în decembrie nu mai curge report după plata întreagă', socoteala(luni,inc,[{luna:'2026-11',suma_ceruta:1000}],2,'2026-11')[11].report, 0);
(async () => {
  const rute = { post: {}, get: {} };
  C.register({ get: (p, h) => (rute.get[p] = h), post: (p, h) => (rute.post[p] = h) });
  const h = rute.post["/crm/comision/plata-luna-trecuta"];
  const res = { loc: null, writeHead(c, a) { this.loc = a.Location; }, end() {} };
  if (h) await h({ user: { id: 5, nume: "Agent", rol: "vanzari" }, body: { agent: "5", suma: "100" }, res, params: {}, query: {} });
  a("ruta există și agentul (ne-admin) e trimis înapoi fără să scrie nimic", [Boolean(h), res.loc], [true, "/crm/comision"]);
  console.log(process.exitCode ? "\nESECURI" : "\nTot bine.");
  process.exit(process.exitCode || 0);
})();
