"use strict";
// După parolă, cine n-are Dashboardul intră direct în secțiunea lui, nu pe
// „Nu ai acces" (Vali, 03.12.2026 — Iulian de la depozit).
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://postgres@127.0.0.1:5433/erp";
const fs = require("fs");
const path = require("path");
const auth = require("./lib/auth");
let ok = 0, rau = 0;
const egal = (a, b, m) => { if (a === b) ok++; else { rau++; console.log("NU:", m, "=>", a, "≠", b); } };
const s = (rol, sectiuni) => auth.paginaDeStart({ rol, sectiuni });

egal(s("depozit", "/depozit"), "/depozit/de-livrat", "depozit cu bifa Depozit intră pe De livrat");
egal(s("depozit", "/logistica"), "/logistica", "depozit doar cu Logistică intră acolo");
egal(s("productie", "/productie"), "/productie", "producția intră în producție");
egal(s("vanzari", "/crm"), "/crm/birou", "agentul intră în biroul lui");
egal(s("depozit", "/nimic-cunoscut"), "/comenzi", "fără nicio secțiune: Comenzile, deschise oricui");
egal(auth.paginaDeStart(null), "/login", "fără om: login");
for (const [rol, sect] of [["depozit", "/depozit"], ["depozit", ""], ["productie", ""], ["vanzari", "/crm"], ["financiar", ""], ["achizitii", ""], ["admin", ""]]) {
  const p = s(rol, sect);
  egal(p === "/profil" || auth.poateAccesa({ rol, sectiuni: sect }, p), true, `${rol}/${sect}: pagina de start ${p} e una pe care o poate deschide`);
}
egal(auth.poateAccesa({ rol: "depozit", sectiuni: "/depozit" }, "/"), false, "cazul din poză: Dashboardul nu e bifat");

const srv = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
egal(/curat === "\/" && !auth\.poateAccesa\(user, "\/"\)\) \{\s*const start = auth\.paginaDeStart\(user\)/.test(srv), true, "serverul trimite de pe / spre pagina de start");
egal(srv.includes("Înapoi la Dashboard"), false, "pagina „Nu ai acces” nu mai trimite spre Dashboardul închis");
egal(srv.includes('href="${auth.paginaDeStart(user)}"'), true, "butonul duce la pagina omului");

console.log(`${ok} verificări bune, ${rau} greșite`);
process.exit(rau ? 1 : 0);
