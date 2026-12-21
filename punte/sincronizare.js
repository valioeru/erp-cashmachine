// Sincronizarea zilnică din SmartBill — facturi noi, încasări, producție și costuri.
//
// Se rulează într-o filă deschisă pe cloud.smartbill.ro, logată. Nu cere
// parole și nu ține minte nimic: citește rapoartele pe care le vede omul
// logat și trimite rândurile în ERP, la /api/ingest, unde stau în așteptare
// până le aprobă administratorul din /import/punte.
//
// De ce iframe-uri și nu cereri directe: unele rapoarte din SmartBill își
// consumă token-ul CSRF la prima folosire, deci o cerere refăcută de noi e
// respinsă. Singurul mod sigur e să lăsăm pagina raportului să-și facă
// singură cererea, iar noi doar îi rescriem perioada înainte să plece.
//
// CE S-A STRICAT ȘI CUM S-A REPARAT (24.10.2026)
//
// Din 23.09 sincronizarea de noapte cădea în fiecare zi cu „Raportul
// /raport/facturi/ n-a răspuns în timp util." Nu SmartBill era de vină:
// verificat pe viu, adresa se potrivea cu tiparul, iar raportul răspundea în
// sub 9 secunde cu 38 KB. Ce nu mergea era declanșarea.
//
// Vechiul mers era: încarcă iframe-ul complet → pune petecul pe XHR →
// cheamă fnDraw() ca să ceară din nou datele. Pasul trei e cel care pica.
// `reincarca()` se declara mulțumit de îndată ce exista `$(tabel).dataTable`
// — adică de îndată ce pluginul DataTables era încărcat, nu de îndată ce
// TABELUL era pornit ca DataTable cu sursă pe server. Chemat prea devreme,
// `$(t).dataTable()` nu redesenează tabelul existent, ci pornește unul nou,
// local, fără sAjaxSource. fnDraw() al lui redesenează în pagină și nu cere
// nimic de la server. Nicio cerere, niciun răspuns, 45 de secunde de
// așteptare și eroarea de mai sus — care arăta spre SmartBill, deși vina era
// la noi.
//
// Mersul nou nu mai are nevoie de pasul trei deloc. Petecul se pune DEVREME,
// cât documentul din iframe e încă la `readyState: "loading"`, deci înainte
// ca pagina să-și facă singură prima cerere. Cererea aia, a ei, primește
// perioada noastră înainte să plece, iar răspunsul ei e răspunsul nostru. Nu
// mai declanșăm nimic: lăsăm pagina să facă ce ar fi făcut oricum.
// Măsurat pe /raport/facturi/: petec pus la 723 ms, răspuns complet la 4,6 s.
//
// fnDraw a rămas ca plasă de siguranță, pentru cazul în care o pagină nu
// cere nimic de la sine — dar acum se cheamă doar după ce tabelul chiar e un
// DataTable cu sursă pe server, și doar dacă n-a plecat nicio cerere.
//
// Cum se folosește:
//   fetch("https://erp-cashmachine-app.onrender.com/punte/sincronizare.js").then(r=>r.text()).then(eval)
//   await window.__sync.tot(14)      // ultimele 14 zile
//   window.__sync.stare()

(function () {
  "use strict";

  const ERP = "https://erp-cashmachine-app.onrender.com";
  const S = (window.__sync = window.__sync || {});
  S.jurnal = [];

  const log = (mesaj, date) => {
    const linie = { la: new Date().toISOString().slice(11, 19), mesaj, ...(date || {}) };
    S.jurnal.push(linie);
    console.log("[sync]", mesaj, date || "");
    return linie;
  };

  const doarZi = (d) => {
    const p = String(d || "").trim().split("/");
    return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : String(d || "").slice(0, 10);
  };
  const ddmmyyyy = (dt) =>
    `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
  const acumMinus = (zile) => ddmmyyyy(new Date(Date.now() - zile * 86400000));
  const aziText = () => ddmmyyyy(new Date());

  // Firma pe care e logată sesiunea. Contează: ERP-ul ține facturile pe firmă,
  // iar dacă cineva comută compania în SmartBill vrem să se vadă în lot, nu să
  // aterizeze marfa pe firma greșită.
  //
  // CE S-A STRICAT ȘI CUM (descoperit 27.10.2026)
  //
  // Funcția căuta numele firmei cu o expresie regulată peste TOT textul
  // paginii și lua prima potrivire. Pe raportul de facturi, printre clienți
  // stă și „WAREHOUSE ALL SRL” — o firmă din grup, care e în același timp
  // client al Cash Machine. Când potrivirea aia venea prima, lotul întreg
  // pleca spre ERP cu firma emitentă greșită.
  //
  // Asta nu rămânea o greșeală de etichetă. În ERP cheia de dedublare e
  // SERIE|NUMĂR|FIRMĂ (vezi lib/documente.js): cu altă firmă în cheie,
  // aceleași facturi nu se mai recunoșteau ca fiind deja în bază și intrau a
  // doua oară. Patru facturi din 20.10 — CSHM3322, 3323, 3324, 3325 — s-au
  // dublat exact așa: 81.757,76 lei de vânzări care nu existau, și care nu
  // se vedeau nicăieri ca eroare, fiindcă puntea raporta cinstit „create”.
  //
  // Acum se citește din elementul care chiar ține firma sesiunii, din antetul
  // SmartBill. Expresia regulată a rămas ca plasă de siguranță, dar caută
  // numai în antet, niciodată în tabel — un nume de client nu mai poate trece
  // drept firma noastră. Dacă nu se găsește nimic, întoarce gol: ERP-ul pune
  // atunci firma implicită, ceea ce e tot ce era și înainte de potrivirea
  // greșită.
  // Numele firmei, plus forma juridică dacă e scrisă după el. Vechea formă
  // era „CASH MACHINE[^\n]{0,12}" — adică „numele și încă până la 12
  // caractere, orice ar fi ele". Pe un antet unde după nume urmează
  // „Deconectare", ieșea „WAREHOUSE ALL SRL D", care nu se potrivește cu
  // nimic din tabela de firme a ERP-ului și cade tăcut pe firma implicită.
  // Acum se cere explicit forma juridică, sau nimic.
  const NUME_FIRME = /(CASH MACHINE|WAREHOUSE ALL|MARINE BRANDING|YACHTMAG|SET ?SAIL)(\s+S\.?\s*R\.?\s*L\.?|\s+S\.?\s*A\.?)?/i;
  S.firmaDin = function (doc) {
    const d = doc || document;
    const e = d.querySelector(".details-company");
    const dinAntet = e ? String(e.innerText || e.textContent || "").replace(/\s+/g, " ").trim() : "";
    if (dinAntet) return dinAntet;
    const cap = d.querySelector("header, .navbar, .topbar, #header");
    const t = cap ? cap.innerText || cap.textContent || "" : "";
    const m = String(t).match(NUME_FIRME);
    return m ? m[0].replace(/\s+/g, " ").trim() : "";
  };
  S.firma = function () {
    return S.firmaDin(document);
  };

  function asteapta(conditie, mesajEroare, maxMs) {
    return new Promise((res, rej) => {
      const t0 = Date.now();
      (function bate() {
        let v = null;
        try {
          v = conditie();
        } catch (e) {
          v = null;
        }
        if (v) return res(v);
        if (Date.now() - t0 > (maxMs || 25000)) return rej(new Error(mesajEroare));
        setTimeout(bate, 250);
      })();
    });
  }

  // Deschide raportul într-un iframe ascuns, îi rescrie perioada în prima lui
  // cerere și îi întoarce răspunsul JSON. `declanseaza` a rămas ca plasă de
  // siguranță: se folosește doar dacă pagina n-a cerut nimic de la sine.
  async function raport(cale, potrivesteUrl, filtru, declanseaza) {
    const dorm = (ms) => new Promise((r) => setTimeout(r, ms));
    const cadru = document.createElement("iframe");
    cadru.style.cssText = "position:fixed;left:-9999px;top:0;width:1200px;height:800px;opacity:0";
    cadru.src = cale;
    document.body.appendChild(cadru);

    // Ce s-a întâmplat, pas cu pas. Dacă pică, mesajul de eroare spune exact
    // unde s-a oprit — nu mai arătăm cu degetul spre SmartBill pentru o
    // greșeală de-a noastră, cum s-a întâmplat o lună întreagă.
    const urma = { petecLaMs: null, readyStateLaPetec: null, cereri: 0, incarcat: false, redesenat: false };
    let raspuns = null;
    let pus = false;
    const t0 = Date.now();

    const pune = () => {
      if (pus) return;
      const w = cadru.contentWindow;
      const d = cadru.contentDocument;
      // `about:blank` e documentul de dinainte de navigare: dacă punem
      // petecul pe el, se pierde când sosește documentul adevărat.
      if (!w || !d || !d.URL || d.URL.indexOf("about:blank") !== -1 || !w.XMLHttpRequest) return;
      const oo = w.XMLHttpRequest.prototype.open;
      const os = w.XMLHttpRequest.prototype.send;
      w.XMLHttpRequest.prototype.open = function (m, u) {
        // unele rapoarte cer o cale relativă ("ajax/"), altele una absolută;
        // o aducem la aceeași formă, altfel filtrul nu recunoaște cererea
        try {
          this.__u = new URL(u, w.location.href).pathname;
        } catch (e) {
          this.__u = String(u || "");
        }
        return oo.apply(this, arguments);
      };
      w.XMLHttpRequest.prototype.send = function (b) {
        if (potrivesteUrl.test(String(this.__u || ""))) {
          urma.cereri++;
          try {
            const p = new URLSearchParams(b);
            // Filtrul poate fi și o funcție, pentru rapoartele care țin tot
            // filtrul într-un singur JSON (sSearch) din care schimbăm doar
            // câteva chei, nu tot.
            if (typeof filtru === "function") filtru(p);
            else for (const [k, v] of Object.entries(filtru)) p.set(k, v);
            b = p.toString();
          } catch (e) {
            /* raport cu alt format de corp: îl lăsăm cum e */
          }
          this.addEventListener("load", function () {
            raspuns = this.responseText;
          });
        }
        return os.call(this, b);
      };
      pus = true;
      urma.petecLaMs = Date.now() - t0;
      urma.readyStateLaPetec = d.readyState;
    };

    try {
      // Pasul 1: prindem documentul cât e încă în „loading" și punem petecul
      // înainte să plece prima cerere a paginii.
      while (Date.now() - t0 < 30000 && !pus) {
        try {
          pune();
        } catch (e) {
          /* documentul încă nu e al nostru: mai încercăm */
        }
        if (!pus) await dorm(20);
      }
      if (!pus) throw new Error(`Raportul ${cale} nu s-a încărcat deloc în 30 s.`);

      // Pasul 2: așteptăm răspunsul cererii pe care și-o face singură pagina.
      while (Date.now() - t0 < 45000 && !raspuns) {
        if (cadru.contentDocument && cadru.contentDocument.readyState === "complete") urma.incarcat = true;
        await dorm(100);
      }

      // Pasul 3, doar dacă n-a plecat nicio cerere: împingem noi tabelul.
      // Condiția e mai strictă decât înainte — `declanseaza` întoarce ceva
      // numai când tabelul chiar e pornit cu sursă pe server.
      if (!raspuns && !urma.cereri) {
        let actiune = null;
        try {
          actiune = declanseaza(cadru.contentDocument, cadru.contentWindow);
        } catch (e) {
          actiune = null;
        }
        if (actiune) {
          urma.redesenat = true;
          if (typeof actiune === "function") actiune();
          else actiune.click();
          const t1 = Date.now();
          while (Date.now() - t1 < 45000 && !raspuns) await dorm(100);
        }
      }

      if (!raspuns) {
        throw new Error(
          `Raportul ${cale} n-a răspuns în timp util. ` +
            `Petec pus la ${urma.petecLaMs} ms (readyState ${urma.readyStateLaPetec}), ` +
            `pagina ${urma.incarcat ? "s-a încărcat" : "NU s-a încărcat complet"}, ` +
            `${urma.cereri} cereri potrivite, redesenare ${urma.redesenat ? "încercată" : "nu a fost nevoie"}.`
        );
      }
      log(`${cale}: cules`, { ms: Date.now() - t0, cereri: urma.cereri, petecLaMs: urma.petecLaMs });
      // Titlurile coloanelor, din tabelul pornit (și cele ascunse, aliniate cu
      // aaData) — pentru rapoartele pe care ERP-ul le citește după antet.
      let antet = null;
      try {
        const w = cadru.contentWindow;
        const toate = (w.jQuery && w.jQuery.fn && w.jQuery.fn.dataTableSettings) || [];
        const s = toate.find((x) => x && x.sAjaxSource && x.aoColumns) || null;
        if (s) antet = s.aoColumns.map((c) => String(c.sTitle || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
      } catch (e) {
        antet = null;
      }
      const j = JSON.parse(raspuns);
      if (antet && j && typeof j === "object") Object.defineProperty(j, "__antet", { value: antet, enumerable: false });
      return j;
    } finally {
      cadru.remove();
    }
  }

  async function trimite(tip, randuri, sursa) {
    if (!randuri.length) return log(`${tip}: nimic de trimis`, { randuri: 0 });
    const r = await fetch(ERP + "/api/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tip, sursa, randuri }),
    });
    const t = await r.text();
    let lot = null;
    try {
      lot = JSON.parse(t).lot;
    } catch (e) {
      /* răspuns neașteptat: îl punem în jurnal ca text */
    }
    return log(`${tip}: trimis`, { randuri: randuri.length, lot, raspuns: lot ? undefined : t.slice(0, 200) });
  }

  // Cum îi cerem raportului să se reîncarce, dacă ajungem până acolo.
  //
  // AICI A FOST GREȘEALA care a oprit sincronizarea o lună. Verificarea era
  // `typeof $(t).dataTable === "function"` — adevărată de îndată ce pluginul
  // DataTables e încărcat, chiar dacă TABELUL n-a fost încă pornit. Pe un
  // tabel nepornit, `$(t).dataTable()` nu redesenează nimic: pornește un
  // DataTable nou, local, fără sAjaxSource. fnDraw() al lui nu cere nimic de
  // la server, deci nu venea niciun răspuns și cădea cu „n-a răspuns în timp
  // util", arătând spre SmartBill.
  //
  // Acum căutăm tabelul în `$.fn.dataTableSettings` — lista tabelelor chiar
  // pornite — și cerem redesenarea doar dacă are sursă pe server. Altfel
  // întoarcem null, iar `raport()` spune limpede că n-a găsit ce să apese.
  const dtPornit = (win, t) => {
    const $ = win.jQuery;
    if (!$ || !t) return null;
    const toate = ($.fn && $.fn.dataTableSettings) || [];
    for (const s of toate) if (s && s.nTable === t && s.sAjaxSource) return s;
    return null;
  };
  const reincarca = (idTabel, text) => (doc, win) => {
    try {
      const t = idTabel ? doc.getElementById(idTabel) : null;
      if (dtPornit(win, t)) return () => win.jQuery(t).dataTable().fnDraw();
    } catch (e) {
      /* pagina n-are jQuery: mergem pe buton */
    }
    return (
      doc.querySelector("#change_iDisplayLength") ||
      [...doc.querySelectorAll("a,button")].find((e) => (e.innerText || "").trim() === (text || "Aplica")) ||
      null
    );
  };

  // ---- facturi emise ------------------------------------------------------
  //
  // STAREA DE ÎNCASARE (17.11.2026). Vali, cu poza restanțelor din ERP:
  // „Primele 2 facturi sunt încasate în SmartBill." Erau CSHMUPA0043 și
  // CSHMUPA0042, stornate pe 31.08 cu CSHM3168 și CSHM3169. SmartBill le ține
  // pe toate patru drept stinse, dar o stornare nu e o încasare, deci nu apare
  // în raportul de încasări — singurul loc din care ERP-ul afla că o factură
  // s-a închis. Raportul de facturi o spune însă pe fiecare rând: coloana
  // Status e un JSON cu `is_paid` — „y" (încasată, ori stinsă prin stornare
  // sau compensare), „p" (parțial), „n". De acum pleacă și ea spre ERP.
  //
  // O factură se poate stinge la luni după ce a fost emisă, deci nu ajunge să
  // citim ultimele trei zile. Raportul se cere pe STARE_ZILE în urmă (200 de
  // zile au fost 658 de rânduri, în 3 secunde), dar spre ERP pleacă doar:
  //   • facturile din fereastra cerută (`zile`), ca până acum;
  //   • dintre cele mai vechi, cele a căror stare s-a schimbat de la ultima
  //     trimitere reușită. Ce s-a trimis se ține minte în localStorage-ul
  //     paginii SmartBill, pe firmă. Prima rulare — sau una de după golirea
  //     lui — le trimite pe toate: e și recuperarea.
  // `{ complet: true }` le trimite pe toate, orice s-ar ști: așa face rularea
  // de seară (S.tot), ca o trimitere pierdută pe drum să se repare singură
  // până a doua zi.
  const STARE_ZILE = 400;
  const isoMinus = (zile) => new Date(Date.now() - zile * 86400000).toISOString().slice(0, 10);

  // Starea de încasare din coloana Status: „y", „p", „n" sau gol (necitită).
  S.stareIncasare = function (celula) {
    let o = celula;
    if (typeof celula === "string") {
      try {
        o = JSON.parse(celula);
      } catch (e) {
        o = null;
      }
    }
    const v = String((o && o.is_paid) || "").trim().toLowerCase();
    return v === "y" || v === "p" || v === "n" ? v : "";
  };

  // Rândul din raport, cum pleacă spre ERP.
  S.randFactura = function (r, firma) {
    return {
      document: String(r[2] || "").trim(),
      client: r[3],
      data: doarZi(r[4]),
      scadenta: doarZi(r[5]),
      net: r[6],
      tva: r[7],
      total: r[8],
      moneda: r[9],
      status: String(r[13]) === "True" ? "anulata" : String(r[14]) === "True" ? "ciorna" : "emisa",
      incasata: S.stareIncasare(r[11]),
      firma,
    };
  };

  // Starea unei facturi într-o literă: ce se ține minte și ce se compară.
  S.semnFactura = (x) => (x.status === "anulata" ? "a" : x.status === "ciorna" ? "c" : x.incasata || "-");

  // Ce pleacă spre ERP din tot ce s-a citit. `prag` = prima zi a ferestrei
  // cerute (AAAA-LL-ZZ); `stiut` = { document: semn } de la ultima trimitere
  // reușită. Întoarce și starea de ținut minte după o trimitere reușită.
  S.alegeFacturi = function (toate, prag, stiut, complet) {
    const s = stiut || {};
    const noi = [];
    const vechi = [];
    const stare = {};
    for (const x of toate) {
      if (!x.document) continue;
      const semn = S.semnFactura(x);
      stare[x.document] = semn;
      if (String(x.data || "") >= prag) noi.push(x);
      else if (complet || s[x.document] !== semn) vechi.push(x);
    }
    return { randuri: noi.concat(vechi), noi: noi.length, vechi: vechi.length, stare };
  };

  const cheieStare = (firma) => "erp-sync-stare-facturi:" + String(firma || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const stareStiuta = (firma) => {
    try {
      return JSON.parse(window.localStorage.getItem(cheieStare(firma)) || "{}") || {};
    } catch (e) {
      return {};
    }
  };

  S.facturi = async function (zile, opt) {
    const o = opt || {};
    const inUrma = Math.max(Number(zile) || 0, Number(o.stareZile) || STARE_ZILE);
    const j = await raport(
      "/raport/facturi/",
      /\/raport\/facturi\/ajax/,
      { sSearch: JSON.stringify({ from: acumMinus(inUrma), to: aziText(), currency: "0" }), iDisplayStart: "0", iDisplayLength: "5000" },
      reincarca("invoices_datatable")
    );
    const firma = S.firma();
    const toate = (j.aaData || []).map((r) => S.randFactura(r, firma));
    const ales = S.alegeFacturi(toate, isoMinus(Number(zile) || 0), stareStiuta(firma), Boolean(o.complet));
    const linie = await trimite(
      "facturi",
      ales.randuri,
      `sincronizare ${firma} — facturi ${zile} zile` + (ales.vechi ? `, plus ${ales.vechi} mai vechi cu starea de încasare` : "")
    );
    // Starea se ține minte doar când lotul chiar a ajuns în ERP (sau n-a fost
    // nimic de trimis): altfel schimbarea s-ar pierde fără urmă.
    if (!ales.randuri.length || (linie && linie.lot)) {
      try {
        window.localStorage.setItem(cheieStare(firma), JSON.stringify(ales.stare));
      } catch (e) {
        /* fără localStorage: data viitoare pleacă din nou toate — nimic pierdut */
      }
    }
    log("facturi: citite", { citite: toate.length, din_fereastra: ales.noi, mai_vechi_cu_starea_schimbata: ales.vechi });
    // Indexul de încărcare SPV al facturilor din ultimele INDEX_ZILE zile (Vali, 21.12.2026). O cădere aici nu
    // strică facturile: rămâne scrisă în jurnal și se reia la rularea următoare.
    try {
      await S.indexSpv(j.aaData || [], firma);
    } catch (e) {
      log("index SPV: EȘUAT", { motiv: String((e && e.message) || e).slice(0, 200) });
    }
    // Odată cu facturile pleacă și numerele curente ale seriilor de proforme și
    // avize — așa le prinde fiecare rulare de 30 de minute, fără alt pas. Doar
    // pe Cash Machine: seriile ERP-ului sunt ale ei. O cădere aici nu strică
    // facturile: rămâne scrisă în jurnal.
    if (/CASH\s*MACHINE/i.test(String(firma || ""))) {
      try {
        await S.serii();
      } catch (e) {
        log("serii: EȘUAT", { motiv: String((e && e.message) || e).slice(0, 200) });
      }
    }
    return ales.randuri.length;
  };

  // ---- indexul de încărcare SPV (e-Factura) ----------------------------------
  //
  // Vali, 21.12.2026: „când transmitem facturile din ERP în Conta trebuie și indexul de încărcare SPV, pe care
  // îl găsești în SmartBill Facturare". Indexul nu e în raportul de facturi; e pe documentul fiecărei facturi
  // („Index incarcare SPV 7225348399, din data de 17/12/2026"), care se citește cu un GET simplu. Doar se citește.
  // Ce s-a aflat se ține minte în localStorage, pe firmă, ca o factură să fie deschisă o singură dată; cele încă
  // fără index (nevalidate în SPV) se mai încearcă o dată pe zi, cât sunt mai noi de INDEX_ZILE zile.
  const INDEX_ZILE = 30;
  const INDEX_PE_RULARE = 40;
  S.idFactura = (r) => (String(JSON.stringify(r) || "").match(/\/raport\/factura\/(\d+)\//) || String((r && r[0]) || "").match(/check_(\d+)/) || [])[1] || "";
  S.indexDin = (html) => (String(html || "").replace(/<[^>]+>/g, " ").match(/Index\s+incarcare\s+SPV\s*:?\s*(\d{6,15})/i) || [])[1] || "";
  S.indexSpv = async function (brute, firma) {
    const cheie = "erp-sync-index-spv:" + String(firma || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    let stiut = {};
    try {
      stiut = JSON.parse(window.localStorage.getItem(cheie) || "{}") || {};
    } catch (e) {
      stiut = {};
    }
    const azi = isoMinus(0);
    const prag = isoMinus(INDEX_ZILE);
    const deCitit = [];
    for (const r of brute) {
      const x = S.randFactura(r, firma);
      if (!x.document || x.status !== "emisa" || String(x.data || "") < prag) continue;
      const s = stiut[x.document];
      if (s && s !== "-" + azi && !/^-/.test(s)) continue; // index știut și trimis
      if (s === "-" + azi) continue; // încercat azi, încă fără index
      const id = S.idFactura(r);
      if (id) deCitit.push({ document: x.document, id, data: String(x.data || "") });
    }
    deCitit.sort((a, b) => (a.data < b.data ? 1 : -1));
    const randuri = [];
    for (const d of deCitit.slice(0, INDEX_PE_RULARE)) {
      try {
        const h = await (await fetch("/documente/factura/" + d.id + "/", { credentials: "same-origin" })).text();
        const idx = S.indexDin(h);
        if (idx) randuri.push({ document: d.document, index: idx, firma });
        else stiut[d.document] = "-" + azi;
      } catch (e) {
        /* se reia la rularea următoare */
      }
    }
    let raspuns = null;
    if (randuri.length) {
      const r = await fetch(ERP + "/api/ingest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tip: "index_spv", firma, randuri }) });
      try {
        raspuns = JSON.parse(await r.text());
      } catch (e) {
        raspuns = null;
      }
      if (raspuns && raspuns.ok) {
        const negasite = new Set((raspuns.negasite || []).map((n) => String(n).toUpperCase().replace(/[^A-Z0-9]/g, "")));
        for (const x of randuri) if (!negasite.has(String(x.document).toUpperCase().replace(/[^A-Z0-9]/g, ""))) stiut[x.document] = x.index;
      }
    }
    try {
      window.localStorage.setItem(cheie, JSON.stringify(stiut));
    } catch (e) {
      /* fără localStorage: data viitoare se citesc din nou — nimic pierdut */
    }
    log("index SPV: citite", { de_citit: deCitit.length, cu_index: randuri.length, scrise: raspuns ? raspuns.scrise : 0, la_fel: raspuns ? raspuns.la_fel : 0, negasite: raspuns ? (raspuns.negasite || []).length : 0, diferite: raspuns ? (raspuns.diferite || []).length : 0 });
    return randuri.length;
  };

  // ---- numerele curente ale seriilor (proforme, avize) ---------------------
  //
  // Vali, 18.11.2026: proformele și avizele se emit o vreme și din SmartBill,
  // și din ERP, pe aceeași serie. ERP-ul trebuie să sară peste ce s-a emis
  // aici. Pagina Configurare → Serii arată „Număr curent" — următorul număr —
  // pentru fiecare serie; tabelul se umple din JavaScript, deci se citește
  // dintr-un cadru ascuns, după ce s-a desenat. Doar se citește.
  S.seriiDin = function (doc) {
    const out = [];
    for (const tr of doc.querySelectorAll("table tr")) {
      const c = [...tr.querySelectorAll("td")].map((x) => String(x.innerText || x.textContent || "").replace(/\s+/g, " ").trim());
      if (c.length < 5) continue;
      if (!/^(Proforma|Proformă|Aviz)$/i.test(c[0])) continue;
      if (!c[2] || !/^\d+$/.test(c[4])) continue;
      out.push({ tip: c[0], serie: c[2], urmator: c[4] });
    }
    return out;
  };

  S.serii = async function () {
    const cadru = document.createElement("iframe");
    cadru.style.cssText = "position:fixed;left:-9999px;top:0;width:1200px;height:800px;border:0";
    cadru.src = "/core/configurare/serii/";
    document.body.appendChild(cadru);
    try {
      const citit = await asteapta(
        () => {
          let d = null;
          try {
            d = cadru.contentDocument;
          } catch (e) {
            d = null;
          }
          const r = d ? S.seriiDin(d) : [];
          // Firma se citește din pagina de serii însăși, nu din fila de față:
          // dacă cineva a schimbat firma în SmartBill, fila veche încă arată
          // firma dinainte, iar seriile citite sunt ale celei noi (18.11.2026:
          // fila arăta CASH MACHINE, seriile erau ale altei firme).
          return r.length ? { randuri: r, firma: S.firmaDin(d) } : null;
        },
        "Configurare → Serii n-a arătat seriile de proforme și avize în timp util.",
        20000
      );
      const randuri = citit.randuri;
      if (!/CASH\s*MACHINE/i.test(String(citit.firma || ""))) {
        log("serii: netrimise, SmartBill e pe altă firmă", { firma: String(citit.firma || "necunoscută").slice(0, 60) });
        return 0;
      }
      const r = await fetch(ERP + "/api/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tip: "serii", sursa: `sincronizare ${citit.firma} — serii`, randuri }),
      });
      const t = await r.text();
      let j = null;
      try {
        j = JSON.parse(t);
      } catch (e) {
        j = null;
      }
      log("serii: trimise", { serii: randuri.map((x) => `${x.tip} ${x.serie} ${x.urmator}`).join(", "), urcate: j && j.urcate, raspuns: j && j.ok ? undefined : t.slice(0, 200) });
      return randuri.length;
    } finally {
      cadru.remove();
    }
  };

  // ---- încasări -----------------------------------------------------------
  S.incasari = async function (zile) {
    const j = await raport(
      "/raport/incasari/",
      /\/raport\/incasari\/ajax/,
      { sSearch: JSON.stringify({ from: acumMinus(zile), to: aziText(), currency: "0" }), iDisplayStart: "0", iDisplayLength: "5000" },
      reincarca("payments_datatable")
    );
    const firma = S.firma();
    const randuri = [];
    for (const r of j.aaData || []) {
      const anulata = String(r[11]) === "True";
      if (anulata) continue;
      const facturi = Array.isArray(r[4])
        ? r[4].map((f) => `${f.document_series_name || ""}${f.document_number || ""}`).filter(Boolean)
        : String(r[4] || "").split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!facturi.length) continue;
      randuri.push({ factura: facturi.join(", "), data: doarZi(r[5]), suma: r[6], moneda: r[7], metoda: r[1], client: r[3] });
    }
    await trimite("incasari", randuri, `sincronizare ${firma} — încasări ${zile} zile`);
    return randuri.length;
  };

  // ---- facturi de la furnizori ---------------------------------------------
  // Raportul „Documente furnizori" (/achizitii/raport/documente_furnizori/).
  // Pagina își cere datele singură, prin POST la …/v2/ajax/, cu tot filtrul
  // într-un JSON (sSearch: from/to „zz/ll/aaaa", documentType, page,
  // resultsPerPage) și răspunde cu `documents` + `totalCount`. Din filtrul
  // paginii schimbăm doar perioada, felurile de document (doar facturile și
  // bonurile fiscale — proforma, avizul, carnetul nu sunt facturi) și pagina.
  //
  // ERP-ul citește rândurile după antet, ca pe Excelul din /import, deci aici
  // doar se pun câmpurile într-un tabel cu antetul de mai jos. `{ uscat: true }`
  // arată primele rânduri și cât s-a sărit, fără să trimită nimic.
  const ANTET_FURNIZORI = ["Furnizor", "CIF", "Document", "Data", "Scadenta", "Valoare fara TVA", "TVA", "Total", "Moneda", "Total RON", "Status"];
  S.furnizori = async function (zile, o) {
    // acumMinus/aziText dau deja „zz/ll/aaaa", exact ce cere raportul.
    const de = acumMinus(zile), pana = aziText();
    const firma = S.firma();
    const docs = [];
    let total = null;
    for (let pagina = 1; pagina <= 40; pagina++) {
      const j = await raport(
        "/achizitii/raport/documente_furnizori/",
        /\/achizitii\/raport\/documente_furnizori\/v2\/ajax/,
        (p) => {
          let f = {};
          try { f = JSON.parse(p.get("sSearch") || "{}"); } catch (e) { f = {}; }
          Object.assign(f, { from: de, to: pana, documentType: "Factura,Bon fiscal", page: pagina, resultsPerPage: 500 });
          p.set("sSearch", JSON.stringify(f));
        },
        reincarca(null)
      );
      const ale = Array.isArray(j.documents) ? j.documents : [];
      total = Number(j.totalCount) || 0;
      docs.push(...ale);
      if (!ale.length || docs.length >= total) break;
    }
    const nr = (v) => (v == null || v === "" ? "" : String(v));
    const anulat = (d) => d.sdIsAnulled === true || /anulat/i.test(String(d.status || ""));
    const bune = docs.filter((d) => !anulat(d) && /factur|bon/i.test(String(d.docType || "")));
    // Rândurile pe produse (Vali, 15.12.2026: „vreau și aici detalii produse"). Raportul dă doar
    // totalurile; rândurile stau pe pagina documentului, într-un JSON pus în pagină de server
    // (loadAcquisition({ products: JSON.parse(window.htmlDecode('…')) })). Pagina se citește cu GET,
    // nu se deschide și nu se salvează nimic. ERP-ul le pune în locul rândului „Conform document"
    // (lib/facturi-furnizori-linii.js). `{ faraLinii: true }` sare peste pasul ăsta.
    const liniiDoc = {};
    let cuLinii = 0, faraLinii = 0;
    if (!(o && o.faraLinii)) {
      const citeste = async (d) => {
        try {
          const r = await fetch(`/achizitii/editare/cheltuiala/${d.docId}/`, { credentials: "same-origin" });
          const t = await r.text();
          const m = /products:\s*JSON\.parse\(window\.htmlDecode\('((?:[^'\\]|\\.)*)'\)\)/.exec(t);
          if (!m) return;
          const el = document.createElement("textarea");
          el.innerHTML = m[1];
          const p = JSON.parse(el.value.replace(/\\(["'\\])/g, "$1"));
          const l = (Array.isArray(p) ? p : []).map((x) => ({ denumire: String(x.description || ""), cantitate: x.quantity, net: x.total_without_vat, tva: x.total_vat })).filter((x) => x.denumire.trim());
          if (l.length) liniiDoc[d.docId] = l;
        } catch (e) {
          /* documentul rămâne fără rânduri: factura intră oricum, cu totalul ei */
        }
      };
      const cuId = bune.filter((d) => d.docId);
      for (let i = 0; i < cuId.length; i += 5) await Promise.all(cuId.slice(i, i + 5).map(citeste));
      cuLinii = Object.keys(liniiDoc).length;
      faraLinii = bune.length - cuLinii;
    }
    const randuri = bune.map((d) => ({
      linii: liniiDoc[d.docId] || undefined,
      categorie: d.category || undefined,
      antet: ANTET_FURNIZORI,
      celule: [d.supplierName, d.supplierCif, d.docTypeAndSerieAndNo || d.nrDoc, d.docDate, d.dueDate,
               nr(d.totalWithoutVat), nr(d.totalVat), nr(d.totalWithVat), d.currency || "RON", nr(d.totalWithVatRon), d.status || ""].map((x) => (x == null ? "" : String(x))),
      firma,
    }));
    const rezumat = { firma, de, pana, in_raport: total, aduse: docs.length, de_trimis: randuri.length, sarite: docs.length - randuri.length, cu_linii: cuLinii, fara_linii: faraLinii };
    if (o && o.uscat) return Object.assign(rezumat, { primele: randuri.slice(0, 3).map((x) => x.celule), linii_exemplu: (randuri.find((x) => x.linii) || {}).linii });
    await trimite("facturi_furnizori", randuri, `sincronizare ${firma} — facturi furnizori ${zile} zile`);
    return rezumat;
  };

  // ---- costuri de achiziție, din balanța stocului -------------------------
  S.costuri = async function (deLaAn) {
    const an = deLaAn || new Date().getFullYear() - 2;
    const j = await raport(
      "/gestiune/raport/balanta_stocului/",
      /balanta_stocului\/ajax/,
      {
        sSearch: JSON.stringify({
          product_list: [], product_name: "", product_code: "", warehouse: "-1",
          from: `01/01/${an}`, to: aziText(), measuring_unit: -1, document_types: [], document_series: [],
          show_unit_price: true, show_product_totals: true,
          hide_no_stock_and_transactions: false, hide_no_transactions: false, hide_no_stock: false,
          page: 1, results_per_page: 3000,
        }),
      },
      reincarca(null)
    );
    const randuri = [];
    for (const w of j.warehouses || []) {
      for (const p of w.products || []) {
        randuri.push({
          cod: p.productCode || "",
          denumire: String(p.productName || "").replace(/^\s*\d+\s*-\s*/, "").trim(),
          cantitate_intrari: p.productQuantityIn, valoare_intrari: p.productValueIn,
          cantitate_iesiri: p.productQuantityOut, valoare_iesiri: p.productValueOut,
          cantitate_stoc: p.productQuantityAfterOperations, valoare_stoc: p.productTotalValueAfterOperations,
        });
      }
    }
    await trimite("cost_produse", randuri, `sincronizare ${S.firma()} — costuri din balanța stocului`);
    return randuri.length;
  };

  // ---- producție (rețete) -------------------------------------------------
  // La Cash Machine o producție se scrie în două hârtii: bonul de consum ia
  // materialele din depozit, iar bonul de predare bagă produsul finit. Ele
  // sunt legate: bonul de consum are `rpIdForBC` = documentul de predare. Deci
  // luăm cantitățile din raportul de mișcări (care le dă pe document) și le
  // împerechem după legătura asta. Așa iese rețeta exactă, nu una ghicită
  // după zi.
  const CSRF = () =>
    (document.querySelector("input[name=csrfmiddlewaretoken]") || {}).value ||
    (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] ||
    "";

  async function cere(cale, cautare) {
    const r = await fetch(cale, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRFToken": CSRF(),
      },
      body: "sSearch=" + encodeURIComponent(JSON.stringify(cautare)),
    });
    const j = await r.json();
    if (j && j.csrf_fails) throw new Error(`SmartBill a refuzat cererea către ${cale}. Reîncarcă pagina și încearcă din nou.`);
    return j;
  }

  // ce s-a mișcat pe fiecare document, produs cu produs
  async function miscariPeDocument(de, la) {
    const perDoc = new Map();
    let total = Infinity;
    let vazute = 0;
    for (let pagina = 1; pagina <= 30 && vazute < total; pagina++) {
      const j = await cere("/gestiune/raport/miscari_stocuri/ajax/", {
        product_list: [], product_name: "", product_code: "", warehouse: "-1",
        from: de, to: la, measuring_unit: -1, document_types: [], document_series: [],
        show_unit_price: false, show_product_totals: false,
        hide_no_stock_and_transactions: true, hide_no_transactions: true, hide_no_stock: false,
        page: pagina, results_per_page: 200,
      });
      const m = String((j && j.info) || "").match(/din\s+(\d+)/);
      if (m) total = Number(m[1]);
      let peAceastaPagina = 0;
      for (const w of (j && j.warehouses) || []) {
        for (const p of w.products || []) {
          peAceastaPagina++;
          const denumire = String(p.productName || "").replace(/^\s*\d+\s*-\s*/, "").trim();
          const cod = p.productCode || "";
          const um = p.measuringUnit || p.productMeasuringUnit || p.mu || "";
          if (!denumire) continue;
          for (const o of p.operations || []) {
            const id = o.stockDocumentId;
            if (!id) continue;
            let doc = perDoc.get(id);
            if (!doc) {
              doc = {
                id,
                tip: String(o.documentType || o.documentSymbol || ""),
                nume: `${o.documentSeries || ""}${o.documentNumber || ""}`,
                data: doarZi(o.operationDate),
                intrari: [],
                iesiri: [],
              };
              perDoc.set(id, doc);
            }
            const intra = Number(o.quantityIn) || 0;
            const iese = Number(o.quantityOut) || 0;
            if (intra > 0) doc.intrari.push({ produs: denumire, cod, um, cantitate: intra });
            else if (iese > 0) doc.iesiri.push({ produs: denumire, cod, um, cantitate: iese });
          }
        }
      }
      if (!peAceastaPagina) break;
      vazute += peAceastaPagina;
    }
    return perDoc;
  }

  // legătura bon de consum → bon de predare
  async function legaturiConsum(de, la) {
    const legaturi = new Map();
    let total = Infinity;
    for (let pagina = 1; pagina <= 30 && legaturi.size < total; pagina++) {
      const j = await cere("/gestiune/raport/bonuri-cosum/ajax/", { from: de, to: la, page: pagina, results_per_page: 100 });
      if (typeof j.documentsCount === "number") total = j.documentsCount;
      const d = j.documents || [];
      if (!d.length) break;
      for (const x of d) {
        if (x.isAnulled || x.isDraft) continue;
        if (x.rpIdForBC && x.rpIdForBC > 0) legaturi.set(x.documentId, x.rpIdForBC);
      }
      if (d.length < 100) break;
    }
    return legaturi;
  }

  // documente care sigur nu sunt producție, chiar dacă au și intrări și ieșiri
  const NU_E_PRODUCTIE = /transfer|inventar|recep|aviz|factur|retur|dezmembr|ajustare/i;
  const E_PRODUCTIE = /produc|predare/i;

  S.productie = async function (zile) {
    const de = acumMinus(zile);
    const la = aziText();
    const perDoc = await miscariPeDocument(de, la);
    const legaturi = await legaturiConsum(de, la);

    const randuri = [];
    const folosite = new Set();
    for (const [idConsum, idPredare] of legaturi) {
      const bc = perDoc.get(idConsum);
      const bp = perDoc.get(idPredare);
      if (!bc || !bp || !bc.iesiri.length || !bp.intrari.length) continue;
      randuri.push({
        document: `${bp.nume} ← ${bc.nume}`,
        tip: "productie",
        data: bp.data || bc.data,
        finite: bp.intrari,
        consum: bc.iesiri,
      });
      folosite.add(idConsum);
      folosite.add(idPredare);
    }

    // hârtii care au și intrare și ieșire în același document (raport de
    // producție clasic), dacă mai există așa ceva
    for (const [id, d] of perDoc) {
      if (folosite.has(id)) continue;
      if (!d.intrari.length || !d.iesiri.length) continue;
      if (!E_PRODUCTIE.test(d.tip) && NU_E_PRODUCTIE.test(d.tip)) continue;
      randuri.push({ document: d.nume, tip: d.tip, data: d.data, finite: d.intrari, consum: d.iesiri });
    }

    await trimite("productie", randuri, `sincronizare ${S.firma()} — producție ${zile} zile`);
    return randuri.length;
  };

  // ---- totul, pe rând -----------------------------------------------------
  // Un pas căzut nu-i oprește pe ceilalți: fiecare are try/catch, iar ce n-a
  // mers rămâne scris în jurnal cu motivul.
  //
  // FIECARE PAS SE ÎNCEARCĂ DE DOUĂ ORI. Rapoartele SmartBill sunt leneșe la
  // prima deschidere din sesiune — pe 21.09.2026 raportul de facturi a dat
  // „n-a răspuns în timp util", iar la a doua încercare a mers din prima și a
  // adus 32 de rânduri. Fără reîncercare, sincronizarea raporta „gata" cu
  // facturile lipsă, ceea ce e mai rău decât o eroare: pare că a mers.
  //
  // La final se întoarce un rezumat, nu jurnalul brut: dacă a căzut ceva,
  // trebuie să se vadă de la prima privire, nu după ce citești zece rânduri.
  S.tot = async function (zile) {
    const z = zile || 14;
    S.jurnal = [];
    log("pornit", { firma: S.firma(), zile: z });
    const rezultat = { firma: S.firma(), zile: z, reusite: {}, esuate: {} };
    for (const [nume, f] of [
      // Seara pleacă starea de încasare a tuturor facturilor citite, nu doar
      // a celor schimbate: dacă o trimitere s-a pierdut peste zi, se repară.
      ["facturi", () => S.facturi(z, { complet: true })],
      ["incasari", () => S.incasari(z)],
      ["productie", () => S.productie(Math.max(z, 30))],
      ["costuri", () => S.costuri()],
    ]) {
      let ultimaEroare = null;
      for (let incercare = 1; incercare <= 2; incercare++) {
        try {
          rezultat.reusite[nume] = await f();
          ultimaEroare = null;
          break;
        } catch (e) {
          ultimaEroare = String((e && e.message) || e).slice(0, 200);
          if (incercare === 1) log(`${nume}: a picat, mai încerc o dată`, { motiv: ultimaEroare });
        }
      }
      if (ultimaEroare) {
        rezultat.esuate[nume] = ultimaEroare;
        log(`${nume}: EȘUAT`, { motiv: ultimaEroare });
      }
    }
    const cazute = Object.keys(rezultat.esuate);
    log(cazute.length ? `gata, DAR a picat: ${cazute.join(", ")}` : "gata, tot a mers");
    return rezultat;
  };

  S.stare = () => S.jurnal;

  console.log("[sync] încărcată. window.__sync.tot(14) → window.__sync.stare()");
})();
