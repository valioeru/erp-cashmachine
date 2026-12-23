"use strict";
// Autentificare + roluri (multi-utilizator). Sesiuni simple, în memorie
// (cookie httpOnly cu un token aleator) — suficient pentru o aplicație
// internă cu o singură instanță web (planul Render "starter" nu scalează
// orizontal). La un restart/redeploy, toată lumea trebuie să se
// reautentifice — comportament acceptabil pentru un tool intern.
const crypto = require("crypto");
const db = require("./db");

const COOKIE_NAME = "erp_sesiune";
const SESIUNE_DURATA_MS = 30 * 24 * 60 * 60 * 1000; // 30 zile

const ROLURI = {
  admin: "Administrator",
  vanzari: "Agent vânzări",
  financiar: "Financiar / contabilitate",
  depozit: "Achiziții",
  productie: "Producție",
};

// Pentru fiecare rol (în afară de admin, care are acces la tot): lista de
// prefixe de rută la care are voie. Un prefix "/x" dă acces și la "/x/y".
// Ajustabil ulterior — e o primă împărțire rezonabilă pe roluri.
const ACCES_ROL = {
  // Agentul de vânzări vede DOAR CRM-ul (biroul lui, pipeline, lead-uri,
  // clienții lui) și profilul propriu. Tot ce ține de bani pe firmă,
  // facturare, stocuri sau costuri rămâne la admin/financiar.
  vanzari: ["/crm", "/scadente", "/oferte", "/contracte", "/comenzi", "/rfq", "/parteneri", "/taskuri", "/profil", "/produse", "/calculator", "/depozit/comanda", "/warehouse/comanda"],
  financiar: ["/", "/parteneri", "/scadente", "/oferte", "/contracte", "/facturi", "/rapoarte", "/banca", "/taskuri", "/profil", "/angajati", "/salarii", "/costuri", "/financiar", "/comenzi", "/calculator", "/produse", "/logistica", "/avize"],
  // Depozitul e cel care cumpără: vede și Procurement — ofertele, comenzile
  // către furnizori și istoricul de preț. Fără asta, comanda de materie primă
  // ar fi putut fi scrisă doar de admin, adică de o singură persoană.
  depozit: ["/", "/produse", "/stocuri", "/depozite", "/depozit", "/warehouse", "/import", "/taskuri", "/profil", "/comenzi", "/rfq", "/productie", "/procurement", "/rapoarte/stocuri", "/rapoarte/miscari-stoc", "/rapoarte/comenzi", "/facturi/achizitii", "/logistica", "/fulfillment", "/fluxuri"],
  productie: ["/", "/productie", "/produse", "/stocuri", "/taskuri", "/profil", "/comenzi", "/rapoarte/stocuri", "/rapoarte/miscari-stoc", "/rapoarte/comenzi", "/fluxuri"],
};

// ---------------------------------------------------------------------------
// Accesul se dă pe secțiunile din meniul de sus, nu pe roluri fixe.
//
// Rolul rămâne (scrie pe fișa omului ce fel de treabă face), dar cine ce vede
// se bifează bucată cu bucată, din Utilizatori. Administratorul vede tot,
// mereu — nu i se poate lua nimic, ca să nu se încuie cineva pe dinafară.
//
// Aplicația are peste o sută de rute, dar meniul are opt intrări. „ZONE” sunt
// intrările, iar „SECTIUNI” leagă orice rută de intrarea ei — ca „Salarii” să
// cadă sub „Financiar” și „Stocuri” sub „Depozit”.
const ZONE = [
  { cheie: "/", eticheta: "Dashboard", ghid: "dashboard" },
  { cheie: "/crm", eticheta: "Vânzări", ghid: "crm" },
  { cheie: "/comenzi", eticheta: "Comenzi", ghid: "crm" },
  { cheie: "/rfq", eticheta: "Cereri de preț", ghid: "crm" },
  { cheie: "/marketing", eticheta: "Marketing" },
  { cheie: "/depozit", eticheta: "Depozit", ghid: "depozit" },
  { cheie: "/productie", eticheta: "Producție", ghid: "productie" },
  // Generatorul de etichete are bifa lui, ca „Avize": îl folosește și omul de
  // la livrări, fără să vadă de aici comenzile de producție, utilajele și
  // rețetele (Vali, 16.11.2026: „Gabi să aibă acces la generatorul de
  // etichete"). Cine are „Producție” îl are în continuare.
  { cheie: "/productie/etichete", eticheta: "Etichete produs (doar generatorul)", ghid: "productie" },
  { cheie: "/logistica", eticheta: "Logistică" },
  { cheie: "/fulfillment", eticheta: "Fulfillment" },
  { cheie: "/procurement", eticheta: "Procurement" },
  { cheie: "/financiar", eticheta: "Financiar", ghid: "financiar" },
  // Avizele de însoțire au bifa lor, nu atârnă de Financiar: le scoate și
  // omul de la achiziții/livrări (Vali, 03.11.2026: „Gabi Tecuceanu să aibă
  // acces la avize”), fără să vadă de aici banca, salariile și costurile.
  { cheie: "/avize", eticheta: "Avize" },
  // Facturarea are bifa ei, ca „Avize”: cine emite facturile nu trebuie să
  // vadă, din cauza asta, banca, salariile și costurile (Vali, 11.11.2026:
  // „Gabi să poată și factura”). Bifa deschide paginile de facturi și dă
  // dreptul de a valida o factură — vezi areFacturare(). Cine are „Financiar”
  // vede facturile ca până acum.
  { cheie: "/facturi", eticheta: "Facturare (emite facturi)" },
  // Proformele au și ele bifa lor (Vali, 18.11.2026: „vreau să fie și aia
  // bifată” — pentru Gabriela Tecuceanu, lângă Facturare și Avize). Pagina
  // proformelor e deschisă oricui (MEREU_PERMISE): fără bifă omul vede și
  // emite doar pentru comenzile și clienții lui. Bifa îi dă TOATE proformele
  // și emiterea pentru orice comandă — vezi areProforme(). Cine are
  // „Facturare” le are oricum pe toate, ca până acum. Bifa nu dă facturile.
  { cheie: "/proforme", eticheta: "Proforme (toate, pentru orice client)" },
  { cheie: "/rapoarte", eticheta: "Rapoarte", ghid: "rapoarte" },
  // Raportul comenzilor Sameday are bifa lui, ca „Avize”: Gabi Tecuceanu urcă
  // zilnic comenzile aprobate și din ele se face comanda zilei (Vali,
  // 05.11.2026: „adaugă rapoarte doar cu comenzi Sameday, unde să-mi urce ea
  // comenzile zilnice”). Cine are „Rapoarte” îl are în continuare.
  { cheie: "/rapoarte/comenzi-la-zi", eticheta: "Comenzi Sameday (doar raportul)" },
  { cheie: "/buget", eticheta: "Buget" },
  { cheie: "/configurari", eticheta: "Configurări", sensibil: true, ghid: "configurari" },
  { cheie: "/admin/utilizatori", eticheta: "Utilizatori", sensibil: true, ghid: "utilizatori" },
];

// Capitolul de ghid al unei zone. Ce nu e o zonă de meniu (profilul, ghidul
// însuși) primește capitolul de început, cel cu intrarea în cont și bara de sus.
function ghidPentru(zona) {
  const z = ZONE.find((x) => x.cheie === zona);
  return (z && z.ghid) || "start";
}

const SECTIUNI = [
  [["/depozit", "/depozite", "/stocuri", "/warehouse"], "/depozit"],
  [["/financiar", "/facturi", "/parteneri", "/banca", "/angajati", "/salarii", "/costuri", "/import"], "/financiar"],
  // „/comenzi” a stat aici, în zona /crm. A ieșit pe cont propriu ca să aibă
  // intrare proprie în bara de sus și subnavigația ei: atârnată de /crm, se
  // vedea doar de cine avea voie la Vânzări. Nimeni nu pierde accesul din
  // mutarea asta — /comenzi e în MEREU_PERMISE, deci nu mai depinde de nicio
  // bifă.
  [["/comenzi"], "/comenzi"],
  // Proformele se emit din comenzi și stau în meniul lor (Vali, 18.11.2026).
  [["/proforme"], "/comenzi"],
  [["/facturile-mele"], "/comenzi"],
  [["/rfq"], "/rfq"],
  [["/avize"], "/avize"],
  // Lista produselor provizorii e coada de lucru a ACHIZITIILOR, nu a
  // vanzarilor. Fara randul asta ar cadea sub "/produse", adica in zona /crm,
  // iar pagina s-ar deschide cu subnavigatia Vanzari sub ea — se intra dintr-un
  // meniu si se ajunge in altul. Trebuie sa stea INAINTEA randului /crm de mai
  // jos: prefixele se citesc in ordine, iar "/produse" l-ar inghiti primul.
  [["/produse/provizorii"], "/procurement"],
  [["/crm", "/oferte", "/contracte", "/produse", "/calculator", "/scadente", "/taskuri", "/alocari"], "/crm"],
  [["/marketing"], "/marketing"],
  // Înaintea lui „/productie”: prefixele se citesc în ordine.
  [["/productie/etichete"], "/productie/etichete"],
  [["/productie"], "/productie"],
  [["/logistica"], "/logistica"],
  [["/fulfillment"], "/fulfillment"],
  // Fluxurile au intrat sub Productie in bara de sus, deci si dreptul pe
  // ele e tot al Productiei: o zona proprie ar fi insemnat o bifa in plus
  // de dat fiecarui om, pentru o pagina care sta in acelasi meniu.
  [["/fluxuri"], "/productie"],
  [["/procurement"], "/procurement"],
  // Înaintea lui „/rapoarte”: prefixele se citesc în ordine.
  [["/rapoarte/comenzi-la-zi"], "/rapoarte/comenzi-la-zi"],
  [["/rapoarte"], "/rapoarte"],
  [["/buget"], "/buget"],
  [["/configurari"], "/configurari"],
  [["/admin"], "/admin/utilizatori"],
  [["/dashboard"], "/"],
];

function sectiune(activ) {
  const p = String(activ || "/");
  if (p === "/") return "/";
  for (const [prefixe, zona] of SECTIUNI) {
    if (prefixe.some((x) => p === x || p.startsWith(x + "/"))) return zona;
  }
  return p;
}

// O pagină poate ține de mai multe intrări din meniu.
//
// Fișa unui partener e cazul limpede: pentru agent e CLIENTUL LUI, pentru
// financiar e furnizorul de plătit. Stă sub „Financiar” fiindcă acolo se
// aprinde butonul din bara de sus — dar dacă accesul s-ar da tot după asta,
// agenții cărora li s-a bifat „Vânzări” ar primi „Nu ai acces la această
// secțiune” exact pe clienții lor. (S-a și întâmplat.)
//
// Deci: pentru NAVIGARE contează o singură zonă, ca să nu se aprindă două
// butoane deodată; pentru ACCES contează toate — cine are oricare dintre ele
// poate deschide pagina.
const ZONE_IN_PLUS = [
  [["/parteneri", "/contacte"], ["/crm"]],
  // Facturile țin de „Financiar” în meniu, dar le deschide și bifa „Facturare”.
  [["/facturi"], ["/facturi"]],
  // Raportul Sameday are zona lui, dar cine are toate rapoartele nu-l pierde.
  [["/rapoarte/comenzi-la-zi"], ["/rapoarte"]],
  // La fel generatorul de etichete: cine are toată Producția îl are și pe el.
  [["/productie/etichete"], ["/productie"]],
];

function zoneleRutei(pathname) {
  const p = String(pathname || "/");
  const out = [sectiune(p)];
  for (const [prefixe, zone] of ZONE_IN_PLUS) {
    if (prefixe.some((x) => p === x || p.startsWith(x + "/"))) out.push(...zone);
  }
  return [...new Set(out)];
}

// Pagini la care are voie oricine e logat: profilul propriu și ieșirea.
// Fără ele, un om căruia nu i s-a bifat nicio secțiune n-ar putea nici măcar
// să-și schimbe parola.
// Oricine logat poate cere o modificare in soft si poate comenta pe cererea
// altcuiva, indiferent de rol: problema pe care o vede omul de la depozit e
// exact aia care trebuie sa ajunga la administrator. Aprobarea ramane a
// administratorului, verificata separat in modul.
// Marketingul e al tuturor: oricine vorbeste cu un client are de adaugat un
// om nou in agenda, si nu are sens sa astepte o bifa pentru asta. Stergerea
// ramane a administratorului, verificata separat in modul.
// Preturile concurentei le poate scrie oricine: informatia de piata se afla
// la telefon, in fata clientului sau la targ, si se pierde daca omul trebuie
// sa astepte o bifa ca s-o scrie. Stergerea ramane a celui care a scris
// randul si a administratorului, verificata separat in modul. Rapoartele in
// sine stau sub zonele lor (/crm, /procurement, /rapoarte) si se vad dupa
// drepturile obisnuite — aici e doar scrierea.
// Comenzile sunt locul de muncă al tuturor, nu al vânzărilor. Agentul le
// plasează, depozitul se uită la stoc, producția face marfa, financiarul
// facturează — toți patru trebuie să vadă unde e comanda. Până acum
// „Comenzi” atârna sub Vânzări, iar un om de la producție n-are acces la
// /crm: dreptul pe /comenzi îl avea (e în ACCES_ROL la toate rolurile), dar
// butonul care duce acolo nu i se afișa niciodată. A avut aceeași soartă ca
// /dezvoltare, din același motiv, și se repară la fel.
//
// Accesul la PAGINĂ e al tuturor. Ce poate fiecare SĂ FACĂ pe ea rămâne
// împărțit pe roluri, verificat în modul — vezi stariPermise() din
// lib/comenzi-stari.js.
// „/noutati” e aici din acelasi motiv ca „/dezvoltare”: acolo se cere o
// imbunatatire, aici se vede ce s-a facut. Daca ar depinde de o bifa, ar
// vedea-o doar administratorul — adica singurul om care oricum stie ce s-a
// schimbat in ERP. Pagina nu arata nicio cifra din firma, doar ce s-a adaugat.
// „/scan” e al tuturor din același motiv ca „/comenzi”: oricine poate avea în
// mână o etichetă sau un aviz. Pagina în sine nu arată nimic din firmă; ce se
// deschide după scanare trece prin drepturile omului (modules/scan.js).
// „/proforme” e al tuturor ca „/comenzi”: agentul emite proforma comenzii
// lui. Ce comandă și ce proformă are voie fiecare se hotărăște în
// modules/proforme.js (ale lui și ale clienților lui; financiarul, pe toate).
const MEREU_PERMISE = ["/pontaj", "/top-vanzari", "/profil", "/logout", "/ghid", "/dezvoltare", "/noutati", "/updates", "/marketing", "/concurenta", "/email", "/comenzi", "/scan", "/proforme", "/facturile-mele", "/anunturi", "/notificari", "/achizitii-admin"];

// Agentul de vânzări intră și în Depozit, dar numai ca să vadă ce e pe stoc.
// Vali, 30.10.2026: „Agenții de vânzări au și ei acces la secțiunea depozit,
// dar văd doar stoc la zi și nu au activ butonul intrare marfă."
//
// Nu e o bifă: bifa „Depozit" ar da toată zona — harta, intrarea, mutarea,
// ieșirea, configurarea rândurilor. Agentului îi trebuie un singur lucru de
// acolo: să știe, cu clientul la telefon, dacă marfa e și câtă e. Deci
// paginile de aici i se deschid pe rol, oricare i-ar fi bifele, și numai ele.
// Potrivirea e exactă, nu pe prefix: „/stocuri/ct-park/stoc/altceva" nu trece.
// Cine are bifa „Depozit" îl are tot, ca până acum.
//
// Ce nu vede agentul pe pagina de stoc (furnizorul, prețul de intrare) se
// hotărăște în modules/ct-park.js — aceeași regulă ca la Cereri de preț.
//
// De pe 09.11.2026 pagina e a TUTUROR celor logați, nu doar a agenților. Vali:
// „asta cu stocul să fie în Depozit, în principal, și userii să aibă acces la
// această pagină, nu la tot depozitul." Cu ea vin rezervările făcute de pe
// pagină (modules/stoc-la-zi.js): lista lor, rezervarea și eliberarea. Cine are
// voie să rezerve și să elibereze se hotărăște acolo (lib/rezervari-agenti.js);
// aici e doar ușa.
const PAGINI_AGENT = ["/stocuri/ct-park/stoc", "/stocuri/ct-park/stoc/rezervari", "/stocuri/ct-park/stoc/rezerva"];
const RUTE_REZERVARI = /^\/stocuri\/ct-park\/stoc\/rezervari\/\d+\/elibereaza$/;

// Agentul deschide factura unui client de-al lui. Vali, 17.11.2026: „Când dau
// click pe facturi în lista din biroul lor, agenții nu pot deschide factura că
// nu au permisiunea; dă-le această permisiune."
//
// Biroul agentului (/crm/birou) și fișa clientului arată facturile clienților
// lui, cu legătură spre fiecare — iar legătura ducea la „Nu ai acces". Ușa
// asta deschide DOAR pagina unei facturi (/facturi/<număr>), doar celor care
// au Vânzările. Lista de facturi, facturile de achiziție, plata, anularea,
// validarea și trimiterea în SmartBill au alte adrese și rămân închise. Ce
// factură anume are voie să vadă (doar ale clienților lui, doar de citit) se
// hotărăște în modules/facturi.js.
// De la 18.11.2026 și foaia de tipărit și PDF-ul din SmartBill ale aceleiași
// facturi („văd factura emisă și o pot inclusiv downloada sau printa").
// De la 03.12.2026 și trimiterea facturii către client, de pe emailul agentului.
const RUTA_FACTURA = /^\/facturi\/\d+(\/(tipar|pdf|trimite))?$/;

// Agentul face avize de însoțire pentru clienții lui. Vali, 18.11.2026: „Și
// lasă-i să facă și avize de însoțire, de asemenea."
//
// Ușa deschide lista, avizul nou și foaia unui aviz, celor care au Vânzările.
// Ce vede și pentru cine are voie să emită (doar clienții lui) se hotărăște în
// modules/avize.js; contorul și anularea au alte adrese și rămân închise.
// Cine are bifa „Avize" lucrează ca până acum, pe toți clienții — `areAvize`.
// …și livrarea de pe avizul lui (adresa și persoana de contact, 09.12.2026).
const RUTE_AVIZ_AGENT = /^\/avize(\/nou|\/\d+|\/\d+\/livrare)?$/;

function sectiuniLista(v) {
  return String(v || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

// Cine are voie să VALIDEZE o factură — adică s-o emită: capătă număr, scade
// stocul și pleacă în SmartBill. Administratorul, rolul financiar (ca până
// acum) și oricine are bifa „Facturare”. Bifa „Financiar” singură nu ajunge:
// ea arată facturile, nu le emite — așa era și înainte.
function areFacturare(u) {
  if (!u || typeof u !== "object") return false;
  if (u.rol === "admin" || u.rol === "financiar") return true;
  return sectiuniLista(u.sectiuni).includes("/facturi");
}

// Are omul TOATE proformele — le vede pe ale oricui și emite pentru orice
// comandă? Administratorul, cine poate factura (ca până acum) și cine are bifa
// „Proforme”. Fără niciuna, rămâne cu ale lui (modules/proforme.js).
function areProforme(u) {
  if (!u || typeof u !== "object") return false;
  if (areFacturare(u)) return true;
  return sectiuniLista(u.sectiuni).includes("/proforme");
}

// „u” poate fi utilizatorul întreg (cazul normal) sau doar rolul, ca să nu se
// rupă apelurile vechi.
function poateAccesa(u, pathname) {
  const rol = typeof u === "string" ? u : u && u.rol;
  if (rol === "admin") return true;
  const p = String(pathname || "/");
  if (MEREU_PERMISE.some((x) => p === x || p.startsWith(x + "/"))) return true;
  if (rol && (PAGINI_AGENT.includes(p) || RUTE_REZERVARI.test(p))) return true;
  if (RUTA_FACTURA.test(p) && poateAccesa(u, "/crm/birou")) return true;
  if (RUTE_AVIZ_AGENT.test(p) && poateAccesa(u, "/crm/birou")) return true;

  const alese = typeof u === "string" ? [] : sectiuniLista(u && u.sectiuni);
  if (alese.length) return zoneleRutei(p).some((z) => alese.includes(z));

  // Cât timp adminul n-a bifat nimic pentru omul ăsta, rămâne împărțirea
  // veche pe roluri — ca nimeni să nu rămână pe dinafară după actualizare.
  const prefixe = ACCES_ROL[rol];
  if (!prefixe) return false;
  return prefixe.some((x) => (x === "/" ? p === "/" : p === x || p.startsWith(x + "/") || p.startsWith(x)));
}

// Are omul Avizele întregi (bifa „Avize" sau rolul care le avea dintotdeauna),
// nu doar ușa agentului? Aceeași socoteală ca în poateAccesa, fără uși.
function areAvize(u) {
  if (!u || typeof u !== "object") return false;
  if (u.rol === "admin") return true;
  const alese = sectiuniLista(u.sectiuni);
  if (alese.length) return alese.includes("/avize");
  const prefixe = ACCES_ROL[u.rol];
  return Boolean(prefixe && prefixe.some((x) => x !== "/" && ("/avize" === x || "/avize".startsWith(x + "/"))));
}

// Pagina pe care intră omul după parolă când n-are Dashboardul (Vali,
// 03.12.2026, cu poza lui Iulian de la depozit pe „Nu ai acces": „ar trebui să
// intre direct în secțiunea lui de depozit"). Fiecare rol își are locul lui de
// muncă întâi; apoi orice altă pagină pe care o poate deschide. Cine n-are
// nimic din ele ajunge la Comenzi, deschise oricui are cont.
const START_PE_ROL = {
  depozit: ["/depozit/de-livrat", "/depozit", "/stocuri/ct-park"],
  productie: ["/productie", "/productie/etichete"],
  vanzari: ["/crm/birou", "/comenzi"],
  achizitii: ["/procurement", "/rfq", "/facturi/achizitii"],
  financiar: ["/financiar", "/facturi"],
};
const START_ORICINE = ["/", "/crm/birou", "/depozit/de-livrat", "/depozit", "/productie", "/productie/etichete", "/logistica", "/fulfillment", "/procurement", "/financiar", "/facturi", "/rapoarte", "/comenzi", "/stocuri/ct-park/stoc"];
// Contul terminalului din depozit (Vali, 19.12.2026: „contul scanner 1 să se deschidă automat cu
// pagina scanner"): orice cont cu „scanner" / „scaner" în nume sau în email intră direct pe scaner.
const PAGINA_SCANER = "/stocuri/ct-park/scaner";
function eContScaner(u) {
  if (!u || typeof u !== "object") return false;
  return /scann?er/i.test(String(u.nume || "")) || /scann?er/i.test(String(u.email || "").split("@")[0]);
}
function paginaDeStart(u) {
  if (!u || typeof u !== "object") return "/login";
  if (eContScaner(u) && poateAccesa(u, PAGINA_SCANER)) return PAGINA_SCANER;
  const candidati = (START_PE_ROL[u.rol] || []).concat(START_ORICINE);
  return candidati.find((h) => poateAccesa(u, h)) || "/profil";
}

// --- parole -----------------------------------------------------------
function hashParola(parola) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(parola, salt, 64).toString("hex");
  return { hash, salt };
}

function verificaParola(parola, hash, salt) {
  if (!hash || !salt) return false;
  const incercare = crypto.scryptSync(parola, salt, 64).toString("hex");
  const a = Buffer.from(incercare, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// --- sesiuni (în baza de date) ------------------------------------------
// Ținute în DB, nu în memorie: altfel fiecare redeploy deconectează pe toată
// lumea. Tokenul e aleatoriu pe 32 de octeți; expirarea se verifică la
// fiecare cerere, iar sesiunile expirate se curăță din mers.
async function creeazaSesiune(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expira = new Date(Date.now() + SESIUNE_DURATA_MS).toISOString().slice(0, 19).replace("T", " ");
  await db.prepare("INSERT INTO sesiuni (token, utilizator_id, expira_la) VALUES (?, ?, ?)").run(token, userId, expira);
  return token;
}

async function stergeSesiune(token) {
  if (!token) return;
  await db.prepare("DELETE FROM sesiuni WHERE token = ?").run(token);
}

async function utilizatorDinToken(token) {
  if (!token) return null;
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const s = await db.prepare("SELECT utilizator_id, expira_la FROM sesiuni WHERE token = ?").get(token);
  if (!s) return null;
  if (String(s.expira_la) < acum) {
    await db.prepare("DELETE FROM sesiuni WHERE token = ?").run(token);
    return null;
  }
  const user = await db
    .prepare("SELECT id, nume, email, rol, activ, poza, sectiuni, COALESCE(comision_procent,2) AS comision_procent, COALESCE(parola_temporara,0) AS parola_temporara FROM utilizatori WHERE id = ?")
    .get(s.utilizator_id);
  if (!user || !user.activ) return null;
  return user;
}

// Curăță periodic sesiunile expirate (o dată pe oră e suficient).
async function curataSesiuni() {
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  try {
    await db.prepare("DELETE FROM sesiuni WHERE expira_la < ?").run(acum);
  } catch (e) {
    /* nu blocăm aplicația pentru curățenie */
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function cookieSesiune(token, opts) {
  const secure = opts && opts.secure ? "; Secure" : "";
  const maxAge = Math.floor(SESIUNE_DURATA_MS / 1000);
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function cookieStergere() {
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

module.exports = {
  curataSesiuni,
  COOKIE_NAME,
  ROLURI,
  ACCES_ROL,
  paginaDeStart,
  eContScaner,
  PAGINA_SCANER,
  ZONE,
  // Exportată ca s-o poată citi test-rute.js. Își ținea propria copie a
  // listei, iar copia a rămas în urmă: „/noutati" și „/updates" erau permise
  // oricui de luni de zile, dar testul le raporta ca pagini la care n-are
  // nimeni acces. Un test care minte e mai rău decât niciun test — data
  // viitoare se trece peste el și odată cu el peste o problemă adevărată.
  MEREU_PERMISE,
  PAGINI_AGENT,
  ghidPentru,
  sectiune,
  zoneleRutei,
  sectiuniLista,
  poateAccesa,
  areFacturare,
  areProforme,
  areAvize,
  hashParola,
  verificaParola,
  creeazaSesiune,
  stergeSesiune,
  utilizatorDinToken,
  parseCookies,
  cookieSesiune,
  cookieStergere,
};
