"use strict";
// Vorbele în glumă din ERP (lib/vorbe.js) și cele de pe „Comisionul meu"
// (lib/glume-comision.js). Fără bază de date.
//
// CE A CERUT VALI, 04.12.2026:
//   „Tot ERP-ul, când se emite o factură sau orice acțiune, să fie presărat cu
//    mesaje funny adresate celui ce a completat, trimis etc."
//   „…când se uită la comision și după ce dă send să apară un mesaj
//    glumeț/sarcastic pentru acel agent, dar nu supărător."
//
// CE APĂRĂ: gluma apare doar la acțiunea reușită, pe numele celui care a
// făcut-o; niciodată la eroare, la login sau fără utilizator; nu strică
// răspunsul rutei; și nicio vorbă nu rămâne cu {nume} nepus.
const V = require("./lib/vorbe");
const G = require("./lib/glume-comision");
const { Router, redirect, send } = require("./lib/router");

let esecuri = 0;
function bine(d, c, det) { if (c) console.log("  ok     " + d); else { console.log("  ESEC   " + d + (det !== undefined ? "  -> " + String(det).slice(0, 300) : "")); esecuri++; } }
const U = { id: 7, nume: "Gabriela Tecuceanu" };
const mereu = [0.99, 0, 0];

(async () => {
  console.log("── Ce vorbă, la ce acțiune ──────────────────────────────────");
  let t = V.pentru({ cale: "/facturi/12/valideaza", location: "/facturi/12", user: U, aleator: mereu });
  bine("factura validată: mereu, pe prenume", t === V.FEL[0].inceput[0].replace(/\{nume\}/g, "Gabriela") + " " + V.POANTE[0], t);
  bine("factura făcută din întrebarea de la facturare", /Gabriela/.test(V.pentru({ cale: "/comenzi/5/facturare", location: "/facturi/9", user: U, aleator: mereu }) || ""));
  bine("comandă nouă, aviz, ieșire din depozit, ofertă, încasare: mereu", ["/comenzi", "/avize", "/stocuri/ct-park/iesire", "/oferte", "/facturi/3/plata"].every((c) => V.pentru({ cale: c, location: "/x", user: U, aleator: mereu })));
  bine("acțiunea a dat greș (redirect cu eroare / „N-am validat-o”): nicio glumă", V.pentru({ cale: "/facturi/12/valideaza", location: "/facturi/12?mesaj=" + encodeURIComponent("N-am validat-o. Nu se poate factura"), user: U, aleator: [0, 0] }) === null && V.pentru({ cale: "/comenzi", location: "/comenzi/nou?eroare=x", user: U, aleator: [0, 0] }) === null);
  bine("login, logout, bifa de „văzut”, cererea de comision: nicio glumă", ["/login", "/logout", "/noutati/vazut", "/crm/comision/cerere", "/profil/parola"].every((c) => V.pentru({ cale: c, location: "/", user: U, aleator: [0, 0] }) === null));
  bine("fără utilizator: nimic", V.pentru({ cale: "/comenzi", location: "/x", user: null, aleator: [0, 0] }) === null);
  bine("salvările mărunte: doar din când în când", V.pentru({ cale: "/produse/4/salveaza", location: "/produse/4", user: U, aleator: [0.9, 0] }) === null && /Gabriela/.test(V.pentru({ cale: "/produse/4/salveaza", location: "/produse/4", user: U, aleator: [0.1, 0] }) || ""));
  bine("ștergerea unei linii de ofertă e „ștergere”, nu „ofertă”; și nu apare mereu", V.pentru({ cale: "/oferte/3/linii/8/sterge", location: "/oferte/3", user: U, aleator: [0.9, 0] }) === null);
  const inceputuri = [].concat(...V.FEL.map((f) => f.inceput), V.DIVERSE);
  const comision = [].concat(G.NIMIC, G.ARE_DAR_INCHIS, G.ARE_SI_POATE, G.TRIMIS);
  bine(`peste 1000 de vorbe diferite (${V.CATE}), din ${inceputuri.length} începuturi și ${V.POANTE.length} poante fără dubluri`, V.CATE >= 1000 && V.CATE === inceputuri.length * V.POANTE.length && new Set(V.POANTE).size === V.POANTE.length, V.CATE);
  bine("fiecare început are {nume}, nicio poantă nu-l are, și cea mai lungă vorbă încape pe bilețel", inceputuri.every((x) => x.includes("{nume}")) && V.POANTE.every((x) => !x.includes("{")) && Math.max(...inceputuri.map((x) => x.length)) + Math.max(...V.POANTE.map((x) => x.length)) <= 150 && comision.every((x) => x.includes("{nume}") && x.length <= 140));
  bine("ținta e cel care a apăsat, nu Vali: numele lui nu apare în nicio vorbă", ![...inceputuri, ...V.POANTE, ...comision].some((x) => /\bVali\b/.test(x)), [...inceputuri, ...V.POANTE, ...comision].find((x) => /\bVali\b/.test(x)));
  const scoase = new Set();
  for (let i = 0; i < 400; i++) scoase.add(V.pentru({ cale: "/comenzi", location: "/x", user: U }));
  bine(`la întâmplare: din 400 de comenzi puse ies multe vorbe diferite (${scoase.size})`, scoase.size > 150 && !scoase.has(null), scoase.size);

  console.log("\n── Prin router ──────────────────────────────────────────────");
  const r = new Router();
  r.post("/facturi/:id/valideaza", async (ctx) => redirect(ctx.res, `/facturi/${ctx.params.id}`));
  r.post("/facturi/:id/plata", async (ctx) => redirect(ctx.res, `/facturi/${ctx.params.id}?eroare=nu`));
  r.post("/ceva", async (ctx) => send(ctx.res, 200, "<p>pagina</p>"));
  r.get("/facturi/:id", async (ctx) => redirect(ctx.res, "/altundeva"));
  const cer = async (metoda, url, user) => {
    const res = { cod: 0, antet: null, corp: "", headersSent: false, writeHead(c, h) { this.cod = c; this.antet = h; }, end(b) { this.corp = b || ""; } };
    const req = { method: metoda, url, utilizator: user, headers: {}, on(ev, fn) { if (ev === "end") setImmediate(fn); } };
    await r.handle(req, res);
    return res;
  };
  let x = await cer("POST", "/facturi/12/valideaza", U);
  bine("POST reușit: redirectul rămâne și primește cookie-ul cu vorba, pe 30 de secunde", x.cod === 302 && x.antet.Location === "/facturi/12" && /^vorba=[^;]+; Path=\/; Max-Age=30/.test(String(x.antet["Set-Cookie"])) && /Gabriela/.test(decodeURIComponent(String(x.antet["Set-Cookie"]))), JSON.stringify(x.antet));
  x = await cer("POST", "/facturi/12/plata", U);
  bine("POST cu eroare: fără cookie", x.cod === 302 && !x.antet["Set-Cookie"], JSON.stringify(x.antet));
  x = await cer("POST", "/ceva", U);
  bine("POST care întoarce o pagină: neatins", x.cod === 200 && x.corp === "<p>pagina</p>" && !x.antet["Set-Cookie"]);
  x = await cer("GET", "/facturi/12", U);
  bine("GET-urile nu primesc glume", x.cod === 302 && !x.antet["Set-Cookie"]);
  x = await cer("POST", "/facturi/12/valideaza", null);
  bine("POST fără om logat: fără cookie", x.cod === 302 && !x.antet["Set-Cookie"]);
  bine("bilețelul citește cookie-ul, îl șterge și scrie textul ca text (nu ca HTML)", V.script().includes("textContent") && V.script().includes("Max-Age=0") && !V.script().includes("innerHTML"));

  console.log("\n── Comisionul meu ───────────────────────────────────────────");
  const A = { id: 4, nume: "Mihai Moșneanu" };
  const a1 = G.laPrivit({ agent: A, disponibil: 0, deschisa: true, zi: "2026-12-04" });
  bine("n-are nimic de luat: vorbă din lista „nimic”, pe prenume", G.NIMIC.some((v) => v.replace(/\{nume\}/g, "Mihai") === a1), a1);
  bine("aceeași toată ziua pentru același om", a1 === G.laPrivit({ agent: A, disponibil: 0, deschisa: false, zi: "2026-12-04" }));
  bine("are de luat, dar cererea e închisă / deschisă: listele lor", G.ARE_DAR_INCHIS.some((v) => v.replace(/\{nume\}/g, "Mihai") === G.laPrivit({ agent: A, disponibil: 500, deschisa: false, zi: "2026-12-04" })) && G.ARE_SI_POATE.some((v) => v.replace(/\{nume\}/g, "Mihai") === G.laPrivit({ agent: A, disponibil: 500, deschisa: true, zi: "2026-12-26" })));
  bine("după trimitere: vorbă despre cererea plecată", G.TRIMIS.some((v) => v.replace(/\{nume\}/g, "Mihai") === G.dupaTrimis({ agent: A, aleator: 0.5 })));
  bine("pe pagină intră cu textul scăpat de HTML", G.html("<b>x</b>", (s) => String(s).replace(/</g, "&lt;")).includes("&lt;b>x&lt;/b>") && G.html("", String) === "");

  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
