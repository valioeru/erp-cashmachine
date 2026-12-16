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
// REGULI PENTRU CINE MAI ADAUGĂ. Mișto mic la adresa celui care a apăsat:
// de cafea, de pauze, de click, de cât de „greu" a fost. Nu de cât vinde, nu
// de cum arată, nu de Vali, de colegi sau de clienți. Fără forme de gen
// („obosit/obosită"): aceeași vorbă merge la oricine.

const FEL = [
  { nume: "factura_validata", re: /^\/facturi\/[^/]+\/valideaza$/, mereu: true, inceput: [
    "Factură validată, {nume}.", "{nume}, ai validat o factură.", "Validată, {nume}.", "Încă o factură bifată, {nume}.", "{nume}, factura a plecat în lume.",
  ] },
  { nume: "factura_facuta", re: /^\/comenzi\/[^/]+\/(facturare|factureaza|factureaza-partial)$|^\/facturi$/, mereu: true, inceput: [
    "Ciornă de factură făcută, {nume}.", "{nume}, ai facturat.", "Factura e în așteptare, {nume}.", "Ai făcut o factură, {nume}.", "{nume}, factura e gata de validat.",
  ] },
  { nume: "plata", re: /^\/facturi\/[^/]+\/plata$/, mereu: true, inceput: [
    "Încasare trecută, {nume}.", "{nume}, ai notat o plată.", "Bani intrați, {nume}.", "Plată înregistrată, {nume}.",
  ] },
  { nume: "comanda_noua", re: /^\/comenzi$|^\/comenzi\/produs-configurat\/creeaza$/, mereu: true, inceput: [
    "Comandă nouă, {nume}.", "{nume}, ai pus o comandă.", "Comanda e înăuntru, {nume}.", "Încă o comandă, {nume}.", "{nume}, comandă plasată.",
  ] },
  { nume: "comanda_validata", re: /^\/comenzi\/[^/]+\/valideaza$/, mereu: true, inceput: [
    "Comandă validată, {nume}.", "{nume}, comanda e oficială.", "Validată, {nume}.", "Ai dat drumul comenzii, {nume}.",
  ] },
  { nume: "aviz", re: /^\/avize$/, mereu: true, inceput: [
    "Aviz emis, {nume}.", "{nume}, avizul e gata.", "Aviz făcut, {nume}.", "Marfa are acte, {nume}.",
  ] },
  { nume: "iesire_depozit", re: /^\/stocuri\/ct-park\/(iesire|palet\/[^/]+\/scoate(-partial)?)$/, mereu: true, inceput: [
    "Marfă scoasă din depozit, {nume}.", "{nume}, ieșirea e trecută.", "A ieșit din depozit, {nume}.", "Palet rezolvat, {nume}.",
  ] },
  { nume: "intrare_depozit", re: /^\/stocuri\/ct-park\/(intrare|gata\/(receptie|cerere)\/[^/]+\/(raft|inchide))$/, mereu: true, inceput: [
    "Marfă primită, {nume}.", "{nume}, recepția e făcută.", "Pus la raft, {nume}.", "Intrare trecută, {nume}.",
  ] },
  { nume: "oferta", re: /^\/oferte$|^\/oferte\/[^/]+\/(versiune-noua|spre-comanda|spre-contract)$/, mereu: true, inceput: [
    "Ofertă lucrată, {nume}.", "{nume}, oferta e gata.", "Ai făcut o ofertă, {nume}.", "Ofertă salvată, {nume}.",
  ] },
  { nume: "aprobare", re: /\/(aproba|confirma|accepta)$/, mereu: true, inceput: [
    "Aprobat, {nume}.", "{nume}, ai zis „da”.", "Confirmat, {nume}.", "Ai aprobat, {nume}.",
  ] },
  { nume: "refuz", re: /\/(respinge|refuza)$/, mereu: true, inceput: [
    "Respins, {nume}.", "{nume}, ai zis „nu”.", "Refuzat, {nume}.",
  ] },
  { nume: "trimis", re: /\/(trimite|trimite-email|email)$/, mereu: true, inceput: [
    "Trimis, {nume}.", "A plecat, {nume}.", "{nume}, ai trimis.", "S-a dus, {nume}.",
  ] },
  { nume: "stergere", re: /\/(sterge|anuleaza|scoate|desfa)$/, mereu: false, inceput: [
    "Șters, {nume}.", "{nume}, s-a dus.", "Anulat, {nume}.", "Gata, {nume}, nu mai e.",
  ] },
];
const DIVERSE = ["Salvat, {nume}.", "{nume}, s-a înregistrat.", "Făcut, {nume}.", "Notat, {nume}.", "Gata, {nume}.", "{nume}, merge."];

// Poantele: mișto mic, la adresa celui care a apăsat. Fără {nume} (e în
// început), fără sume, fără nimic despre cât vinde omul sau cât e de bun.
const POANTE = [
  "Poți să te lauzi la cafea.",
  "Ia o pauză, ai muncit aproape un minut.",
  "Și fără să suni pe nimeni să te ajute. Creștem.",
  "Ai nimerit butonul din prima. Se notează.",
  "Dacă era concurs, luai mențiune.",
  "Nu-ți ieși din mână. Sau din scaun.",
  "Acum poți să te uiți iar pe telefon, cu conștiința împăcată.",
  "Cafeaua aia chiar și-a făcut efectul.",
  "Cine zicea că nu te pricepi la calculatoare?",
  "Un click, o victorie. Micuță, dar a ta.",
  "Trece și asta la realizările zilei. Lista e scurtă, dar crește.",
  "Vezi că poți și fără să oftezi?",
  "Ți-a luat mai puțin decât să alegi ce mănânci la prânz.",
  "Azi ai venit cu chef. Ne îngrijorează puțin.",
  "Calm, nu te obosi dintr-odată.",
  "Mai ai puțin și ajungi să-ți placă ERP-ul.",
  "Să nu spui că n-ai făcut nimic azi.",
  "Acum chiar ai treabă, nu doar aerul că ai.",
  "Mouse-ul tău cere spor de muncă.",
  "Dacă te întreabă cineva ce-ai lucrat azi, ai răspuns.",
  "Ți-a ieșit. Nu te întreba cum.",
  "Ai apăsat cu atâta siguranță, zici că știai ce faci.",
  "Încă puțin și ceri mărire.",
  "Tastatura ta n-a mai văzut atâta acțiune de luni.",
  "Felicitări, ai învins un formular.",
  "Formularul n-a avut nicio șansă.",
  "Ai completat tot? Chiar tot? Respect.",
  "Fără nicio eroare. Verifică totuși, așa, de formă.",
  "Erai pe pilot automat sau chiar ai citit ce scria?",
  "Și totul înainte de pauza de țigară. Sau după, nu judecăm.",
  "Productivitate cât pentru toată dimineața.",
  "Cu ritmul ăsta termini până la pensie.",
  "Poți să-ți treci asta în CV.",
  "Mama ta ar fi mândră.",
  "Dacă mângâiai tastatura așa mai des, poate creștea și comisionul.",
  "Mai multe click-uri din astea și poate se vede și la salariu.",
  "Tastatura zice că ar mai suporta câteva comenzi pe zi.",
  "Dacă ai tasta la fel de des cum bei cafea, eram pe bursă.",
  "Vezi că ERP-ul nu mușcă? Poți intra în el și mai des.",
  "Încă vreo zece din astea și nu te mai întreabă nimeni ce faci toată ziua.",
  "Dacă puneai atâta suflet și în telefoanele la clienți, erai departe.",
  "Tastatura ta credea că a ieșit la pensie.",
  "Comisionul nu crește singur, dar azi măcar l-ai udat.",
  "Mouse-ul tău a făcut azi mai mulți pași decât tine.",
  "Gata, ți-ai câștigat covrigul pe azi.",
  "Te-ai descurcat suspect de bine.",
  "Nici n-a durut, nu?",
  "Știam noi că sub oftatul ăla se ascunde talent.",
  "Zece puncte pentru efort, nouă pentru stil.",
  "Ai făcut-o tu sau ai rugat pe cineva?",
  "Azi ești pe val. Mâine vedem.",
  "Atenție, se poate crea dependență de muncă.",
  "Hai că nu-i așa greu când nu te plângi.",
  "Încă una și poți spune că ai avut o zi plină.",
  "Te-am văzut că ai ezitat. Nu spunem nimănui.",
  "Ai dat click cu hotărâre. Rar, dar frumos.",
  "ERP-ul a fost impresionat. Scurt.",
  "Dacă mai faci una, îți crește și stima de sine.",
  "Bravo, ai folosit ambele mâini?",
  "Și zici că luni nu-ți plac.",
  "Asta se cheamă muncă. Ține minte senzația.",
  "Nu te opri acum, abia te-ai încălzit.",
  "S-a simțit până aici ce mândrie ai.",
  "Ți-a tremurat mâna puțin, dar a ieșit.",
  "Cine ești și unde e omul care ofta ieri la birou?",
  "Un mic pas pentru firmă, un mare efort pentru tine.",
  "Ai muncit. E scris negru pe alb, nu mai poți nega.",
  "Scaunul tău confirmă: nu te-ai ridicat degeaba azi.",
  "Ai mai bifat una. Lista de scuze se scurtează.",
  "Rapid ca gândul. Mă rog, ca gândul de vineri.",
  "Tu și butonul ăsta faceți o echipă bună.",
  "Încă puțin și te cheamă să ții cursuri.",
  "Zi că n-a fost mai simplu decât să te vaiți.",
  "Frumos. Acum la fel, dar și mâine.",
  "Ai terminat înainte să se răcească cafeaua. Record personal.",
  "Nici nu ți-ai dat ochii peste cap. Progres.",
  "Să știi că s-a văzut că te-ai concentrat.",
  "Meriți o pauză. A, erai deja în pauză?",
  "Ai apăsat și a mers. Nu mereu e vina ta.",
  "Pentru cineva care „n-are timp”, te-ai mișcat bine.",
  "Se vede că ai dormit azi-noapte.",
  "Ce energie. Ce-ai mâncat?",
  "Ai făcut treabă. Să nu se afle, că-ți mai dau.",
  "Ușor, că faci și restul de râs.",
  "Azi iei premiul lunii. Luna are o zi.",
  "Ți-a ieșit din prima. Joacă și la loto.",
  "Parcă te și pricepi. Ciudat.",
  "Ai lucrat atât de repede că n-am apucat să te admirăm.",
  "Te rugăm să nu te mai fălești pe hol.",
  "Notăm: se poate, când vrei.",
  "Încă o dovadă că nu stai doar pe chat.",
  "Aplauze. Imaginare, dar sincere.",
  "Dacă așa lucrezi înainte de cafea, nu vrem să te vedem după.",
  "Ai mișcat un deget. Restul corpului mulțumește.",
  "Vezi? Nici nu trebuia să dai restart.",
  "Ai trecut și de asta. Următorul nivel: încă una.",
  "Hai, recunoaște că ți-a plăcut.",
  "A fost cel mai productiv click al tău de azi.",
  "Ți-am pregătit o diplomă. E tot în așteptare.",
  "Lucrat ca la carte. Care carte, nu știm.",
  "Ai bifat-o. Poți respira.",
  "Bine că n-ai amânat-o pe mâine. Ca de obicei.",
  "Fără panică, fără telefon la IT. Te maturizezi.",
  "Te-ai descurcat. Notează data, pentru posteritate.",
  "Mai ai de făcut, dar hai să ne bucurăm o secundă.",
  "Uite ce poți când nu vorbești la telefon.",
  "E oficial: știi să folosești ERP-ul. Nu mai ai scuze.",
  "Te-ai mișcat mai repede decât netul din birou.",
  "Ai făcut-o cu o mână, cu cealaltă țineai cafeaua. Talent.",
  "Destul pentru azi? Glumim, mai e.",
  // 16.12.2026: încă ~4000 de combinații, tachinări fără nume de colegi.
  "Te-a visat clientul azi-noapte: a sunat să comande.",
  "Mașina de ambalat a cerut concediu după ritmul ăsta.",
  "Ai mers mai repede decât se termină cafeaua la birou. Și aia se termină repede.",
  "Imprimanta s-a speriat și a scos foaia din prima.",
  "Raftul ți-a făcut loc din respect.",
  "Dacă mai faci una, îți dăm un scaun cu rotile mai rapide.",
  "Stivuitorul te-a trecut la „persoane de urmărit”.",
  "Telefonul tău e gelos: nu te-a mai văzut de un minut.",
  "Ai muncit atât de repede că ceasul a rămas în urmă.",
  "Curierul te-a salutat de la poartă. Din reflex.",
  "Paletul ăla știa că vii tu și s-a așezat singur.",
  "Asta merită o felie de cozonac. Mică, e încă decembrie.",
  "Hai că nu doare, nu?",
  "Liniștea din jur e de admirație, nu de somn.",
  "ERP-ul a zâmbit puțin. Nu-i spune nimănui.",
  "Dacă ți-ai lua un pic de pauză, nimeni n-ar observa. Dar tu ai observa.",
  "Cafeaua ta s-a răcit de mândrie.",
  "Ai lăsat tastatura cu fum. Nu, e de la ceai.",
  "Pixul din birou a votat pentru tine.",
  "Încă puțin și scriem cântece despre tine. Cu refren despre butoane.",
  "Mai bine ca ieri. Ieri a fost luni, deci era ușor.",
  "Folia stretch s-a întins de bucurie.",
  "Aerul condiționat a lăsat o grămadă de răcoare pentru tine.",
  "Atâta eficiență ar trebui interzisă înainte de prânz.",
  "Ți-a ieșit. Nu întreba cum, mergi mai departe.",
  "Ai mai câștigat un minut de stat la povești. Bine meritat.",
  "Ai trecut prin formular ca prin brânză.",
  "Dacă nu era făcut azi, era făcut tot de tine, mâine.",
  "Calculatorul a scos un oftat de ușurare.",
  "Ai mers atât de repede că n-a apucat să se încarce bara.",
  "De acum, butonul ăsta te recunoaște.",
  "Mai merge o cafea? Merge.",
  "Șeful de tură nu te-a văzut, dar ERP-ul da.",
  "Ai dreptul la o glumă proastă la pauză. Asta era ea.",
  "Nu te opri acum, ești pe val.",
  "Lista de azi tocmai a slăbit cu un rând.",
  "Ai mutat munții. Bine, un formular. Dar greu.",
  "Te-ai prins repede. Mai repede ca Wi-Fi-ul.",
  "Echipa de noapte îți mulțumește în avans.",
  "Încă o bifă și primești titlul de „cel mai bun prieten al ERP-ului”.",
  "Biroul a devenit brusc mai organizat. Coincidență?",
  "Ai rezolvat-o înainte să apuce cineva să întrebe „s-a rezolvat?”.",
  "Ar fi un motiv bun să-ți iei un covrig.",
  "Data viitoare încearcă cu ochii închiși. Glumim, nu încerca.",
  "Așa, pas cu pas, ajungem la vineri.",
  "Ți-ai câștigat dreptul de a alege muzica azi. Pentru cinci minute.",
  "Ai mers atât de repede că sistemul a verificat de două ori că ești om.",
  "Să nu te vadă concurența, că te fură.",
  "Tastatura cere mărire de salariu de când lucrezi pe ea.",
  "Acum că ai făcut asta, restul e floare la ureche.",
  "Mai faci una de-asta și Moș Crăciun te trece pe lista scurtă.",
  "Bradul din birou a mai aprins un beculeț pentru tine.",
  "Mouse-ul ți-a făcut cu ochiul. E mouse cu lumini.",
  "Ai lucrat ca un ceas elvețian. Fabricat la București.",
  "Dacă era sport olimpic, aveam imn.",
  "Liftul ar fi fost mai lent. Și ăla merge.",
  "Ce-ar face firma fără tine? Ar căuta butonul.",
  "Nu-i grabă. Dar tu ai zburat oricum.",
  "Pauza de masă se apropie cu fiecare click ca ăsta.",
  "Gata și asta. Universul e cu un pic mai în ordine.",
  "Hârtiile din birou s-au liniștit.",
  "Ai bătut recordul personal. Care record? Ăsta.",
  "Merită o mică dansare pe scaun. Discretă.",
  "Pe ritmul ăsta, termini lucrul de mâine până la prânz.",
  "Planul halei a pus un steguleț în dreptul tău.",
  "Și când te gândești că era doar dimineață.",
  "Ai făcut-o așa natural că pare ușor. Nu e.",
  "Încă una făcută cum trebuie. Le colecționezi?",
  "Ar trebui să existe aplauze automate. Lucrăm la ele.",
  "Aici ar fi mers o tobă. Bum-țss.",
];
const CATE = [...FEL.map((f) => f.inceput.length), DIVERSE.length].reduce((a, b) => a + b, 0) * POANTE.length;

// Unde nu se glumește deloc.
const FARA = /^\/(login|logout|parola|profil)(\/|$)|\/(vazut|vazute|contor|comuta|citit|citite)$|^\/crm\/comision\/cerere$|^\/api\/|^\/notificari/;
const CAT_DE_DES = 1 / 3;

function prenume(nume) {
  return String(nume || "").trim().split(/\s+/)[0] || "";
}
const dinLista = (lista, r) => lista[Math.min(lista.length - 1, Math.floor(r * lista.length))];

// Vorba pentru o acțiune reușită, sau null.
//   cale — calea POST-ului; location — unde duce redirectul; user — cine a făcut
//   aleator — trei sorți în [0,1) (pentru teste); altfel Math.random
function pentru({ cale, location, user, aleator }) {
  const p = prenume(user && user.nume);
  if (!p) return null;
  const c = String(cale || "").replace(/\/+$/, "") || "/";
  if (FARA.test(c)) return null;
  let loc = String(location || "");
  try { loc = decodeURIComponent(loc); } catch (e) { /* rămâne cum e */ }
  if (/eroare|refuz|N-am |nu s-a|Nu s-a|nu se poate|Nu se poate/.test(loc)) return null;
  const [r1, r2, r3] = aleator || [Math.random(), Math.random(), Math.random()];
  const fel = FEL.find((f) => f.re.test(c));
  if (!(fel && fel.mereu) && r1 >= CAT_DE_DES) return null;
  return dinLista(fel ? fel.inceput : DIVERSE, r2).replace(/\{nume\}/g, p) + " " + dinLista(POANTE, r3 === undefined ? r2 : r3);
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

module.exports = { pentru, peRaspuns, script, antetCookie, prenume, FEL, DIVERSE, POANTE, CATE, COOKIE };
