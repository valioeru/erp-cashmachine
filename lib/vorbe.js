"use strict";
// Vorbe în glumă prin tot ERP-ul, pentru cel care tocmai a făcut ceva.
//
// CE A CERUT VALI, 04.12.2026:
//   „Tot ERP-ul, când se emite o factură sau orice acțiune, să fie presărat cu
//    mesaje funny adresate celui ce a completat, trimis etc."
//
// CUM MERGE. Orice acțiune din ERP e un formular trimis (POST) care, dacă a
// reușit, te duce pe o pagină (redirect). Exact acolo, în lib/router.js, se
// alege o vorbă după ce fel de acțiune a fost și se pune într-un cookie de
// jumătate de minut. Pagina următoare (lib/render.js, layout) o arată ca
// bilețel în colț, câteva secunde, și șterge cookie-ul. Niciun modul nu
// trebuie să știe de asta: o rută nouă primește glume fără să scrie nimic.
//
// CÂND APARE. Mereu la lucrurile mari (factură, comandă, aviz, ieșire din
// depozit, ofertă, încasare, aprobare). La restul — salvări, mutări, bife —
// doar din când în când (una din trei), ca să rămână „presărat", nu sâcâitor.
// Niciodată când acțiunea a dat greș (redirect cu „eroare" sau „N-am…"), la
// login/logout, la bifele de „văzut" și la cererea de comision, care are
// vorbele ei (lib/glume-comision.js).
//
// REGULI PENTRU CINE MAI ADAUGĂ. Se râde de hârtii, de ERP, de SmartBill, de
// ANAF, de calendar și de Vali. Nu de omul care a apăsat, nu de colegi, nu de
// clienți cu numele. La anulări și ștergeri tonul e blând: poate omului nu-i
// arde. {nume} = prenumele celui care a făcut acțiunea.

const FEL = [
  { nume: "factura_validata", re: /^\/facturi\/[^/]+\/valideaza$/, mereu: true, vorbe: [
    "Factură validată, {nume}. ANAF-ul a simțit o ușoară gâdilătură.",
    "{nume}, factura a plecat în lume. Să vină înapoi cu bani.",
    "Validată. {nume}, SmartBill îți mulțumește în felul lui: tăcând.",
    "Încă o factură, {nume}. Contabilitatea aplaudă pe dinăuntru.",
    "{nume}, ai transformat marfă în hârtie. Urmează partea grea: hârtia în bani.",
  ] },
  { nume: "factura_facuta", re: /^\/comenzi\/[^/]+\/(facturare|factureaza|factureaza-partial)$|^\/facturi$/, mereu: true, vorbe: [
    "Ciornă făcută, {nume}. Acum așteaptă validarea — nu te uita urât la financiar, se grăbește.",
    "{nume}, factura e în sala de așteptare. Are și reviste.",
    "Făcută, {nume}. Dacă e și corectă, azi e o zi bună.",
    "{nume}, ai facturat. Clientul încă nu știe ce noroc are.",
  ] },
  { nume: "plata", re: /^\/facturi\/[^/]+\/plata$/, mereu: true, vorbe: [
    "Bani intrați, {nume}. Cuvântul preferat al lui Vali, după „încasat”.",
    "{nume}, o încasare. Notează ziua, unii clienți fac asta rar.",
    "Încasare trecută, {nume}. Soldul a zâmbit puțin.",
  ] },
  { nume: "comanda_noua", re: /^\/comenzi$|^\/comenzi\/produs-configurat\/creeaza$/, mereu: true, vorbe: [
    "Comandă nouă, {nume}. Depozitul a auzit și deja se preface ocupat.",
    "{nume}, comanda e înăuntru. De aici se ocupă ERP-ul; tu poți să mai vinzi una.",
    "Bravo, {nume}. Încă o comandă — producția îți transmite salutări, printre dinți.",
    "Comandă plasată, {nume}. Clientul e fericit, stocul e îngrijorat.",
  ] },
  { nume: "comanda_validata", re: /^\/comenzi\/[^/]+\/valideaza$/, mereu: true, vorbe: [
    "Validată, {nume}. Anunțul a plecat; acum toată lumea știe că e de muncă.",
    "{nume}, comanda e oficială. Nu mai e cale de întoarcere — decât butonul „Modifică”.",
  ] },
  { nume: "aviz", re: /^\/avize$/, mereu: true, vorbe: [
    "Aviz emis, {nume}. Marfa are acte, șoferul n-are scuze.",
    "{nume}, avizul e gata. Dacă întreabă cineva la poartă: da, e pe bune.",
    "Aviz făcut, {nume}. Hârtia călătorește cu marfa, tu rămâi cu gloria.",
  ] },
  { nume: "iesire_depozit", re: /^\/stocuri\/ct-park\/(iesire|palet\/[^/]+\/scoate(-partial)?)$/, mereu: true, vorbe: [
    "A ieșit din depozit, {nume}. Raftul respiră, stocul a slăbit sănătos.",
    "{nume}, marfă scoasă. Acum se poate și factura — vezi că se bucură cineva.",
    "Ieșire trecută, {nume}. Paletul îți mulțumește că l-ai băgat în seamă.",
  ] },
  { nume: "intrare_depozit", re: /^\/stocuri\/ct-park\/(intrare|gata\/(receptie|cerere)\/[^/]+\/(raft|inchide))$/, mereu: true, vorbe: [
    "Marfă primită, {nume}. Depozitul e mai bogat, iar rafturile mai strânse.",
    "{nume}, recepție făcută. Stocul la zi chiar e la zi. Rar, dar frumos.",
  ] },
  { nume: "oferta", re: /^\/oferte$|^\/oferte\/[^/]+\/(versiune-noua|spre-comanda|spre-contract)$/, mereu: true, vorbe: [
    "Ofertă lucrată, {nume}. Să răspundă clientul la fel de repede cum ai scris-o.",
    "{nume}, oferta e gata. Dacă zice „mă mai gândesc”, se numără tot ca progres.",
    "Frumoasă ofertă, {nume}. Prețul l-am văzut doar noi doi și ERP-ul.",
  ] },
  { nume: "aprobare", re: /\/(aproba|confirma|accepta)$/, mereu: true, vorbe: [
    "Aprobat, {nume}. Cineva tocmai a răsuflat ușurat la alt birou.",
    "{nume}, ai zis „da”. În ERP, asta ține loc de strângere de mână.",
  ] },
  { nume: "refuz", re: /\/(respinge|refuza)$/, mereu: true, vorbe: [
    "Respins, {nume}. Cu eleganță, sperăm.",
    "{nume}, ai zis „nu”. E și ăsta un răspuns, și măcar e scris.",
  ] },
  { nume: "trimis", re: /\/(trimite|trimite-email|email)$/, mereu: true, vorbe: [
    "A plecat, {nume}. De-acum e treaba celuilalt să răspundă.",
    "{nume}, trimis. Mingea e în terenul lor; tu ia-ți o cafea.",
    "Trimis, {nume}. Dacă nu răspund până mâine, n-ai greșit tu adresa.",
  ] },
  { nume: "stergere", re: /\/(sterge|anuleaza|scoate|desfa)$/, mereu: false, vorbe: [
    "Gata, {nume}, s-a dus. Ce se întâmplă în ERP rămâne, totuși, în istoric.",
    "{nume}, șters. Dacă a fost din greșeală, ne prefacem că n-am văzut.",
    "Anulat, {nume}. Se mai întâmplă și la case mai mari.",
  ] },
];
const DIVERSE = [
  "Salvat, {nume}. ERP-ul a notat și promite să nu uite.",
  "{nume}, făcut. Dacă era ușor, îl făcea Vali.",
  "Gata, {nume}. Încă un pas mic pentru tine, un rând în plus în baza de date.",
  "S-a înregistrat, {nume}. Nimeni n-a fost rănit în timpul acestei operațiuni.",
  "{nume}, merge treaba. Nu spune nimănui, că ne dau mai mult de lucru.",
  "Notat, {nume}. Serverul zice „cu plăcere”.",
];
// Unde nu se glumește deloc.
const FARA = /^\/(login|logout|parola|profil)(\/|$)|\/(vazut|vazute|contor|comuta|citit|citite)$|^\/crm\/comision\/cerere$|^\/api\/|^\/notificari/;
const CAT_DE_DES = 1 / 3;

function prenume(nume) {
  return String(nume || "").trim().split(/\s+/)[0] || "";
}
const dinLista = (lista, r) => lista[Math.min(lista.length - 1, Math.floor(r * lista.length))];

// Vorba pentru o acțiune reușită, sau null.
//   cale — calea POST-ului; location — unde duce redirectul; user — cine a făcut
//   aleator — doi sorți în [0,1) (pentru teste); altfel Math.random
function pentru({ cale, location, user, aleator }) {
  const p = prenume(user && user.nume);
  if (!p) return null;
  const c = String(cale || "").replace(/\/+$/, "") || "/";
  if (FARA.test(c)) return null;
  let loc = String(location || "");
  try { loc = decodeURIComponent(loc); } catch (e) { /* rămâne cum e */ }
  if (/eroare|refuz|N-am |nu s-a|Nu s-a|nu se poate|Nu se poate/.test(loc)) return null;
  const [r1, r2] = aleator || [Math.random(), Math.random()];
  const fel = FEL.find((f) => f.re.test(c));
  if (!(fel && fel.mereu) && r1 >= CAT_DE_DES) return null;
  return dinLista(fel ? fel.vorbe : DIVERSE, r2).replace(/\{nume\}/g, p);
}

const COOKIE = "vorba";
const antetCookie = (text) => `${COOKIE}=${encodeURIComponent(text)}; Path=/; Max-Age=30; SameSite=Lax`;

// Pus de lib/router.js pe răspunsul unui POST: la redirect adaugă cookie-ul.
function peRaspuns(req, res, cale) {
  const user = req && req.utilizator;
  if (!user || !res || typeof res.writeHead !== "function") return;
  const vechi = res.writeHead;
  res.writeHead = function (cod, antete) {
    try {
      const a = antete && typeof antete === "object" && !Array.isArray(antete) ? antete : null;
      if (a && (cod === 302 || cod === 303) && a.Location) {
        const text = pentru({ cale, location: a.Location, user });
        if (text) {
          const avea = a["Set-Cookie"];
          a["Set-Cookie"] = avea ? [].concat(avea, antetCookie(text)) : antetCookie(text);
        }
      }
    } catch (e) { /* gluma nu strică nicio acțiune */ }
    return vechi.apply(this, arguments);
  };
}

// Bilețelul din colț, pe orice pagină cu layout.
function script() {
  return `<script>
(function () {
  try {
    var m = document.cookie.match(/(?:^|; )${COOKIE}=([^;]*)/);
    if (!m) return;
    document.cookie = "${COOKIE}=; Path=/; Max-Age=0; SameSite=Lax";
    var text = decodeURIComponent(m[1]);
    if (!text) return;
    var b = document.createElement("div");
    b.setAttribute("data-vorba", "");
    b.setAttribute("role", "status");
    b.textContent = "😏 " + text;
    b.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:9999;max-width:340px;padding:10px 14px;border-radius:10px;background:#fff8e1;border:1px solid #f3e2a9;box-shadow:0 6px 20px rgba(0,0,0,.15);font-size:14px;line-height:1.4;cursor:pointer;transition:opacity .4s";
    b.title = "Apasă ca să dispară";
    var pleaca = function () { b.style.opacity = "0"; setTimeout(function () { if (b.parentNode) b.parentNode.removeChild(b); }, 450); };
    b.addEventListener("click", pleaca);
    document.body.appendChild(b);
    setTimeout(pleaca, 7000);
  } catch (e) {}
})();
</script>`;
}

module.exports = { pentru, peRaspuns, script, antetCookie, prenume, FEL, DIVERSE, COOKIE };
