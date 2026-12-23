"use strict";
const crypto = require("crypto");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { Router } = require("./lib/router");
const db = require("./lib/db");
const auth = require("./lib/auth");

const router = new Router();

require("./modules/auth").register(router);
require("./modules/utilizatori").register(router);
require("./modules/dashboard").register(router);
require("./modules/alocari").register(router);
require("./modules/parteneri").register(router);
// ÎNAINTEA lui „produse", și nu din întâmplare. cod-produs ține
// „/produse/nou-cu-cod"; produse ține „/produse/:id". Rutele se potrivesc în
// ordinea înregistrării, deci cu produse înainte, „nou-cu-cod" era citit ca
// un id de produs și pagina de produs nou cu cod generat nu se deschidea
// deloc — deși butonul spre ea există în configurarea codului. Celelalte
// rute ale modulului stau sub „/configurari/cod-produs", deci nu calcă pe
// nimic de aici.
require("./modules/cod-produs").register(router);
// Înaintea produselor, din același motiv ca mai sus: „/produse/gestiuni" nu e un id de produs.
require("./modules/gestiuni-produse").register(router);
require("./modules/produse").register(router);
require("./modules/stocuri").register(router);
require("./modules/inventar").register(router);
// Înaintea lui ct-park: foaia avizului stă și la /stocuri/ct-park/aviz/:id.
require("./modules/avize").register(router);
// Stocul la zi pe produse și rezervările agenților (09.11.2026). Rutele lui
// stau sub /stocuri/ct-park/stoc/…; pagina însăși o desenează ct-park, care
// trimite aici tot ce nu e vederea pe paleți.
require("./modules/stoc-la-zi").register(router);
// Marfa gata din producție, de alocat în CT-Park (09.11.2026): butoanele listei
// din Intrare marfă, sub /stocuri/ct-park/gata/….
require("./modules/gata-productie").register(router);
// Scanerul din depozit (intrare/ieșire cu terminalul, „De tipărit", etichetele
// locurilor), sub /stocuri/ct-park/scaner, /tipar, /locuri și /comanda.
require("./modules/ct-scaner").register(router);
require("./modules/ct-park").register(router);
require("./modules/verificari").register(router);
require("./modules/comenzi").register(router);
require("./modules/proforme").register(router);
require("./modules/facturile-mele").register(router);
require("./modules/facturi").register(router);
require("./modules/crm").register(router);
require("./modules/oferte").register(router);
require("./modules/rfq").register(router);
require("./modules/contacte").register(router);
require("./modules/scadente").register(router);
require("./modules/sincronizare").register(router);
require("./modules/taskuri").register(router);
require("./modules/pontaj").register(router);
require("./modules/top-vanzari").register(router);
require("./modules/raport-furnizori").register(router);
require("./modules/calendar").register(router);
require("./modules/email").register(router);
require("./modules/rapoarte").register(router);
// Raportul de comenzi zilnice de consumabile stă în modulul lui, dar
// împrumută subnavul rapoartelor — deci se înregistrează DUPĂ rapoarte.
require("./modules/comenzi-zi").register(router);
require("./modules/raport-miscari-stoc").register(router);
require("./modules/recuperare-iesiri").register(router);
require("./modules/depozit-livrari").register(router);
require("./modules/clienti-cheie").register(router);
require("./modules/buget").register(router);
require("./modules/buget-luni").register(router);
require("./modules/achizitii-admin").register(router);
require("./modules/balanta").register(router);
require("./modules/cashflow").register(router);
require("./modules/costuri").register(router);
require("./modules/import").register(router);
require("./modules/punte").register(router);
// Etichetele de produs (/productie/etichete…) tot INAINTEA productiei, din
// acelasi motiv ca utilajele si retetele de mai jos.
require("./modules/etichete-produs").register(router);
// Utilajele se inregistreaza INAINTE de productie: rutele se potrivesc in
// ordinea inregistrarii, iar "/productie/:id" din productie.js ar inghiti
// "/productie/utilaje" daca ar veni primul.
require("./modules/utilaje").register(router);
// Etapele de pe monitorul halei: tot inaintea productiei, din acelasi motiv.
require("./modules/etape-lucru").register(router);
require("./modules/ambalare-paleti").register(router);
require("./modules/schimba-cod").register(router);
require("./modules/neconform").register(router);
require("./modules/bon-consum").register(router);
require("./modules/verificare-cost").register(router);
require("./modules/pret-intrare").register(router);
require("./modules/program").register(router);
// Rutele rețetelor se înregistrează ÎNAINTEA producției: acolo există
// „/productie/:id", care altfel ar înghiți „/productie/retete" ca pe un id.
require("./modules/retete").register(router);
require("./modules/productie").register(router);
require("./modules/banca").register(router);
// Organigrama inaintea angajatilor: "/angajati/:id" ar inghiti "/angajati/organigrama".
require("./modules/organigrama").register(router);
require("./modules/angajati").register(router);
require("./modules/salarii").register(router);
// Receptia marfii se inregistreaza INAINTEA depozitului: „/depozit/receptie/noua"
// si „/depozit/locuri" sunt rute literale care trebuie sa fie gasite inaintea
// oricarei rute cu parametru din warehouse. (Vezi test-rute.js.)
require("./modules/receptie").register(router);
require("./modules/warehouse").register(router);
require("./modules/financiar").register(router);
require("./modules/factoring").register(router);
require("./modules/calculator").register(router);
require("./modules/awb").register(router);
require("./modules/pungi").register(router);
require("./modules/cutii").register(router);
require("./modules/generator-cutii").register(router);
require("./modules/anunturi").register(router);
require("./modules/cerere-site").register(router);
require("./modules/liste-preturi").register(router);
require("./modules/calculator-stretch").register(router);
require("./modules/dezvoltare").register(router);
require("./modules/procurement").register(router);
// Comenzile către furnizor stau sub /procurement, dar în modulul lor. Se
// înregistrează DUPĂ procurement și își pune singur „/procurement/comenzi/noua"
// și „/procurement/comenzi/preturi" înaintea lui „/procurement/comenzi/:id" —
// altfel ruta cu id ar înghiți cele două pagini. (Vezi test-rute.js.)
require("./modules/comenzi-furnizor").register(router);
// Logistica: cine duce marfa si cu cat. „/logistica/cursa/noua" se
// inregistreaza inaintea lui „/logistica/cursa/:id" chiar in modul — altfel
// ruta cu id ar inghiti pagina de cursa noua. (Vezi test-rute.js.)
require("./modules/logistica").register(router);
// Fulfillment: alta gestiune decat CT-Park, si fizic alt loc. Rutele lui sunt
// toate literale in afara de "/fulfillment/retururi/:id/decide", care e POST,
// deci nu se bate cu nimic. Se inregistreaza dupa logistica fiindca inchiderea
// de zi naste o cursa acolo, si e mai usor de citit asa, in ordinea in care
// curge marfa.
require("./modules/fulfillment").register(router);
// Fluxurile tehnologice: "/fluxuri/reguli" si "/fluxuri/cilindri" sunt rute
// literale, deci ordinea fata de "/fluxuri" nu conteaza — dar "/fluxuri/:id/pas"
// e POST, deci nu se bate cu ele.
require("./modules/fluxuri").register(router);
require("./modules/marketing").register(router);
require("./modules/concurenta").register(router);
// Culegerea și legarea domeniilor se înregistrează ÎNAINTEA inboxului: acolo
// există „/email/:id", care altfel ar înghiți „/email/culegere" și
// „/email/domenii" ca pe niște id-uri de mesaj. (Vezi test-rute.js, care
// verifică asta pentru toate modulele deodată.)
require("./modules/culegere").register(router);
require("./modules/legare").register(router);
require("./modules/inbox").register(router);
require("./modules/backup").register(router);
require("./modules/decont").register(router);
require("./modules/note-contabile").register(router);
require("./modules/smartbill-conta").register(router);
require("./modules/configurari").register(router);
// Unificarea codurilor de produs (17.11.2026): pagina ei, sub Configurări.
require("./modules/unificare-coduri").register(router);
require("./modules/unificare-clienti").register(router);
require("./modules/forecast").register(router);
require("./modules/comision").register(router);
require("./modules/comision-ajustari").register(router);
require("./modules/ghid").register(router);
require("./modules/noutati").register(router);
require("./modules/curs").register(router);
// Scanarea codurilor de bare: /scan deschide ce poartă codul (modules/scan.js).
require("./modules/scan").register(router);

router.get("/healthz", (ctx) => {
  ctx.res.writeHead(200, { "Content-Type": "text/plain" });
  ctx.res.end("ok");
});

// Rute accesibile fără autentificare (plus fișierele statice din /public,
// tratate separat mai jos).
// Rutele publice. /api/ingest e „puntea" prin care browserul trimite în ERP
// datele citite din SmartBill: nu se autentifică prin cookie de sesiune, ci
// printr-un token temporar generat de administrator (vezi modules/import.js).
// De-aia stă în afara gardului de sesiune — dar NU e deschisă: fără token
// valid și nexpirat, refuză orice.
const RUTE_PUBLICE = new Set([
  "/healthz",
  "/login",
  "/api/ingest",
  "/api/cerere-site",
  "/punte/facturi-linii.js",
  "/punte/sincronizare.js",
  "/punte/awb-sameday.py",
]);

// Verificarea preliminară pe care o face browserul înainte de o cerere de pe
// alt origin (OPTIONS) vine fără cookie-uri — dacă o trimitem la /login,
// cererea adevărată nici nu mai pleacă. Preflight-ul trece, cererea de după el
// e cea care cere sesiune.
function ePreflight(req, cale) {
  return req.method === "OPTIONS" && (cale === "/api/ingest" || cale === "/api/facturi-fara-linii");
}

async function creeazaAdminInitialDacaLipseste() {
  const nr = (await db.prepare("SELECT COUNT(*) AS n FROM utilizatori").get()).n;
  if (nr > 0) return;
  const email = process.env.ADMIN_EMAIL || "valentin.oeru@cashmachine.ro";
  const parola = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString("base64url");
  const { hash, salt } = auth.hashParola(parola);
  await db.prepare("INSERT INTO utilizatori (nume, email, parola_hash, parola_salt, rol) VALUES (?, ?, ?, ?, 'admin')").run("Administrator", email.toLowerCase(), hash, salt);
  console.log("=".repeat(70));
  console.log("Cont de administrator creat automat (nu mai există niciun utilizator):");
  console.log(`  Email:  ${email}`);
  console.log(`  Parolă: ${parola}`);
  console.log("Schimbă parola după prima logare, din pagina „Profilul meu”.");
  console.log("(Poți fixa dinainte email/parolă cu variabilele de mediu ADMIN_EMAIL / ADMIN_PASSWORD.)");
  console.log("=".repeat(70));
}

const PUBLIC_DIR = path.join(__dirname, "public");
const MIME = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

function serveStatic(req, res) {
  // Doar calea, fără coada de după „?". Altfel „/style.css?v=3" se căuta pe
  // disc cu tot cu „?v=3", nu se găsea, și cererea pica în router — adică o
  // simplă spargere de cache ar fi scos foaia de stil din pagină.
  let cale;
  try {
    cale = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch (e) {
    return false;
  }
  const filePath = path.join(PUBLIC_DIR, cale);
  // `path.sep` la coadă: fără el, un director frate numit „publicXYZ" ar trece
  // de verificare, fiindcă „/app/publicXYZ/x" chiar începe cu „/app/public".
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) return false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;
  const ext = path.extname(filePath);
  const antete = { "Content-Type": MIME[ext] || "application/octet-stream" };
  // Service worker-ul se cere de la server la fiecare pornire a aplicației.
  // Dacă browserul l-ar ține în buzunar, o versiune nouă (cu alt VERSIUNE
  // înăuntru) n-ar mai ajunge niciodată pe telefoanele care au deja
  // aplicația instalată — exact telefoanele care au nevoie de ea.
  if (cale === "/sw.js") antete["Cache-Control"] = "no-cache";
  res.writeHead(200, antete);
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function paginaFaraAcces(user) {
  return `<!doctype html><html lang="ro"><head><meta charset="utf-8"><title>Acces interzis · ERP</title>
  <link rel="stylesheet" href="/style.css"></head><body><main class="content" style="max-width:520px;margin:60px auto;text-align:center">
  <h1>Nu ai acces la această secțiune</h1>
  <p>Contul tău (rol: ${user.rol}) nu are voie să vadă această pagină. Dacă ar trebui să ai acces, cere unui administrator să-ți schimbe rolul din „Utilizatori”.</p>
  <a href="${auth.paginaDeStart(user)}" class="btn">Înapoi la pagina mea</a></main></body></html>`;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && serveStatic(req, res)) return;

  const { pathname } = new URL(req.url, "http://localhost");
  const curat = decodeURIComponent(pathname).replace(/\/+$/, "") || "/";

  // Preflight-ul CORS al punții de import nu trece prin gardul de sesiune:
  // browserul îl trimite fără cookie, iar un 302 spre /login l-ar rupe.
  if (req.method === "OPTIONS") {
    const preflight = await router.handle(req, res);
    if (preflight) return;
  }

  if (!RUTE_PUBLICE.has(curat) && curat !== "/logout" && !ePreflight(req, curat)) {
    const cookies = auth.parseCookies(req);
    const user = await auth.utilizatorDinToken(cookies[auth.COOKIE_NAME]);
    if (!user) {
      res.writeHead(302, { Location: `/login?redirect=${encodeURIComponent(curat)}` });
      return res.end();
    }
    // Parolă implicită încă neschimbată: utilizatorul e ținut pe pagina de
    // profil până își pune una proprie. Altfel conturile ar rămâne la
    // "cashmachine" la nesfârșit.
    const PERMISE_CU_PAROLA_TEMPORARA = new Set(["/profil", "/profil/parola", "/logout"]);
    if (user.parola_temporara && !PERMISE_CU_PAROLA_TEMPORARA.has(curat)) {
      res.writeHead(302, { Location: "/profil" });
      return res.end();
    }

    // Pontajul necompletat închide ERP-ul (Vali, 23.12.2026: „între 17:00–18:00
    // să fie obligatoriu să completeze, altfel să nu mai poată face nimic în
    // ERP, inclusiv ziua următoare, până nu completează"). Rămân deschise doar
    // pontajul, ieșirea și întrebarea de notificări a paginii.
    if (!/^\/(pontaj|logout|anunturi\/ale-mele)(\/|$)/.test(curat)) {
      const inchis = await require("./lib/pontaj").eBlocat(user).catch(() => false);
      if (inchis) {
        const vreaPagina = req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""));
        if (vreaPagina) {
          res.writeHead(302, { Location: "/pontaj" });
          return res.end();
        }
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("ERP-ul e închis până completezi pontajul. Deschide pagina Pontaj.");
      }
    }

    // Agentul de vânzări nu are dashboard general — pagina lui de start e CRM.
    // Redirectul trebuie să fie ÎNAINTE de verificarea de acces, altfel "/"
    // i-ar da 403 în loc să-l ducă unde trebuie.
    // Contul de scaner intră pe scaner, chiar dacă ar avea și altă pagină de pornire.
    if (curat === "/" && auth.eContScaner(user) && auth.poateAccesa(user, auth.PAGINA_SCANER)) {
      res.writeHead(302, { Location: auth.PAGINA_SCANER });
      return res.end();
    }
    if (user.rol === "vanzari" && curat === "/" && !auth.poateAccesa(user, "/")) {
      res.writeHead(302, { Location: "/crm/birou" });
      return res.end();
    }
    // La fel pentru oricine n-are Dashboardul (depozit, producție…): după
    // parolă intră direct în secțiunea lui, nu pe „Nu ai acces”.
    if (curat === "/" && !auth.poateAccesa(user, "/")) {
      const start = auth.paginaDeStart(user);
      if (start && start !== "/") {
        res.writeHead(302, { Location: start });
        return res.end();
      }
    }
    if (!auth.poateAccesa(user, curat)) {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(paginaFaraAcces(user));
    }
    // Ștergerile de date sunt rezervate administratorului. Agenții (și
    // celelalte roluri) pot adăuga și modifica, dar nu pot șterge clienți,
    // facturi, oportunități etc. — cerință explicită de business.
    if (user.rol !== "admin" && req.method === "POST" && /\/(sterge|curata-tot)(\/|$)/.test(curat)) {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(paginaFaraAcces(user));
    }
    req.utilizator = user;
  } else if (curat === "/logout") {
    // /logout are nevoie de cookie ca să știe ce sesiune să șteargă, dar nu
    // blocăm cererea dacă din orice motiv cookie-ul lipsește deja.
    const cookies = auth.parseCookies(req);
    req.utilizator = await auth.utilizatorDinToken(cookies[auth.COOKIE_NAME]);
  }

  const handled = await router.handle(req, res);
  // Orice modificare făcută în ERP poate mișca prețul FIFO al unei materii (intrări, ieșiri, recepții, prețuri):
  // costurile rețetelor se recalculează singure, o dată, la câteva secunde după ultima (lib/cost.js, cere).
  if (handled && req.method === "POST" && !/^\/(login|logout|api\/ingest)/.test(curat)) require("./lib/cost").cere();
  if (!handled) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>404</h1><p>Pagina nu a fost găsită. <a href=\"/\">Înapoi la dashboard</a>.</p>");
  }
});

async function start() {
  await db.migrate();
  await creeazaAdminInitialDacaLipseste();
  await require("./lib/grup").asiguraFirme();
  await require("./modules/sincronizare").incarcaTot();
  // Partenerii ignorati: regulile se aplica si la pornire, ca sa prinda si
  // ce a intrat in baza intre timp (un import facut inainte de a fi scrisa
  // regula, sau regulile adaugate prin migrare).
  await require("./lib/parteneri-ignorati").aplicaTot().catch((e) => console.error("[ignorati]", e.message));
  await require("./modules/calculator").seed();
  // Caracteristicile din care se naste codul produsului. Se pun o singura
  // data, la prima pornire in care tabelul e gol, ca pagina de configurare sa
  // nu fie goala. Daca Vali le schimba sau le sterge, nu se mai intorc.
  await require("./modules/cod-produs").seed().catch((e) => console.error("[cod-produs]", e.message));
  // Istoricul comenzilor Sameday: se importă o singură dată, la prima
  // pornire în care tabelul e gol. Dacă pică, nu oprește aplicația.
  await require("./modules/comenzi-zi").seed().catch((e) => console.error("[comenzi-zi]", e.message));
  // Fisa tehnica a utilajelor (Utilaje_CashMachine_ERP.xlsx). Pune doar ce
  // lipseste: o corectura facuta de om in ERP nu se rescrie la repornire.
  await require("./lib/utilaje-seed").seed().catch((e) => console.error("[utilaje-seed]", e.message));
  // Cursul BNR: o dată la pornire și apoi din șase în șase ore. BNR publică
  // o dată pe zi, pe la 13:00, dar pornirile sunt la ore întâmplătoare — iar
  // o comandă în euro scrisă dimineața nu trebuie să aștepte până mâine.
  // Nu se așteaptă după el: dacă site-ul BNR nu răspunde, ERP-ul pornește la
  // fel, cu cursul de ieri.
  require("./modules/curs").seed().catch((e) => console.error("[curs]", e.message));
  // „SC" din fata numelor de parteneri: strica sortarea si cautarea dupa
  // primele litere. Se taie o data; potrivirile pe nume ignora oricum
  // prefixul de acum (lib/nume-firma.js), deci importul nu face duplicate.
  await require("./lib/curata-nume").curata().catch((e) => console.error("[curata-nume]", e.message));
  require("./modules/warehouse").porneste();
  require("./modules/marketing").porneste();
  require("./modules/inbox").porneste();
  // Culegerea din emailuri: semnături → contacte, în fiecare noapte la 02:00.
  require("./modules/culegere").porneste();
  await auth.curataSesiuni();
  setInterval(() => auth.curataSesiuni(), 60 * 60 * 1000).unref();
  // Parcarea produselor cu cod vechi, fără stoc, nefolosite de 30 de zile
  // (lib/cod-vechi.js): la pornire și apoi din șase în șase ore. Înainte de
  // 17.12.2026 nu parchează nimic.
  const parcheazaCodVechi = () =>
    require("./lib/cod-vechi")
      .parcheaza()
      .catch((e) => console.error("[cod-vechi] parcarea a căzut:", e.message));
  setTimeout(parcheazaCodVechi, 90 * 1000).unref();
  // Comenzile hotărâte „spre depozit / producție" și rămase pe „nouă": statusul
  // lor se aduce la zi o dată, la pornire (lib/indrumare-comanda.js).
  setTimeout(() => {
    require("./lib/indrumare-comanda")
      .aduStatusLaZi()
      .then((n) => n && console.log(`[indrumare] ${n} comenzi aduse la zi cu statusul`))
      .catch((e) => console.error("[indrumare] aducerea la zi a căzut:", e.message));
  }, 60 * 1000).unref();
  setInterval(parcheazaCodVechi, 6 * 60 * 60 * 1000).unref();
  // Costurile rețetelor, la zi cu prețurile FIFO din depozit: la pornire și din 15 în 15 minute (lib/cost.js).
  require("./lib/cost").porneste();
  // CUI-ul partenerilor, cu „RO” sau fără, după ANAF: la pornire și apoi o dată pe săptămână (lib/cui-tva.js).
  require("./lib/cui-tva").porneste();
  setInterval(() => {
    require("./modules/curs").seed().catch(() => null);
  }, 6 * 60 * 60 * 1000).unref();
  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`ERP pornit: http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Eroare la pornirea aplicației:", err);
  process.exit(1);
});
