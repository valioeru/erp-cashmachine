// Client de integrare cu API-ul SmartBill (facturare + gestiune).
//
// ⚠️ IMPORTANT — DE VERIFICAT ÎNAINTE DE PRIMA UTILIZARE REALĂ:
// Accesul la documentația tehnică completă (endpoint-uri exacte, câmpuri
// JSON) se obține abia după ce SmartBill aprobă cererea de API (trimisă la
// vreauapi@smartbill.ro, necesită abonament Facturare Platinum / Gestiune
// Plus). Structura de mai jos e construită pe baza tiparului public,
// documentat, al API-ului SmartBill (autentificare Basic Auth cu emailul
// contului + un token API, endpoint POST /invoice pentru emitere factură),
// dar NU a fost testată împotriva contului tău real. Primul test se face
// din interfața ERP, pe factura reală — dacă apare o eroare de la SmartBill
// (ex: câmp lipsă/nume greșit), ajustăm rapid maparea din `construiesteFactura`
// mai jos, comparând cu documentația completă primită de la SmartBill.
"use strict";

const BASE_URL = process.env.SMARTBILL_API_BASE || "https://ws.smartbill.ro/SBORO/api";

function isConfigured() {
  return Boolean(process.env.SMARTBILL_EMAIL && process.env.SMARTBILL_TOKEN && process.env.SMARTBILL_CIF);
}

function authHeader() {
  const token = Buffer.from(`${process.env.SMARTBILL_EMAIL}:${process.env.SMARTBILL_TOKEN}`).toString("base64");
  return `Basic ${token}`;
}

// Limită documentată: 3 apeluri/secundă. Păstrăm un interval minim simplu
// între apeluri, ca să nu riscăm blocarea temporară de 10 minute.
let ultimulApel = 0;
async function limiteazaRitmul() {
  const minIntervalMs = 350;
  const asteapta = ultimulApel + minIntervalMs - Date.now();
  if (asteapta > 0) await new Promise((r) => setTimeout(r, asteapta));
  ultimulApel = Date.now();
}

async function apelApi(path, method, body) {
  if (!isConfigured()) {
    throw new Error(
      "Integrarea SmartBill nu este configurată. Setează variabilele de mediu SMARTBILL_EMAIL, SMARTBILL_TOKEN și SMARTBILL_CIF."
    );
  }
  await limiteazaRitmul();
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: authHeader(),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const mesaj = json.errorText || json.message || text || `HTTP ${res.status}`;
    throw new Error(`SmartBill a răspuns cu eroare (${res.status}): ${mesaj}`);
  }
  return json;
}

// Factura, în forma cerută de SmartBill.
//
// `adresa` = { tara, judet, localitate }, pregătită de lib/adresa-client.js.
// Fără ea SmartBill refuza factura cu „(400) țara trebuie specificată" —
// primul test real, pe FCT-1, 29.10.2026. Câmpurile clientului au numele
// din API-ul SmartBill: country, county, city.
//
// Tot atunci s-au reparat două lucruri care nu dădeau eroare, dar ieșeau
// greșit pe factură:
//   • moneda nu se trimitea deloc. O factură în euro ar fi plecat ca factură
//     în lei, cu sumele în euro — de cinci ori mai mică.
//   • unitatea de măsură era „buc" pe orice linie, inclusiv pe folia
//     facturată la kilogram. Acum vine din produs, iar „buc" rămâne doar când
//     produsul nu spune altceva.
//
// Codul produsului (11.11.2026). FCT-2 n-a plecat: „(400) Produsul Folie
// manuala 12my rigid,1,9 kg CM nu are codul specificat". SmartBill dă eroarea
// asta când în cont e bifat „Utilizează coduri de produse" (Configurare →
// Preferințe generale) și o linie vine fără `code`. ERP-ul trimitea doar
// denumirea. Acum fiecare linie pleacă și cu codul ei, `cod_smartbill`,
// pregătit de modules/facturi.js: codul produsului din nomenclator — cel venit
// din SmartBill la produsele vechi —, altfel codul generat din caracteristici,
// altfel P-<id>, adică exact codul tipărit pe aviz și pe etichete. O linie
// scrisă de mână, fără produs, n-are de unde lua un cod și pleacă fără el.
function codLinie(l) {
  return String((l && l.cod_smartbill) || "").trim() || undefined;
}

const UPA = require("./upa");

// Câte zecimale are prețul (cel mult 4). SmartBill socotește implicit cu 2 zecimale: fără `precision`, un preț
// de 0,0174 lei pleca drept 0,02, iar 10,9667 drept 10,97 — factura din SmartBill și din SPV ieșea cu altă sumă
// decât cea din ERP (găsit pe 22.12.2026: CSHM3478, CSHM3555, CSHM3540, CSHM3537).
function zecimalePret(v) {
  const t = (Math.round(Number(v) * 1e4) / 1e4).toFixed(4).replace(/0+$/, "");
  return Math.max(2, Math.min(4, (t.split(".")[1] || "").length));
}
const pretDeTrimis = (v) => Math.round(Number(v) * 1e4) / 1e4;

function construiesteFactura(factura, linii, adresa) {
  const a = adresa || {};
  const moneda = String(factura.moneda || "RON").toUpperCase();
  // Mențiunea UPA poartă numele clientului: fără el ar ieși o mențiune fiscală
  // greșită pe o factură care nu se mai poate îndrepta decât prin stornare.
  if (UPA.eUpa(factura) && !String(factura.partener_nume || "").trim()) {
    throw new Error("Factura pe unitate protejată nu poate pleca fără numele clientului. Trimite-o din pagina ei, cu „Trimite factura în SmartBill”.");
  }
  return {
    companyVatCode: process.env.SMARTBILL_CIF,
    client: {
      name: factura.partener_nume,
      vatCode: factura.cui || undefined,
      // Nr. Reg. Com. al clientului (Vali, 03.11.2026), din fișa lui — completat din ANAF.
      regCom: String(factura.reg_com || "").trim() || undefined,
      address: factura.adresa || undefined,
      isTaxPayer: Boolean(factura.cui),
      city: a.localitate || undefined,
      county: a.judet || undefined,
      country: a.tara || undefined,
      email: factura.email || undefined,
      saveToDb: false,
    },
    // Factura pe unitate protejată pleacă pe seria UPA, cu mențiunea ei (lib/upa.js).
    seriesName: UPA.serie(factura),
    mentions: UPA.eUpa(factura) ? UPA.mentiune(factura.partener_nume) : undefined,
    issueDate: (factura.data_emiterii || "").slice(0, 10) || undefined,
    dueDate: factura.data_scadenta || undefined,
    currency: moneda,
    // Numărul de zecimale cu care socotește SmartBill prețurile: cât are cel mai „fin" preț de pe factură.
    precision: Math.max(2, ...linii.map((l) => zecimalePret(l.pret_unitar))),
    products: linii.map((l) => ({
      name: l.denumire,
      code: codLinie(l),
      quantity: l.cantitate,
      price: pretDeTrimis(l.pret_unitar),
      measuringUnitName: String(l.unitate_masura || "").trim() || "buc",
      currency: moneda,
      taxName: "Normala",
      taxPercentage: l.cota_tva,
      isTaxIncluded: false,
      saveToDb: false,
    })),
  };
}

async function trimiteFactura(factura, linii, adresa) {
  const payload = construiesteFactura(factura, linii, adresa);
  const rezultat = await apelApi("/invoice", "POST", payload);
  return {
    series: rezultat.series || payload.seriesName,
    number: rezultat.number,
    raw: rezultat,
  };
}

async function interogheazaStoc(numeDepozit) {
  const params = new URLSearchParams({ cif: process.env.SMARTBILL_CIF, warehouseName: numeDepozit || "" });
  return apelApi(`/stocks?${params.toString()}`, "GET");
}

// PDF-ul facturii, cum l-a făcut SmartBill — documentul fiscal, cel pe care îl
// primește clientul. Doar citire: GET /invoice/pdf nu schimbă nimic în SmartBill.
// (Vali, 18.11.2026: „când e gata văd factura emisă și o pot inclusiv downloada
// sau printa".) Întoarce un Buffer; aruncă o eroare cu mesaj de om dacă
// SmartBill nu dă un PDF.
async function descarcaPdf(serie, numar) {
  const s = String(serie || "").trim();
  const n = String(numar == null ? "" : numar).trim();
  if (!s || !n) throw new Error("Factura n-are serie și număr de SmartBill.");
  if (!isConfigured()) throw new Error("Integrarea SmartBill nu este configurată.");
  await limiteazaRitmul();
  const u = new URLSearchParams({ cif: process.env.SMARTBILL_CIF, seriesname: s, number: n });
  const res = await fetch(`${BASE_URL}/invoice/pdf?${u.toString()}`, {
    method: "GET",
    headers: { Authorization: authHeader(), Accept: "application/octet-stream" },
  });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.slice(0, 5).toString("latin1") !== "%PDF-") {
    let mesaj = buf.slice(0, 300).toString("utf8");
    try {
      const j = JSON.parse(buf.toString("utf8"));
      mesaj = j.errorText || j.message || mesaj;
    } catch (e) {}
    throw new Error(`SmartBill n-a dat PDF-ul facturii ${s} ${n} (${res.status}): ${mesaj || "răspuns gol"}`);
  }
  return buf;
}

module.exports = { isConfigured, trimiteFactura, interogheazaStoc, construiesteFactura, descarcaPdf };
