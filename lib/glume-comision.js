"use strict";
// O vorbă în glumă pe pagina de comision a agentului.
//
// CE A CERUT VALI, 04.12.2026:
//   „Când trimiți comisionul sau în dashboard-ul agentului, când se uită la
//    comision și după ce dă send, să apară un mesaj glumeț/sarcastic pentru
//    acel agent, dar nu supărător."
//
// CE FACE. Două momente:
//   – când agentul își deschide „Comisionul meu": o vorbă potrivită cu ce vede
//     (n-are nimic de luat / are, dar cererea nu e deschisă / are și poate cere);
//   – după ce a trimis cererea de plată: alta, despre cererea plecată.
// Apare doar agentului pe pagina LUI. Adminul care se uită la comisionul altuia
// nu o vede: gluma e pentru om, nu despre om.
//
// REGULI PENTRU CINE MAI ADAUGĂ. Mișto mic la adresa agentului (Vali: „nu eu
// ținta"), de bani, de calendar, de buton — nu de Vali, nu de alt coleg.
// Fără sume în glumă (suma e deja pe pagină, cu cifre adevărate).
// {nume} = prenumele agentului.
//
// La privit, vorba e aceeași toată ziua pentru același om (nu sare la fiecare
// refresh) și se schimbă a doua zi. După trimitere se alege la întâmplare.

const NIMIC = [
  "{nume}, disponibil: zero. Partea bună: nici n-ai ce pierde.",
  "Aici e liniște, {nume}. Comisionul vine după încasări, iar încasările vin după un telefon la client.",
  "Zero lei, {nume}. Pagina merge, am verificat. De data asta nu e de la ERP.",
  "{nume}, comisionul tău e momentan la client, în cont. Îl poți chema acasă cu o factură încasată.",
  "Nimic de luat deocamdată, {nume}. Refresh-ul nu ajută — am încercat și noi.",
  "{nume}, soldul e la dietă. Se rezolvă cu o încasare, nu cu sport.",
  "{nume}, dacă mângâiai și tu mai des tastatura, poate creștea și comisionul.",
  "Zero, {nume}. Telefonul ăla de pe birou știe să și sune clienți, nu doar să primească.",
  "{nume}, comisionul nu vine din refresh. Am fi fost cu toții bogați.",
];
const ARE_DAR_INCHIS = [
  "Banii sunt aici, {nume}, dar butonul se deschide pe 25. Până atunci îi poți privi, e gratuit.",
  "{nume}, comisionul stă cuminte și te așteaptă. Calendarul, mai puțin.",
  "Se adună frumos, {nume}. Mai sunt câteva zile în care poate crește — nu-l deranja.",
  "{nume}, ai de luat, dar nu azi. Răbdarea nu se comisionează, din păcate.",
  "Arată bine, {nume}. Până pe 25 e doar de admirat, ca vitrina de la cofetărie.",
  "{nume}, mai e timp până pe 25. Câteva telefoane în plus și suma de sus nu se supără.",
  "Merge, {nume}. Cu puțin mai multă tastatură și mai puțină cafea, mergea și mai bine.",
];
const ARE_SI_POATE = [
  "{nume}, butonul e deschis. Știm că pe ăsta îl găsești fără ajutor.",
  "Zi de salariu sufletesc, {nume}. Apasă cu încredere, mailul știe drumul.",
  "{nume}, banii te-au recunoscut și dau din coadă. Butonul e mai jos.",
  "Se poate cere, {nume}. Cine lasă pe luna viitoare primește report, nu dobândă.",
  "{nume}, ăsta e momentul pentru care completezi CRM-ul tot anul. Sau ar trebui.",
  "Fereastra e deschisă, {nume}. Nu e curent, e comision.",
  "{nume}, poți cere. Dacă suma ți se pare mică, tastatura știe de ce.",
  "Butonul merge, {nume}. Și butonul „Comandă nouă” merge, să știi.",
];
const TRIMIS = [
  "A plecat, {nume}. Cel mai rapid formular completat de tine luna asta.",
  "Cerere trimisă, {nume}. Poți închide pagina — banii nu vin mai repede dacă dai refresh.",
  "{nume}, cererea a plecat. La asta n-a trebuit să te roage nimeni de două ori.",
  "Trimis, {nume}. De aici încolo e treaba contabilității și a răbdării tale.",
  "S-a dus cererea, {nume}. Acum poți vinde liniștit ca să ai ce cere și luna viitoare.",
  "{nume}, mailul a plecat mai repede decât plătesc unii clienți. Ceea ce nu e greu.",
  "Cerut, {nume}. Luna viitoare, cu tastatura mai mângâiată, ceri mai mult.",
  "{nume}, ai apăsat „cer” cu o viteză pe care n-o vedem la „ofertă nouă”.",
  "Gata, {nume}. Dacă ai completa și CRM-ul cu viteza asta, am fi departe.",
];

// Prenumele: primul cuvânt din nume; fără nume, un „colega/colegul" neutru.
function prenume(nume) {
  const p = String(nume || "").trim().split(/\s+/)[0] || "";
  return p || "Șefu'";
}
// Aceeași alegere pentru aceeași cheie (agent + zi), fără Math.random.
function dinCheie(lista, cheie) {
  let h = 0;
  for (const ch of String(cheie)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return lista[h % lista.length];
}
const pune = (text, nume) => text.replace(/\{nume\}/g, prenume(nume));

// Când se uită la comision.
//   disponibil — cât are de luat acum; deschisa — se poate cere azi
function laPrivit({ agent, disponibil, deschisa, zi }) {
  const lista = !(Number(disponibil) > 0.005) ? NIMIC : deschisa ? ARE_SI_POATE : ARE_DAR_INCHIS;
  return pune(dinCheie(lista, `${agent && agent.id}:${zi || ""}`), agent && agent.nume);
}
// După ce a trimis cererea.
function dupaTrimis({ agent, aleator }) {
  const r = typeof aleator === "number" ? aleator : Math.random();
  return pune(TRIMIS[Math.min(TRIMIS.length - 1, Math.floor(r * TRIMIS.length))], agent && agent.nume);
}

function html(text, esc) {
  if (!text) return "";
  return `<div data-gluma-comision style="margin:0 0 14px;padding:8px 12px;border-radius:8px;background:#fff8e1;border:1px solid #f3e2a9;font-size:14px">😏 ${esc(text)}</div>`;
}

module.exports = { laPrivit, dupaTrimis, html, prenume, NIMIC, ARE_DAR_INCHIS, ARE_SI_POATE, TRIMIS };
