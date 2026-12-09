"use strict";
// Limba monitorului din hală (Producție → Etape): română sau engleză.
//
// Lucrătorii n-au cont și nu toți citesc românește, așa că paginile cu touch
// au sus, în dreapta, un comutator mare RO / EN. Alegerea stă într-un cookie
// (al calculatorului din hală, nu al omului) și se schimbă dintr-o atingere.
// Se traduc doar textele paginii; denumirile din date (operația, produsul,
// clientul, numele oamenilor) rămân cum sunt scrise în ERP.
//
// Cheia e chiar textul românesc: `t("Preiau etapa")`. Fără traducere, rămâne
// româna — o pagină pe jumătate tradusă e mai bună decât una stricată.
const COOKIE = "et_limba";

const EN = {
  // comutatorul, generale
  "← Toate comenzile": "← All orders",
  "Etape de producție": "Production stages",
  "Etapa": "Stage",
  "etapa": "stage",
  "opțională": "optional",
  "livrare": "delivery",
  "trimisă în producție": "sent to production",
  "Spre depozit": "To warehouse",
  // stările
  "încă nu s-a ajuns la ea": "not reached yet",
  "așteaptă preluarea": "waiting to be started",
  "în lucru": "in progress",
  "închisă parțial": "partly closed",
  "finalizată": "finished",
  "sărită": "skipped",
  "parțial": "partial",
  "schimb de tură": "shift change",
  "lipsă materie primă": "raw material missing",
  // banda de etape
  "preluată": "started",
  "făcut": "made",
  "închisă": "closed",
  "deșeu": "scrap",
  "nu se face la comanda asta": "not done for this order",
  "Fluxul comenzii n-are etape.": "This order's flow has no stages.",
  // legenda
  "albastru: așteaptă preluarea": "blue: waiting to be started",
  "albastru deschis: încă nu s-a ajuns la ea": "light blue: not reached yet",
  "galben: în lucru sau închisă parțial": "yellow: in progress or partly closed",
  "verde: finalizată": "green: finished",
  // monitorul
  "Comenzile trimise în producție, cu etapele lor. Atinge o etapă ca s-o preiei sau s-o închizi.": "Orders sent to production, with their stages. Touch a stage to start it or close it.",
  "așteaptă": "waiting",
  "finalizate": "finished",
  "în ultimele {0} zile": "in the last {0} days",
  "în ultimele 60 de zile": "in the last 60 days",
  "Doar cele recente": "Only the recent ones",
  "Vezi și finalizatele mai vechi": "Show older finished orders too",
  "comanda finalizată": "order finished",
  "Etichetele cutiilor": "Box labels",
  "Scoate spre depozit": "Send to warehouse",
  "Nicio comandă nu e trimisă în producție. Se trimit din pagina comenzii de producție, cu „Trimite în producție”, după ce au fluxul, utilajele etapelor și materia primă alese.":
    "No order is sent to production. Orders are sent from the production order page, with “Trimite în producție”, after the flow, the machines and the raw material are chosen.",
  // pagina etapei: preluare
  "Încă nu s-a ajuns la etapa asta. Întâi se finalizează:": "This stage is not reached yet. First finish:",
  "Făcut până acum:": "Made so far:",
  "O preia cine continuă.": "Whoever continues takes it.",
  "Etapele se preiau de pe contul producției.": "Stages are started from the production account.",
  "Cine lucrează la etapa asta? Atinge-ți numele (pot fi mai mulți):": "Who works on this stage? Touch your name (more than one is OK):",
  "Preiau etapa": "Start this stage",
  "Etapa nu se face la comanda asta — sari peste ea": "This stage is not done for this order — skip it",
  "Nu e niciun lucrător în listă. Numele se scriu în": "No worker in the list. Names are added in",
  // pagina etapei: închidere
  "făcut în turele dinainte:": "made in earlier shifts:",
  "Cum a mers?": "How did it go?",
  "Normal, fără evenimente": "Normal, no problems",
  "Cu evenimente (deșeu etc.)": "With problems (scrap etc.)",
  "Cantitatea făcută": "Quantity made",
  "Cantitate intrată": "Quantity in",
  "Produs rezultat": "Product made",
  "Deșeu rezultat": "Scrap",
  "De ce a rezultat deșeul": "Why was there scrap",
  "Câte cutii au rezultat (pentru etichete)": "How many boxes (for labels)",
  "Cum închizi?": "How do you close?",
  "Etapa e gata": "Stage is finished",
  "Închid parțial, mai e de lucru": "Partly closed, more work to do",
  "De ce se oprește?": "Why does it stop?",
  "Schimb de tură": "Shift change",
  "Lipsă materie primă": "Raw material missing",
  "Ce materie lipsește?": "Which material is missing?",
  "Alta decât cele de mai sus": "Another one, not in the list",
  "Materia care lipsește": "The missing material",
  "Observații (dacă e ceva de spus)": "Notes (if there is something to say)",
  "Închide etapa": "Close stage",
  "Etapa nu se face la comanda asta.": "This stage is not done for this order.",
  "Cine a lucrat la etapa asta": "Who worked on this stage",
  // istoricul
  "Cine": "Who",
  "Preluată": "Started",
  "Închisă": "Closed",
  "Cantități": "Quantities",
  "Deșeu": "Scrap",
  "Cum": "Result",
  "intrat": "in",
  "cutii": "boxes",
  // etichetele cutiilor
  "Câte cutii au rezultat": "How many boxes",
  "Salvează": "Save",
  "Schimbă": "Change",
  "Scrie câte cutii au rezultat, ca să iasă câte o etichetă pentru fiecare.": "Write how many boxes, so each one gets a label.",
  "Tipărește etichetele pentru cele {0} cutii": "Print the labels for the {0} boxes",
  "Se deschide eticheta comenzii, completată din comandă, cu {0} bucăți: verifici și apeși „Tipărește”.": "The order label opens, filled in from the order, with {0} pieces: check it and press “Tipărește”.",
  "Tipărește {0} etichetă (cutiile {1}–{2})": "Print {0} label (boxes {1}–{2})",
  "Tipărește {0} etichete (cutiile {1}–{2})": "Print {0} labels (boxes {1}–{2})",
  "Lotul {0}: {1} din {2} etichete sunt deja tipărite.": "Batch {0}: {1} of {2} labels are already printed.",
  "etichete tipărite": "labels printed",
  "Lotul {0}: {1} etichete pentru {2} cutii.": "Batch {0}: {1} labels for {2} boxes.",
  "Retipărește etichete (din nou sau suplimentar)": "Print labels again (reprint or extra)",
  "Comanda are {0} loturi de etichete; alege-l pe cel de tipărit:": "The order has {0} label batches; choose the one to print:",
  "Lot": "Batch",
  "tipărite": "printed",
  "Scoate spre depozit: scanează cutiile": "Send to warehouse: scan the boxes",
  // scoaterea spre depozit
  "Scanează eticheta fiecărei cutii pe care o scoți: o scanare = o cutie.": "Scan the label of every box you take out: one scan = one box.",
  "Etichetele unui lot au același cod, deci aceeași cutie scanată de două ori se numără de două ori — dacă s-a întâmplat, „Șterge ultima scanare”.":
    "Labels in one batch have the same code, so a box scanned twice is counted twice — if that happened, press “Delete last scan”.",
  "Scanează eticheta cutiei": "Scan the box label",
  "Adaugă": "Add",
  "cutie scanată": "box scanned",
  "cutii scanate": "boxes scanned",
  "de trimis": "to send",
  "Plecate deja în depozit:": "Already sent to warehouse:",
  "Au rezultat {0} cutii în total.": "{0} boxes in total.",
  "Ultimele scanări:": "Last scans:",
  "Șterge ultima scanare": "Delete last scan",
  "cutie": "box",
  "câte {0} într-o cutie": "how many {0} in one box",
  "bucăți": "pieces",
  "Trimite în depozit cele {0} cutii": "Send the {0} boxes to warehouse",
  "Trimite în depozit cele {0} cutie": "Send the {0} box to warehouse",
  "Se deschide o recepție din producție, pe care depozitul o preia la „De alocat pe raft”. Comanda rămâne în producție până e pusă pe „Finalizată”.":
    "A reception from production is opened; the warehouse takes it at “De alocat pe raft”. The order stays in production until it is set to “Finalizată”.",
  "Comanda n-are produs din nomenclator și nici etichete tipărite, deci nu e niciun cod de scanat. Tipărește întâi etichetele cutiilor.":
    "The order has no catalogue product and no printed labels, so there is no code to scan. Print the box labels first.",
  // mesajele de după o acțiune
  "Etapa e preluată. Când termini, o închizi de aici.": "Stage started. When you finish, close it from here.",
  "Comanda e finalizată. Tipărește etichetele cutiilor.": "Order finished. Print the box labels.",
  "Etapa e închisă.": "Stage closed.",
  "Numărul de cutii e salvat.": "Number of boxes saved.",
  "Ultima scanare e ștearsă.": "Last scan deleted.",
  // erorile (lib/etape-lucru.js)
  "Etapele le preia producția.": "Only production can start stages.",
  "Etapele le închide producția.": "Only production can close stages.",
  "Comanda nu e încă trimisă în producție.": "The order is not sent to production yet.",
  "Etapa e deja finalizată.": "This stage is already finished.",
  "Etapa asta se poate prelua abia după ce se finalizează cea dinainte.": "This stage can be started only after the one before it is finished.",
  "Alege-ți numele (unul sau mai multe) înainte de a prelua etapa.": "Touch your name (one or more) before you start the stage.",
  "Numele ales nu mai e în lista de resurse active.": "The chosen name is no longer in the list of active workers.",
  "Etapa tocmai a fost preluată de altcineva.": "Someone else has just started this stage.",
  "Doar o etapă opțională se poate sări.": "Only an optional stage can be skipped.",
  "Etapa nu mai poate fi sărită.": "This stage can no longer be skipped.",
  "Etapa nu e în lucru: întâi se preia.": "This stage is not in progress: start it first.",
  "Scrie cantitatea făcută (un număr).": "Write the quantity made (a number).",
  "La finalizare, cantitatea făcută trebuie să fie mai mare ca zero.": "To finish, the quantity made must be more than zero.",
  "Scrie cantitatea intrată (un număr).": "Write the quantity in (a number).",
  "Scrie cantitatea de produs rezultat (un număr).": "Write the quantity of product made (a number).",
  "Cantitatea de deșeu trebuie să fie un număr.": "The scrap quantity must be a number.",
  "Scrie de ce a rezultat deșeul.": "Write why there was scrap.",
  "La închiderea parțială alege motivul: schimb de tură sau lipsă materie primă.": "For a partial close choose the reason: shift change or raw material missing.",
  "Alege ce materie primă lipsește.": "Choose which raw material is missing.",
  "Numărul de cutii trebuie să fie un număr întreg.": "The number of boxes must be a whole number.",
  "Tura a fost închisă între timp de altcineva.": "Someone else has closed this shift in the meantime.",
  "Numărul de cutii îl scrie producția.": "Only production can write the number of boxes.",
  "Scrie câte cutii au rezultat (un număr întreg).": "Write how many boxes (a whole number).",
  "Cutiile le scanează producția sau depozitul.": "Only production or the warehouse can scan boxes.",
  "Scanează eticheta unei cutii.": "Scan a box label.",
  "Nu e nicio scanare de șters.": "There is no scan to delete.",
  "În depozit trimite producția sau depozitul.": "Only production or the warehouse can send to the warehouse.",
  "Nu e nicio cutie scanată de trimis.": "There is no scanned box to send.",
};

// Mesajele cu nume sau numere în ele: se recunosc după formă.
const EN_FORME = [
  [/^Etapa e deja în lucru la (.+)\.$/, (m) => `This stage is already in progress: ${m[1] === "altcineva" ? "someone else" : m[1]}.`],
  [/^„(.+)” nu e pe etichetele comenzii (.+)\. Cutia e de la altă comandă\?$/, (m) => `“${m[1]}” is not on the labels of order ${m[2]}. Is the box from another order?`],
  [/^Scrie câte (.+?) sunt într-o cutie(?: de (.+))?\.$/, (m) => `Write how many ${m[1] === "bucăți" ? "pieces" : m[1]} are in one box${m[2] ? " of " + m[2] : ""}.`],
  [/^(\d+) (?:cutie a plecat|cutii au plecat) în depozit\.\s*(.*)$/, (m) => `${m[1]} ${m[1] === "1" ? "box" : "boxes"} sent to warehouse. ${m[2]}`.trim()],
];

const LIMBI = ["ro", "en"];
const pune = (text, args) => String(text).replace(/\{(\d)\}/g, (tot, i) => (args[Number(i)] === undefined ? tot : String(args[Number(i)])));

// Limba aleasă pe calculatorul ăsta (cookie); fără alegere, româna.
function limbaDin(req) {
  const antet = String((req && req.headers && req.headers.cookie) || "");
  const m = antet.match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([a-z]{2})(?:;|$)"));
  return m && LIMBI.includes(m[1]) ? m[1] : "ro";
}

// t("text românesc", ...valori) → textul în limba cerută, cu {0}, {1} înlocuite.
function traducator(limba) {
  const en = limba === "en";
  const t = (text, ...args) => pune(en && Object.prototype.hasOwnProperty.call(EN, text) ? EN[text] : text, args);
  t.limba = en ? "en" : "ro";
  // Un mesaj venit gata scris (eroarea sau confirmarea din adresă).
  t.mesaj = (text) => {
    const s = String(text || "");
    if (!en) return s;
    if (Object.prototype.hasOwnProperty.call(EN, s)) return EN[s];
    for (const [forma, scrie] of EN_FORME) {
      const m = s.match(forma);
      if (m) return scrie(m);
    }
    return s;
  };
  return t;
}

// Comutatorul: două butoane mari, de atins, puse în dreapta rândului de sus.
function comutator(limba) {
  const buton = (cod, steag, nume) =>
    `<button type="button" data-limba="${cod}" class="${limba === cod ? "activ" : ""}" aria-pressed="${limba === cod}" lang="${cod}"><b>${steag}</b> ${nume}</button>`;
  return `<style>
    .et-limba { margin-left:auto; display:inline-flex; border:3px solid #10233f; border-radius:14px; overflow:hidden; flex:none; background:#fff; }
    .et-limba button { font:inherit; font-size:22px; font-weight:700; padding:14px 26px; min-height:64px; min-width:150px; border:0; background:#fff; color:#10233f; cursor:pointer; }
    .et-limba button + button { border-left:3px solid #10233f; }
    .et-limba button b { font-weight:800; opacity:.6; margin-right:6px; }
    .et-limba button.activ { background:#10233f; color:#fff; }
    .et-limba button.activ b { opacity:1; }
    .et-sus { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:14px; }
  </style>
  <div class="et-limba" data-et-limba="${limba}" role="group" aria-label="Limba / Language">
    ${buton("ro", "RO", "Română")}${buton("en", "EN", "English")}
  </div>
  <script>
    (function () {
      var c = document.querySelector("[data-et-limba]");
      if (!c) return;
      c.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-limba]");
        if (!b || b.classList.contains("activ")) return;
        document.cookie = "${COOKIE}=" + b.dataset.limba + "; path=/; max-age=31536000; SameSite=Lax";
        location.reload();
      });
    })();
  </script>`;
}

module.exports = { COOKIE, EN, limbaDin, traducator, comutator };
