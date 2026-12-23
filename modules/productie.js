"use strict";
// Comenzi de producție ("comenzi în lucru") — fluxul real de la Cash Machine:
// agentul inițiază comanda cu data SOLICITATĂ de client, producția răspunde
// cu data PROPUSĂ și pornește lucrul. Cele două date sunt separate tocmai
// pentru că le stabilesc oameni diferiți — exact ce era ținut până acum în
// Excelul "Comenzi_in_lucru.xlsx".
const db = require("../lib/db");
const { esc, money, pretLei, cantitate, unitate, layout, table, dateleInText, cautaClient, cautaClientScript, randuriClienti } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const { parseFisier, normalizeHeader, gasesteColoana } = require("../lib/import-utils");
const T = require("../lib/termene");
const { comenziSpreAlocare, ore } = require("./utilaje");
const FL = require("../lib/fisa-lot");
const { fluxulComenzii } = require("../lib/flux-comanda");

// Culorile NU mai sunt scrise aici. Stăteau în lista asta, iar comenzile de
// vânzare își luau culoarea din lib/comenzi-stari.js — două tabele care au
// și ajuns să nu mai semene: „în producție" era galben în registru și galben
// la vânzări, dar „nouă" era gri în amândouă iar Vali o voia roșie, și
// n-ar fi fost de ajuns s-o schimb într-un singur loc. Acum culoarea vine
// dintr-un singur tabel, deci o comandă arată la fel în orice pagină.
const STARI = require("../lib/comenzi-stari");
// Ce mută o schimbare de stare în restul ERP-ului — comanda clientului,
// cererea depozitului, recepția „de preluat din producție". Una singură,
// folosită de listă, de fișă și de alocarea pe utilaje.
const STADIU = require("../lib/stadiu-comanda");
// Unitatea cererii din depozit (16.11.2026): a liniei din comanda clientului.
const UMC = require("../lib/um-cerere");
const COST = require("../lib/cost");
// Furnizorul materialului, ales la alocarea materialului (06.11.2026).
const FC = require("../lib/furnizor-comanda");
// Cine alege furnizorul: cine alocă materialul — producția, depozitul, adminul.
const poateAlegeFurnizor = (u) => Boolean(u && ["admin", "productie", "depozit"].includes(u.rol));
// Prețuri pe bucată cu până la 4 zecimale: un plic de 0,0125 lei afișat
// „0,01 lei" ar face raportul „de 2.595 ori" să pară greșit.
const pret4 = (v) => Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + " lei";
const STATUSURI = [
  ["noua", "Nouă (solicitată)"],
  ["in_productie", "În producție"],
  ["finalizata", "Finalizată"],
  ["facturata", "Facturată"],
  ["anulata", "Anulată"],
].map(([cheie, text]) => [cheie, text, STARI.culoare(cheie)]);
const DESCHISE = ["noua", "in_productie", "finalizata"];
// Comenzile din care se mai poate trimite o parte în depozit.
const STARI_IN_LUCRU = ["noua", "in_productie"];
// Valoarea din lista de stări care deschide finalizarea parțială. Nu e o stare
// și nu se scrie niciodată pe comandă: /productie/stare o refuză.
const PARTIAL = "__partial";
const cantRo = (v, um) => `${(Number(v) || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + um : ""}`;
// Înapoi doar în Producție: adresa vine din formular, deci nu se crede pe cuvânt.
const inapoiSigur = (v, altfel) => {
  const t = String(v || "");
  return /^\/productie(\/|\?|$)/.test(t) && !t.includes("//") && !/[\r\n]/.test(t) ? t : altfel;
};

function badge(status) {
  const g = STATUSURI.find((s) => s[0] === status);
  return g ? `<span class="badge ${g[2]}">${esc(g[1])}</span>` : esc(status);
}
function azi() {
  return new Date().toISOString().slice(0, 10);
}

// Ce a plecat prin finalizări parțiale: câte un rând pe trimitere, cu
// recepția ei și unde a ajuns în depozit. `s` = STADIU.situatiePartiala(c).
const STARE_RECEPTIE = { asteptata: "de preluat în depozit", in_lucru: "depozitul o preia acum", finalizata: "preluată în depozit" };
function sectiunePartiale(s, { titlu } = {}) {
  if (!s || !s.areTrimiteri) return "";
  const plecat = s.linii
    .filter((l) => l.trimis > 0)
    .map((l) => `${esc(cantRo(l.trimis, l.um))}${l.comandat > 0 ? ` din ${esc(cantRo(l.comandat, l.um))}` : ""}${s.linii.length > 1 ? " " + esc(l.denumire || "") : ""}`)
    .join("; ");
  return `
    <div class="partiale" style="margin-top:10px">
      ${titlu ? `<h2 style="font-size:15px;margin:0 0 6px">${esc(titlu)}</h2>` : ""}
      <p style="margin:0 0 6px"><strong>Plecat în depozit până acum:</strong> ${plecat}.</p>
      ${table(
        ["Data", "Cât", "Trimis de", "Recepția", "În depozit"],
        s.trimiteri.map((t) => [
          esc(t.data || ""),
          t.randuri
            .map(
              (r) =>
                esc(cantRo(r.cantitate, r.um)) +
                (s.linii.length > 1 && r.denumire ? " " + esc(r.denumire) : "") +
                // Recepția preluată cu altă cantitate decât cea anunțată: rămâne
                // cea din recepție, iar cea anunțată se vede alături.
                (Math.abs((r.anuntat || 0) - r.cantitate) > 0.0005 ? ` <span class="mic">(anunțat ${esc(cantRo(r.anuntat, r.um))})</span>` : "")
            )
            .join("<br>"),
          esc(t.de || "—"),
          `<a href="/depozit/receptie/${t.receptie_id}">${esc(t.numar)}</a>`,
          esc(STARE_RECEPTIE[t.stare] || t.stare || ""),
        ])
      )}
    </div>`;
}


// Datele din Excelul de comenzi vin în DOUĂ formate amestecate:
//   - cu punct = format românesc (19.09.2025 → 19 septembrie)
//   - cu slash = format american (09/23/2025 → 23 septembrie)
// Regula e dedusă din fișierul real (09/23 nu poate fi decât mm/dd) și se
// aplică consecvent: punct → zi.lună.an, slash → lună/zi/an. Dacă prima
// parte a unui slash-date e >12, e clar dd/mm și o întoarcem.
function parseDataComenzi(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    let luna = parseInt(m[1], 10);
    let zi = parseInt(m[2], 10);
    if (luna > 12 && zi <= 12) [luna, zi] = [zi, luna]; // era de fapt dd/mm
    if (luna > 12) return null; // ambele >12 — dată invalidă
    return `${m[3]}-${String(luna).padStart(2, "0")}-${String(zi).padStart(2, "0")}`;
  }
  return null;
}

// Statusul din Excel "plutește" între coloane (done/facturat/canceled apar
// în coloane diferite de la rând la rând) — de-aia îl căutăm în TOT rândul,
// nu doar în coloana lui. "facturat" bate "done" (e mai avansat în flux).
function statusDinRand(celule) {
  const tot = celule.map((c) => String(c || "").toLowerCase());
  if (tot.some((c) => /cancel|anulat/.test(c))) return "anulata";
  if (tot.some((c) => /facturat/.test(c))) return "facturata";
  if (tot.some((c) => /\bdone\b|finalizat/.test(c))) return "finalizata";
  if (tot.some((c) => /on\s*going|in lucru|productie/.test(c))) return "in_productie";
  return null;
}

async function utilizatorDupaNume(nume, cache) {
  const cheie = String(nume || "").trim().toLowerCase();
  if (!cheie) return null;
  if (cache.has(cheie)) return cache.get(cheie);
  const u = await db.prepare("SELECT id FROM utilizatori WHERE LOWER(nume) = ?").get(cheie);
  cache.set(cheie, u ? u.id : null);
  return u ? u.id : null;
}

async function partenerDupaNume(nume, cache) {
  const cheie = String(nume || "").trim().toLowerCase();
  if (!cheie) return null;
  if (cache.has(cheie)) return cache.get(cheie);
  const p = await db.prepare("SELECT id FROM parteneri WHERE LOWER(nume) = ? OR LOWER(nume) LIKE ?").get(cheie, cheie + " %");
  cache.set(cheie, p ? p.id : null);
  return p ? p.id : null;
}

// Numerotarea din registrul oficial: yyyymmdd-nnn (contor pe zi).
async function numarComandaNou() {
  const aziCompact = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const r = await db.prepare("SELECT COUNT(*) AS n FROM comenzi_productie WHERE numar LIKE ?").get(`${aziCompact}-%`);
  return `${aziCompact}-${String(Number(r.n) + 1).padStart(3, "0")}`;
}

function initiale(nume) {
  return String(nume || "")
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase())
    .join("")
    .slice(0, 3);
}

function daNu(v) {
  return /^da$/i.test(String(v || "").trim()) ? 1 : 0;
}

// --- Cine e agentul din spatele codului din registru ----------------------
//
// În registru scrie „IR", „GT", „MM" — inițialele omului. Le traducem o
// singură dată, la intrarea comenzii, și de aici încolo comanda ține id-ul
// utilizatorului, nu două litere. Așa apare numele lui peste tot și comanda
// intră în pâlnia lui.
//
// Codul se ține explicit pe fișa omului (`utilizatori.cod_agent`), fiindcă
// inițialele se ciocnesc: Mihai Moinescu și Mihai Moșneanu dau amândoi „MM".
// Când codul nu e scris pe nimeni, ghicim din nume; dacă ghicitul dă mai
// mulți, câștigă agentul de vânzări. Ce nu se potrivește cu nimeni merge la
// administrator — mai bine la un om anume decât nicăieri.
function initialeNume(nume) {
  return String(nume || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");
}

let _agenti = null;
async function listaAgenti() {
  if (_agenti) return _agenti;
  _agenti = await db.prepare("SELECT id, nume, rol, cod_agent, activ FROM utilizatori ORDER BY id").all();
  return _agenti;
}
function uitaAgentii() {
  _agenti = null;
}

// Drumul invers lui agentDinCod: din agentul ERP-ului în codul din registru.
// Registrul ține reprezentantul ca inițiale (GT, MM, CG, IR), deci comanda
// de producție născută în ERP trebuie să poarte aceeași notație, altfel
// coloana „Reprezentant" arată altfel pentru rândurile importate decât
// pentru cele făcute aici.
async function codPentruAgent(agentId) {
  if (!agentId) return null;
  const u = await db.prepare("SELECT nume, cod_agent FROM utilizatori WHERE id = ?").get(agentId).catch(() => null);
  if (!u) return null;
  return String(u.cod_agent || "").trim() || initialeNume(u.nume) || null;
}

async function agentDinCod(cod) {
  const c = String(cod || "").trim().toUpperCase();
  const toti = await listaAgenti();
  const activi = toti.filter((u) => u.activ === undefined || Number(u.activ) !== 0);
  if (c) {
    const explicit = activi.filter((u) => String(u.cod_agent || "").trim().toUpperCase() === c);
    if (explicit.length === 1) return explicit[0].id;
    const dupaNume = activi.filter((u) => initialeNume(u.nume) === c);
    if (dupaNume.length === 1) return dupaNume[0].id;
    if (dupaNume.length > 1) {
      const vanzatori = dupaNume.filter((u) => u.rol === "vanzari");
      if (vanzatori.length === 1) return vanzatori[0].id;
    }
  }
  const admin = activi.find((u) => u.rol === "admin");
  return admin ? admin.id : (activi[0] ? activi[0].id : null);
}

// Clientul comenzii aparține agentului ei. Dacă n-avea alocare, o primește
// acum — altfel comanda ar intra în pâlnia unui om care nu știe de ea.
async function alocaClientul(partenerId, agentId) {
  if (!partenerId || !agentId) return;
  const are = await db.prepare("SELECT id FROM alocari_clienti WHERE partener_id = ? LIMIT 1").get(partenerId);
  if (!are) {
    await db
      .prepare("INSERT INTO alocari_clienti (partener_id, utilizator_id, procent, observatii) VALUES (?, ?, 100, ?)")
      .run(partenerId, agentId, "din registrul de comenzi");
  }
  const p = await db.prepare("SELECT agent_id FROM parteneri WHERE id = ?").get(partenerId);
  if (p && !p.agent_id) await db.prepare("UPDATE parteneri SET agent_id = ? WHERE id = ?").run(agentId, partenerId);
}

// Clientul din registru: dacă îl avem, îl legăm; dacă nu, îl facem. Un client
// nou nu apare din senin — se naște cu un lead deja convertit în spate, ca să
// se vadă de unde a venit și cine l-a adus.
async function partenerSauCreeaza(nume, agentId, cache) {
  const cheie = String(nume || "").trim().toLowerCase();
  if (!cheie) return null;
  if (cache.has(cheie)) return cache.get(cheie);

  let p = await db.prepare("SELECT id FROM parteneri WHERE LOWER(nume) = ? OR LOWER(nume) LIKE ?").get(cheie, cheie + " %");
  if (!p) {
    const creat = await db
      .prepare(
        `INSERT INTO parteneri (tip, nume, sursa, stare, agent_id)
         VALUES ('client', ?, 'registru comenzi', 'client_activ', ?) RETURNING id`
      )
      .run(String(nume).trim(), agentId || null);
    const id = creat.lastInsertRowid;
    await db
      .prepare(
        `INSERT INTO leaduri (nume, companie, sursa, stadiu, atribuit_lui, partener_id, observatii, ultima_activitate)
         VALUES (?, ?, 'manual', 'convertit', ?, ?, ?, ?)`
      )
      .run(
        String(nume).trim(),
        String(nume).trim(),
        agentId || null,
        id,
        "Client apărut direct cu o comandă în registru — lead-ul e trecut convertit, ca istoricul să înceapă de undeva.",
        azi()
      );
    p = { id };
  }
  await alocaClientul(p.id, agentId);
  cache.set(cheie, p.id);
  return p.id;
}

// Excel ține datele ca număr de zile de la 30.12.1899. Când registrul vine
// prin browser (nu ca fișier), celulele de dată sosesc exact așa — un număr.
function dinSerialExcel(v) {
  const n = Number(String(v || "").trim());
  if (!Number.isFinite(n) || n < 20000 || n > 60000) return null;
  const ms = Math.round((n - 25569) * 86400000);
  return new Date(ms).toISOString().slice(0, 10);
}

// O dată din registru: fie serial Excel, fie scrisă. Ce nu e nici una, nici
// alta (în registru sunt și celule cu „KCK 1564*572" pe coloana de dată) se
// întoarce ca text, ca să se vadă în listă așa cum e scris — nu-l repar eu.
function dataRegistru(v) {
  const s = String(v || "").trim();
  if (!s) return { data: null, text: null };
  const ser = dinSerialExcel(s);
  if (ser) return { data: ser, text: null };
  const parsat = parseDataComenzi(s);
  if (parsat) return { data: parsat, text: null };
  return { data: null, text: s };
}

// Un rând de registru → o comandă de producție. Stă într-un singur loc
// fiindcă registrul intră pe două căi: încărcat ca fișier din Import, sau
// trimis din browser prin punte (când fișierul e într-un OneDrive la care
// serverul n-are cum să ajungă). Aceleași reguli, același rezultat.
async function scrieRandRegistru(v, cacheP, existente) {
  const numar = String(v.numar || "").trim();
  const client = String(v.client || "").trim();
  if (!client || !/\d/.test(numar)) return "sarit";
  if (existente.has(numar)) return "sarit";
  existente.add(numar);

  const stare = String(v.stare || "").toLowerCase();
  const facturatTxt = String(v.facturat || "").trim();
  const eFacturat = /^da$/i.test(facturatTxt);
  let status;
  // „Canceled" scris în engleză în registru — trei comenzi din 758. Fără el,
  // intrau ca „în producție" și rămâneau în lista de lucru a producției
  // pentru totdeauna, fiindcă nimeni nu le mai caută.
  if (/anulat|cancel/.test(stare)) status = "anulata";
  else if (eFacturat) status = "facturata";
  else if (/finalizat/.test(stare)) status = "finalizata";
  else status = "in_productie"; // stare goală în registru = încă în lucru

  const plasare = dataRegistru(v.plasare);
  const livrare = dataRegistru(v.livrare);
  // Ce nu s-a putut citi ca dată nu se pierde: ajunge în observații, cu
  // eticheta coloanei din care vine.
  const bucati = [String(v.observatii || "").trim()];
  if (plasare.text) bucati.push("Data plasare, scrisă în registru: " + plasare.text);
  if (livrare.text) bucati.push("Data livrare, scrisă în registru: " + livrare.text);
  const observatii = bucati.filter(Boolean).join(" · ") || null;

  const agentId = await agentDinCod(v.reprezentant);
  const partenerId = await partenerSauCreeaza(client, agentId, cacheP);

  await db
    .prepare(
      `INSERT INTO comenzi_productie (numar, reprezentant, agent_id, partener_id, client_text, tip_produs, caracteristici, cantitate, um, tip_ambalare, data_initiere, data_livrare, data_solicitata, data_finalizare, status, doc_emisa, fisa_tehnica, doc_emisa_txt, fisa_tehnica_txt, facturat, observatii, reteta, sursa)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import_registru')`
    )
    .run(
      numar,
      String(v.reprezentant || "").trim() || null,
      agentId,
      partenerId,
      client,
      String(v.produs || "").trim() || null,
      String(v.caracteristici || "").trim() || null,
      String(v.cantitate || "").trim() || null,
      String(v.um || "").trim() || "buc",
      String(v.ambalare || "").trim() || null,
      plasare.data,
      livrare.data,
      livrare.data,
      /finalizat/.test(stare) || eFacturat ? livrare.data : null,
      status,
      daNu(v.doc),
      daNu(v.fisa),
      String(v.doc || "").trim() || null,
      String(v.fisa || "").trim() || null,
      facturatTxt || null,
      observatii,
      String(v.reteta || "").trim() || null
    );
  return "creat";
}

// Handlerul de punte: primește rândurile registrului din browser.
async function ingestRegistruComenzi(randuri) {
  const existente = new Set((await db.prepare("SELECT numar FROM comenzi_productie WHERE numar IS NOT NULL").all()).map((r) => String(r.numar)));
  const cacheP = new Map();
  let create = 0;
  let sarite = 0;
  const erori = [];
  for (const v of randuri) {
    try {
      if ((await scrieRandRegistru(v, cacheP, existente)) === "creat") create++;
      else sarite++;
    } catch (e) {
      erori.push(String((e && e.message) || e).slice(0, 160));
    }
  }
  return { comenzi_scrise: create, sarite, erori: erori.slice(0, 10) };
}

// Tabelul „Comenzi spre alocare". Pentru fiecare comandă deschisă și
// nealocată arată utilajele care o pot face și în câte ore — ca decizia „pe
// ce o punem" să se ia din pagina asta, nu din cap.
// ---------------------------------------------------------------------------
// Liniile de produs ale unei comenzi
//
// O comandă poate avea mai multe produse, fiecare cu cantitatea și cu
// caracteristicile lui. Formularul trimite patru liste paralele, plus o cheie
// per rând:
//
//   linie_cheie[]      r0, r1, …  — cheia rândului, NU poziția lui
//   linie_produs[]     id din nomenclator
//   linie_cantitate[]  text, scris exact cum l-a scris omul
//   linie_um[]         unitatea
//   carac_<cheie>_<id> valoarea unei caracteristici a produsului de pe rând
//
// Cheia e cea care ține valorile lipite de produsul lor. Cu indici de poziție,
// ștergerea unui rând din mijloc ar muta grosimea de la al treilea produs pe al
// doilea — o greșeală care nu se vede nici în formular, nici în comandă, ci
// abia în atelier.
function caListaDeValori(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

// Întoarce { lista } sau { eroare: "mesaj" }. NU trimite răspunsul: cine o
// cheamă decide ce face cu mesajul. Prima variantă întorcea direct rezultatul
// lui send(), care e `undefined` — deci semnalul de oprire se pierdea și codul
// mergea mai departe pe o listă inexistentă.
async function citesteLinii(b) {
  const chei = caListaDeValori(b["linie_cheie[]"]);
  let idProduse = caListaDeValori(b["linie_produs[]"]);
  let cantitati = caListaDeValori(b["linie_cantitate[]"]);
  let unitati = caListaDeValori(b["linie_um[]"]);
  // Formularul de dinainte de linii, cu un singur produs. Acceptat ca să nu dea
  // 400 unui ecran rămas deschis de ieri.
  const vechi = !idProduse.length && b.produs_id;
  if (vechi) {
    idProduse = [b.produs_id];
    cantitati = [b.cantitate];
    unitati = [b.um];
  }

  const lista = [];
  for (let i = 0; i < idProduse.length; i++) {
    const id = parseInt(idProduse[i], 10) || 0;
    if (!id) continue;
    const produs = await db.prepare("SELECT * FROM produse WHERE id = ? AND activ = 1").get(id);
    if (!produs)
      return {
        eroare:
          "Unul dintre produsele alese nu mai e în nomenclator sau a fost unificat în alt cod. Reîncarcă formularul și alege-l din listă.",
      };

    const cheie = vechi ? null : String(chei[i] === undefined ? i : chei[i]);
    const carac = await db
      .prepare("SELECT * FROM produse_caracteristici WHERE produs_id = ? AND activ = 1 ORDER BY ordine, id")
      .all(produs.id);
    const completate = [];
    for (const c of carac) {
      const camp = cheie === null ? "carac_" + c.id : "carac_" + cheie + "_" + c.id;
      const val = String(b[camp] || "").trim();
      if (!val) {
        if (Number(c.obligatoriu))
          return { eroare: `Caracteristica „${c.denumire}" este obligatorie pentru ${produs.denumire}.` };
        continue;
      }
      if (c.tip === "numar" && !Number.isFinite(Number(val.replace(",", ".")))) {
        return { eroare: `Caracteristica „${c.denumire}" (${produs.denumire}) trebuie să fie un număr. Ai scris „${val}".` };
      }
      if (c.tip === "lista" && c.valori && !String(c.valori).split("|").map((x) => x.trim()).includes(val)) {
        return {
          eroare: `Caracteristica „${c.denumire}" (${produs.denumire}) acceptă doar: ${String(c.valori).split("|").join(", ")}.`,
        };
      }
      completate.push({ c, val });
    }

    lista.push({
      produs,
      // Cantitatea NU se reinterpretează: rămâne textul scris de om. Vezi
      // despartCantitate() din lib/render.js pentru de ce.
      cantitate: String(cantitati[i] === undefined ? "" : cantitati[i]).trim(),
      um: String(unitati[i] === undefined ? "" : unitati[i]).trim() || produs.unitate_masura || "buc",
      completate,
    });
  }
  return { lista };
}

async function scrieLinii(comandaId, lista) {
  let ordine = 0;
  for (const l of lista) {
    const linie = await db
      .prepare(
        `INSERT INTO comenzi_productie_linii (comanda_id, produs_id, denumire, cantitate, um, ordine)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
      )
      .run(comandaId, l.produs.id, l.produs.denumire, l.cantitate, l.um, (ordine += 10));
    for (const { c, val } of l.completate) {
      await db
        .prepare(
          `INSERT INTO comenzi_productie_caracteristici (comanda_id, linie_id, caracteristica_id, denumire, valoare, unitate)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(comandaId, linie.lastInsertRowid, c.id, c.denumire, val, c.unitate || null);
    }
  }
}

function sectiuneSpreAlocare(spre) {
  if (!spre.utilaje) {
    return `<div class="detail-box" style="border-left:4px solid var(--warning,#d99b00)">
      <strong>Nu e definit niciun utilaj.</strong> Până nu știm pe ce mașini se lucrează și cine le poate lucra,
      comenzile nu se pot aloca, iar ERP-ul nu poate spune cât ține o comandă.
      <a href="/productie/utilaje">Adaugă utilajele</a> și apoi <a href="/productie/resurse">oamenii</a>.
    </div>`;
  }
  if (!spre.comenzi.length) {
    return `<div class="detail-box" style="border-left:4px solid var(--success,#1c6b3c)">
      Toate comenzile deschise sunt alocate pe utilaje. <a href="/productie/planificare">Vezi planificarea</a>.
    </div>`;
  }
  const randuri = spre.comenzi.map((c) => {
    const variante = spre.estimari.get(Number(c.id)) || [];
    const prima = variante[0];
    return [
      `<a href="/productie/${c.id}">${esc(c.numar || c.id)}</a>`,
      esc(c.partener_nume || c.client_text || "—"),
      esc(c.tip_produs || "—"),
      esc(cantitate(c.cantitate, c.um)),
      esc(unitate(c.cantitate, c.um)),
      c.data_livrare
        ? c.data_livrare < azi()
          ? `<span class="badge rosu">${esc(c.data_livrare)}</span>`
          : esc(c.data_livrare)
        : "—",
      variante.length
        ? variante
            .slice(0, 3)
            .map((v) => `<a href="/productie/utilaje/${v.utilaj_id}" class="badge gri" style="text-decoration:none">${esc(v.utilaj)}</a>`)
            .join(" ")
        : '<span class="badge rosu">niciun utilaj potrivit</span>',
      prima && prima.estimat ? `<strong>${ore(prima.ore)} h</strong>` : '<span style="color:var(--text-muted)">—</span>',
      prima ? `${prima.operatori_necesari} ${prima.operatori_necesari === 1 ? "om" : "oameni"}` : "—",
      `<a class="btn small" href="/productie/aloca/${c.id}">Alocă</a>`,
    ];
  });
  const totalOre = spre.comenzi.reduce((s, c) => {
    const v = (spre.estimari.get(Number(c.id)) || [])[0];
    return s + (v && v.estimat ? v.ore : 0);
  }, 0);
  return `
    <h2 style="margin-bottom:4px">Comenzi spre alocare (${spre.comenzi.length})</h2>
    <p style="font-size:12px;color:var(--text-muted);margin-top:0">
      Comenzi deschise care încă n-au fost puse pe nicio mașină. Estimarea în ore vine din capacitatea scrisă pe utilaj
      (cantitate pe oră), nu din facturi. Total estimat: <strong>${ore(totalOre)} h</strong> de utilaj,
      ${spre.oameni} ${spre.oameni === 1 ? "om disponibil" : "oameni disponibili"} în producție.
    </p>
    ${table(
      ["#", "Client", "Produs", "Cantitate", "UM", "Livrare", "Poate fi făcută pe", "Ore est.", "Operatori", ""],
      randuri
    )}
  `;
}

function register(router) {
  // ---- Listă -------------------------------------------------------------
  router.get("/productie", async (ctx) => {
    const filtru = String(ctx.query.status || "deschise");
    const cauta = String(ctx.query.q || "").trim();
    const where = [];
    const args = [];
    if (filtru === "deschise") where.push(`c.status IN ('${DESCHISE.join("','")}')`);
    else if (filtru === "intarziate") {
      // Cardul „Cu termenul depasit" duce aici. E singurul filtru care nu e o
      // stare, ci o intrebare: ce e inca de lucrat si a trecut de data
      // promisa. Starile sunt aceleasi cu cele din numaratoarea de pe card
      // ("noua", "in_productie") — altfel cifra si lista ar fi spus lucruri
      // diferite, iar omul ar fi crezut una dintre ele.
      where.push("c.status IN ('noua','in_productie') AND c.data_livrare IS NOT NULL AND c.data_livrare <> '' AND c.data_livrare < ?");
      args.push(azi());
    } else if (filtru !== "toate") {
      where.push("c.status = ?");
      args.push(filtru);
    }
    if (cauta) {
      // Numele clientului e in DOUA locuri: `client_text`, scris pe comanda, si
      // `parteneri.nume`, cand comanda e legata de un partener. Lista afiseaza
      // numele partenerului cand exista — deci cautarea doar pe `client_text`
      // nu gasea exact randurile pe care omul le vedea pe ecran. Se cauta in
      // amandoua, plus reprezentantul, care si el e ori text ori utilizator.
      where.push(
        `(c.client_text ILIKE ? OR p.nume ILIKE ? OR c.tip_produs ILIKE ? OR c.caracteristici ILIKE ?
          OR c.initiator ILIKE ? OR c.reprezentant ILIKE ? OR u.nume ILIKE ? OR c.numar ILIKE ?)`
      );
      for (let i = 0; i < 8; i++) args.push(`%${cauta}%`);
    }
    const clauza = where.length ? "WHERE " + where.join(" AND ") : "";

    // Ordinea listei. Implicit: ultimele comenzi sus, dupa DATA PLASARII.
    //
    // Era `id DESC` — ultima adaugata prima. Merge cat timp comenzile se scriu
    // una cate una, dar un import din Excel le baga in ordinea din fisier, si
    // atunci id-ul nu mai are nicio legatura cu data: pe ecran ieseau
    // 19.10-016, -012, -013, -010. Acum se sorteaza dupa data plasarii, iar
    // id-ul ramane doar departajarea la egalitate, deci o comanda scrisa acum
    // tot urca prima intre cele de azi.
    const ORDINI = {
      plasare: "COALESCE(NULLIF(c.data_initiere, ''), '0000-00-00') DESC, c.id DESC",
      adaugare: "c.id DESC",
      livrare: "COALESCE(NULLIF(c.data_livrare, ''), '9999-99-99') ASC, c.id DESC",
      numar: "c.numar DESC NULLS LAST, c.id DESC",
      client: "COALESCE(NULLIF(p.nume, ''), c.client_text) ASC NULLS LAST, c.id DESC",
    };
    const ORDINI_ETICHETE = [
      ["plasare", "Ultimele plasate sus"],
      ["adaugare", "Ultimele adăugate sus"],
      ["livrare", "Cel mai apropiat termen sus"],
      ["numar", "După numărul comenzii"],
      ["client", "După client"],
    ];
    const ordine = ORDINI[String(ctx.query.ordine || "")] ? String(ctx.query.ordine) : "plasare";

    // Ultima comanda adaugata sta prima. Lista era ordonata dupa data
    // solicitata, iar o comanda scrisa acum, cu termen peste doua luni,
    // ateriza undeva la mijloc — omul care tocmai o introdusese o cauta pe
    // trei ecrane ca sa verifice ce a scris. Termenul se vede oricum pe
    // fiecare rand si se poate filtra; ordinea de intrare nu se putea
    // reconstitui din nimic.
    const comenzi = await db
      .prepare(
        `SELECT c.*, p.nume AS partener_nume, u.nume AS agent_nume FROM comenzi_productie c
         LEFT JOIN parteneri p ON p.id = c.partener_id
         LEFT JOIN utilizatori u ON u.id = c.agent_id
         ${clauza}
         ORDER BY ${ORDINI[ordine]}
         LIMIT 400`
      )
      .all(...args);

    // Adresa curentă, ca după schimbarea agentului să te întorci exact unde erai
    // — cu filtrul și căutarea puse, nu la începutul listei.
    const inapoi =
      "/productie?" + new URLSearchParams({ status: filtru, ordine, ...(cauta ? { q: cauta } : {}) }).toString();
    // Bucata de adresa care pastreaza cautarea si ordinea cand se apasa pe un card.
    const pastreaza = (cauta ? "&q=" + encodeURIComponent(cauta) : "") + "&ordine=" + ordine;

    // Utilajul pe care s-a alocat fiecare comandă.
    //
    // Cererea lui Vali, 27.10.2026: să se vadă în registru pe ce mașină merge
    // comanda — dar DOAR după ce a fost pusă pe „în producție". Până atunci,
    // o alocare e o intenție, nu un fapt: utilajul se mai schimbă de două ori
    // până pornește lotul, iar o coloană care arată mașini care se tot mută
    // n-ar mai fi crezută de nimeni.
    //
    // O comandă poate avea mai multe alocări (schimburi diferite, sau două
    // utilaje pe același flux): se scriu toate, o dată fiecare.
    const utilajePeComanda = new Map();
    if (comenzi.length) {
      const idsInProductie = comenzi.filter((c) => c.status === "in_productie").map((c) => Number(c.id)).filter(Boolean);
      if (idsInProductie.length) {
        const aloc = await db
          .prepare(
            `SELECT a.comanda_productie_id AS cid, u.cod, u.denumire
               FROM alocari_productie a
               JOIN utilaje u ON u.id = a.utilaj_id
              WHERE a.comanda_productie_id IN (${idsInProductie.join(",")})
              ORDER BY a.data, a.id`
          )
          .all()
          .catch(() => []);
        for (const a of aloc) {
          const cheie = Number(a.cid);
          if (!utilajePeComanda.has(cheie)) utilajePeComanda.set(cheie, []);
          const lista = utilajePeComanda.get(cheie);
          const text = a.cod ? a.cod + " · " + (a.denumire || "") : a.denumire || "";
          if (text && !lista.includes(text)) lista.push(text);
        }
      }
    }
    const utilajulComenzii = (c) => {
      if (c.status !== "in_productie") return "";
      const lista = utilajePeComanda.get(Number(c.id));
      if (!lista || !lista.length) {
        return '<span class="badge galben" title="Comanda e în producție, dar n-are încă nicio alocare pe utilaj">nealocată</span>';
      }
      return lista.map((t) => `<span class="cel-lung">${esc(t)}</span>`).join("<br>");
    };

    // Finalizările parțiale (Vali, 10.11.2026): comanda rămâne în producție,
    // dar sub starea ei scrie cât a plecat deja în depozit. Ca în
    // lib/stadiu-comanda.js, trimiteriPartiale: recepția preluată contează cu
    // ce a primit depozitul în stare bună, cealaltă cu ce a anunțat producția.
    const partialPe = new Map();
    const idsInLucru = comenzi.filter((c) => STARI_IN_LUCRU.includes(c.status)).map((c) => Number(c.id)).filter(Boolean);
    if (idsInLucru.length) {
      const rp = await db
        .prepare(
          `SELECT r.comanda_productie_id AS cid, r.id AS rid, COALESCE(rl.um, '') AS um,
                  CASE WHEN r.stare = 'finalizata'
                       THEN CASE WHEN rl.stare = 'primita' AND COALESCE(rl.conditie, 'bun') = 'bun' THEN COALESCE(rl.cantitate_primita, 0) ELSE 0 END
                       ELSE rl.cantitate_asteptata END AS cantitate
             FROM receptii r JOIN receptii_linii rl ON rl.receptie_id = r.id
            WHERE COALESCE(r.partiala, 0) = 1 AND r.stare <> 'anulata'
              AND r.comanda_productie_id IN (${idsInLucru.join(",")})
            ORDER BY r.id, rl.id`
        )
        .all()
        .catch(() => []);
      for (const x of rp) {
        const k = Number(x.cid);
        if (!partialPe.has(k)) partialPe.set(k, { receptii: new Set(), peUm: new Map() });
        const p = partialPe.get(k);
        p.receptii.add(Number(x.rid));
        // Bucățile și kilogramele nu se adună între ele: câte o sumă pe unitate.
        p.peUm.set(x.um, (p.peUm.get(x.um) || 0) + (Number(x.cantitate) || 0));
      }
    }
    const notaPartial = (c) => {
      const x = partialPe.get(Number(c.id));
      if (!x) return "";
      const n = x.receptii.size;
      return `<div class="mic nota-partial" title="Plecat în depozit prin ${n === 1 ? "o finalizare parțială" : n + " finalizări parțiale"}; restul e încă în lucru">parțial: ${[...x.peUm]
        .map(([um, v]) => esc(cantRo(v, um)))
        .join(" + ")} în depozit</div>`;
    };

    const contoare = await db.prepare("SELECT status, COUNT(*) AS n FROM comenzi_productie GROUP BY status").all();
    const cnt = Object.fromEntries(contoare.map((r) => [r.status, Number(r.n)]));
    const aziStr = azi();
    // "Depășit" doar pentru ce e încă de lucrat — o comandă finalizată dar
    // nefacturată nu mai e o problemă de producție, ci de facturare.
    //
    // Se numără în BAZĂ, nu în lista de pe ecran. Lista e deja filtrată și
    // tăiată la 400 de rânduri, deci cifra ar fi arătat „câte întârzieri
    // sunt printre comenzile pe care le vezi acum" — adică altceva de
    // fiecare dată când schimbai filtrul. Acum cardul e și buton, deci
    // trebuie să ducă fix la ce numără.
    const ACTIVE = ["noua", "in_productie"];
    const nrIntarziate = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM comenzi_productie
          WHERE status IN ('${ACTIVE.join("','")}')
            AND data_livrare IS NOT NULL AND data_livrare <> '' AND data_livrare < ?`
      )
      .get(aziStr);
    const intarziate = { length: Number((nrIntarziate && nrIntarziate.n) || 0) };

    // „Comenzi spre alocare": ce e deschis și n-a fost încă pus pe o mașină.
    // Stă DEASUPRA comenzilor în lucru fiindcă asta e întrebarea de dimineață
    // — nu „ce lucrăm", ci „ce n-are încă cine și pe ce să lucreze".
    const spre = await comenziSpreAlocare(30);

    // Cât din registrul de comenzi deschise își știe costul. E măsura
    // progresului spre „fiecare produs vine cu rețeta lui": câte comenzi sunt
    // legate de un produs care are rețetă, și cât costă marfa de pe ele.
    //
    // Se adună în JS, nu în SQL: fiecare comandă trece întâi prin aceeași
    // judecată ca pe pagina rețetei, iar o rețetă „de verificat — pare pe lot"
    // nu intră în total (lib/cost.js, costMarfaComenzi). Costul din rețetă e
    // deja doar marfa — salariile, transportul și energia puse pe lot de
    // contabilitate nu mai intră în el.
    const comenziDeschise = await db
      .prepare(
        `SELECT c.id, c.numar, c.cantitate, c.um, c.valoare_estimata, c.produs_id,
                pr.denumire AS produs, pr.cost_reteta, pr.pret_vanzare
           FROM comenzi_productie c
           LEFT JOIN produse pr ON pr.id = c.produs_id
          WHERE c.status IN ('${DESCHISE.join("','")}')`
      )
      .all()
      .catch(() => []);
    const acoperireCost = COST.costMarfaComenzi(
      comenziDeschise,
      comenziDeschise.some((c) => Number(c.cost_reteta) > 0) ? await COST.preturiReper() : new Map()
    );
    const deschiseN = acoperireCost.deschise;
    const cuRetetaN = acoperireCost.cuCost;
    const costDeschise = acoperireCost.cost;
    const lotN = acoperireCost.deVerificat.length;
    const lotPrimele = acoperireCost.deVerificat.slice(0, 3);
    // Comenzile clienților rămase „în producție" deși producția lor e gata
    // (puse pe „Finalizată" înainte de 05.11.2026). Doar adminul le vede și
    // le aduce la zi; vezi lib/stadiu-comanda.js.
    const inUrma = ctx.user && ctx.user.rol === "admin" ? await STADIU.ramaseInUrma().catch(() => []) : [];

    // Modificările cerute pe comenzi preluate în producție: sus, de revalidat
    // (Vali, 19.11.2026; lib/acord-productie.js).
    const ACP = require("../lib/acord-productie");
    const deRevalidat = require("../lib/acord-productie-html").deRevalidat({ user: ctx.user, cereri: await ACP.deRevalidat(), query: ctx.query });

    const body = `
      ${deRevalidat}
      ${ctx.query.ok ? `<p class="badge verde" style="display:inline-block;white-space:normal;max-width:760px;line-height:1.5">${esc(ctx.query.ok)}</p>` : ""}
      ${
        inUrma.length
          ? `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:900px;margin-bottom:12px">
               <strong>${inUrma.length} ${inUrma.length === 1 ? "comandă de client arată" : "comenzi de clienți arată"} încă „în producție”, deși producția lor e gata.</strong>
               Au fost puse pe „Finalizată” înainte ca starea să meargă singură mai departe.
               <div class="mic" style="margin:6px 0">${inUrma
                 .map((c) => `<a href="/comenzi/${c.id}">${esc(c.numar || "#" + c.id)}</a> ${esc(c.client || "")} (${c.productie.length} ${c.productie.length === 1 ? "comandă de producție" : "comenzi de producție"})`)
                 .join(" · ")}</div>
               <form method="post" action="/productie/adu-la-zi" class="inline-form">
                 <button class="btn small" type="submit">Du-le mai departe: „producție finalizată” și de preluat în depozit</button>
               </form>
             </div>`
          : ""
      }
      <div class="toolbar">
        <a href="/productie/noua" class="btn">+ Comandă nouă în producție</a>
        <a href="/productie/planificare" class="btn secondary">Planificare</a>
        <a href="/import" class="btn secondary">Import din Excel</a>
      </div>
      <div class="cards">
        ${/* Cifrele de sus sunt acum butoane. Vedeai „14 in productie" si
             trebuia sa cobori la filtru si sa alegi din lista aceeasi stare —
             numarul era deja raspunsul, doar ca nu ducea nicaieri. */ ""}
        ${STATUSURI.map(
          ([v, t]) =>
            `<a class="card card-filtru${filtru === v ? " activ" : ""}" href="/productie?status=${v}${pastreaza}"
                title="Arată doar comenzile cu starea asta">
               <div class="label">${esc(t)}</div><div class="value">${cnt[v] || 0}</div>
             </a>`
        ).join("")}
        <a class="card card-filtru${filtru === "intarziate" ? " activ" : ""}" href="/productie?status=intarziate${pastreaza}"
           title="Comenzi deschise cu data de livrare trecută">
          <div class="label">Cu termenul depășit</div>
          <div class="value" style="color:${intarziate.length ? "var(--danger)" : "inherit"}">${intarziate.length}</div>
        </a>
        <div class="card"><div class="label">Comenzi cu cost cunoscut</div>
          <div class="value">${cuRetetaN}<span class="mic"> din ${deschiseN} deschise</span></div>
          <div class="mic">restul n-au produs legat, produsul n-are rețetă${lotN ? " sau rețeta e de verificat" : ""}</div></div>
        <div class="card"><div class="label">Cost marfă, comenzi deschise</div>
          <div class="value">${money(costDeschise)}</div>
          <div class="mic">din rețete, doar materialele${lotN ? `, fără ${lotN} ${lotN === 1 ? "comandă" : "comenzi"} cu rețetă de verificat` : ""}</div></div>
      </div>
      ${
        lotN
          ? `<div class="detail-box retete-lot" style="border-left:4px solid var(--danger);margin:4px 0 14px">
               <strong>${lotN} ${lotN === 1 ? "comandă deschisă are" : "comenzi deschise au"} o rețetă care pare scrisă pe lot, nu pe bucată</strong>
               — costul ei pe bucată iese de câteva ori mai mare decât prețul de vânzare, așa că nu e adunat mai sus
               (ar fi adăugat ${money(acoperireCost.costDeVerificat)}). Repară rețeta și comanda intră singură în total.
               <ul style="margin:6px 0 0 18px;padding:0">
                 ${lotPrimele
                   .map(
                     (x) => `<li><a href="/productie/${x.id}">${esc(x.numar || "#" + x.id)}</a> —
                       <a href="/productie/retete/${x.produs_id}">${esc(x.produs || "rețeta")}</a>:
                       ${pret4(x.costBuc)} pe bucată, față de ${pret4(x.pretReper)} (${esc(x.sursaReper)}) —
                       de ${Math.round(x.ori).toLocaleString("ro-RO")} ori</li>`
                   )
                   .join("")}
                 ${lotN > lotPrimele.length ? `<li><a href="/productie/retete">încă ${lotN - lotPrimele.length} — vezi rețetele de verificat</a></li>` : ""}
               </ul>
             </div>`
          : ""
      }
      <form class="filtre" method="get" action="/productie">
        <input type="search" name="q" value="${esc(cauta)}" autofocus
               style="min-width:280px;flex:1 1 320px"
               placeholder="Caută după client, produs, număr, caracteristici, agent…">
        <select name="status" onchange="this.form.submit()">
          <option value="deschise"${filtru === "deschise" ? " selected" : ""}>Doar deschise</option>
          <option value="toate"${filtru === "toate" ? " selected" : ""}>Toate</option>
          <option value="intarziate"${filtru === "intarziate" ? " selected" : ""}>Cu termenul depășit</option>
          ${STATUSURI.map(([v, t]) => `<option value="${v}"${filtru === v ? " selected" : ""}>${esc(t)}</option>`).join("")}
        </select>
        <select name="ordine" onchange="this.form.submit()" title="Ordinea în care se văd comenzile">
          ${ORDINI_ETICHETE.map(
            ([v, t]) => `<option value="${v}"${ordine === v ? " selected" : ""}>${esc(t)}</option>`
          ).join("")}
        </select>
        <button class="btn small" type="submit">Filtrează</button>
        ${cauta ? `<a class="link-btn" href="/productie?status=${esc(filtru)}&ordine=${esc(ordine)}">Șterge căutarea</a>` : ""}
      </form>
      ${
        cauta
          ? `<p style="margin:-6px 0 10px;font-size:13px;color:var(--text-muted)">
               ${comenzi.length}${comenzi.length === 400 ? "+" : ""} ${comenzi.length === 1 ? "comandă" : "comenzi"}
               pentru „${esc(cauta)}". Caută și în numele partenerului legat, nu doar în clientul scris pe comandă.
             </p>`
          : ""
      }
      <form method="post" action="/productie/sterge" onsubmit="return confirm('Ștergi comenzile selectate? Nu se pot recupera.')">
      <div class="tabel-lat tabel-inghetat">
      ${table(
        ["<input type=\"checkbox\" onclick=\"document.querySelectorAll('.sel-cmd').forEach(c=>c.checked=this.checked)\">",
         "Nr. comandă", "Client", "Reprezentant", "Produs comandat", "Caracteristici produs",
         "Cantitate", "UM", "Tip ambalare", "Data plasare", "Data livrare", "Stare", "Utilaj",
         "DoC", "Fișă tehnică", "Facturat", "Rețetă", "Observații", ""],
        comenzi.map((c) => [
          `<input type="checkbox" class="sel-cmd" name="ids" value="${c.id}">`,
          `<a href="/productie/${c.id}">${esc(c.numar || c.id)}</a>`,
          c.partener_id ? `<a href="/parteneri/${c.partener_id}">${esc(c.partener_nume || c.client_text)}</a>` : esc(c.client_text || "—"),
          // Reprezentantul se citeste, nu se schimba de aici. Era o lista
          // derulanta pe fiecare rand: pe 400 de randuri inseamna 400 de liste
          // cu toti utilizatorii in ele, coloana cat jumatate de ecran, si un
          // click gresit la derulare schimba agentul unei comenzi fara ca
          // nimeni sa observe. Agentul se schimba din fisa comenzii, unde se
          // si vede ce schimbi. Vali, 26.10.2026: „reprezentant sa nu fie
          // editabil".
          esc(c.agent_nume || c.reprezentant || "—"),
          `<span class="cel-mediu" title="${esc(c.tip_produs || "")}">${esc(c.tip_produs || "—")}</span>`,
          `<span class="cel-lung" title="${esc(c.caracteristici || "")}">${esc(c.caracteristici || "")}</span>`,
          esc(c.cantitate || ""),
          esc(c.um || ""),
          esc(c.tip_ambalare || ""),
          esc(c.data_initiere || ""),
          c.data_livrare
            ? ["noua", "in_productie"].includes(c.status) && c.data_livrare < aziStr
              ? `<span class="badge rosu">${esc(c.data_livrare)}</span>`
              : esc(c.data_livrare)
            : "",
          // Starea SE schimba de aici. E singurul lucru pe care omul il
          // schimba des si pe multe comenzi deodata — pana acum trebuia sa
          // intre in fiecare fisa, sa schimbe, sa se intoarca, si tot asa.
          // Culoarea ramane, ca sa se vada dintr-o privire ce e unde.
          //
          // „Finalizată parțial…" nu e o stare: e o acțiune. Deschide pagina pe
          // care se scrie cât e gata, iar comanda rămâne în producție. Apare
          // doar la comenzile încă în lucru, imediat după „În producție".
          `<select class="sel-stare stare-${esc(c.status || "")}" data-stare="${c.id}"
                   title="Schimbă starea comenzii">
             ${STATUSURI.map(
               ([v, t]) =>
                 `<option value="${v}"${c.status === v ? " selected" : ""}>${esc(t)}</option>` +
                 (v === "in_productie" && STARI_IN_LUCRU.includes(c.status) ? `<option value="${PARTIAL}">Finalizată parțial…</option>` : "")
             ).join("")}
           </select>${notaPartial(c)}`,
          utilajulComenzii(c),
          esc(c.doc_emisa_txt || (c.doc_emisa ? "DA" : "")),
          esc(c.fisa_tehnica_txt || (c.fisa_tehnica ? "DA" : "")),
          esc(c.facturat || ""),
          `<span class="cel-lung">${esc(c.reteta || "")}</span>`,
          `<span class="cel-lung">${esc(c.observatii || "")}</span>`,
          `<a class="btn small" href="/productie/${c.id}/pdf" target="_blank" title="Fișa însoțitoare a lotului: operațiile, codurile de scanat la post, parametrii de măsurat">Fișă de lot</a>`,
        ]),
        // Optsprezece coloane pe un ecran de laptop inseamna ca denumirea
        // produsului intra pe trei randuri si clientul se taie. De aici se pot
        // ascunde cele care nu intereseaza si trage de marginea celorlalte;
        // alegerea se tine minte in browserul fiecaruia, nu pe firma.
        { coloane: "comenzi-productie" }
      )}
      </div>
      <div class="toolbar" style="margin-top:10px">
        <button class="btn secondary" type="submit">Șterge selectatele</button>
      </div>
      </form>
      <script>
      // DE CE NU UN FORMULAR ASCUNS, CUM ERA LA AGENT.
      //
      // Toate cele 400 de liste ar fi fost ale aceluiasi formular, toate cu
      // name="status". La trimitere plecau 400 de valori cu acelasi nume, iar
      // serverul citeste ultima — adica starea ultimului rand, scrisa peste
      // comanda pe care tocmai o schimbasei. Pe ecran arata ca „se schimba dar
      // nu ramane", exact ce a pait Vali pe 26.10.2026. Nu era o problema de
      // salvare: ruta scria corect, doar primea alta valoare.
      //
      // Aici pleaca doar randul atins, si abia dupa ce serverul confirma se
      // reincarca pagina. Daca scrierea pica, lista se pune la loc si omul
      // vede ca n-a mers, in loc sa creada ca s-a salvat.
      document.addEventListener("change", function (ev) {
        var s = ev.target.closest ? ev.target.closest("[data-stare]") : null;
        if (!s) return;
        var veche = s.dataset.veche || "";
        // Finalizarea parțială se face pe pagina ei: acolo se scrie cât e gata.
        // Lista rămâne pe starea de dinainte — comanda e tot în producție.
        if (s.value === "${PARTIAL}") {
          if (veche) s.value = veche;
          location.href = "/productie/" + encodeURIComponent(s.dataset.stare) + "/partial?inapoi=" + encodeURIComponent(location.pathname + location.search);
          return;
        }
        s.disabled = true;
        fetch("/productie/stare", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ comanda_id: s.dataset.stare, status: s.value }),
        })
          .then(function (r) {
            if (!r.ok) throw new Error(r.status);
            location.reload();
          })
          .catch(function () {
            s.disabled = false;
            if (veche) s.value = veche;
            alert("Starea nu s-a putut schimba. Încearcă din nou.");
          });
      });
      document.querySelectorAll("[data-stare]").forEach(function (s) { s.dataset.veche = s.value; });
      </script>
      ${sectiuneSpreAlocare(spre)}
      <form method="post" action="/productie/sterge-tot" class="inline-form" onsubmit="return confirm('Ștergi TOATE comenzile de producție? Folosește asta doar înainte de un reimport curat.')">
        <button class="link-btn danger" type="submit">Șterge toate comenzile (pentru reimport)</button>
      </form>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Comenzi producție (${comenzi.length})`, active: "/productie", body }));
  });

  // ---- Ștergere (selectiv sau tot — pentru reimport curat) ----------------
  // ---- Cereri venite din depozit ----------------------------------------
  // Depozitul cere marfă din producție când stocul nu acoperă o comandă.
  // Producția vede termenul cerut de agent și îl confirmă sau nu. La
  // confirmare, comanda de producție se deschide singură — n-o mai scrie
  // nimeni a doua oară.
  router.get("/productie/cereri", async (ctx) => {
    const cereri = await db
      .prepare(
        `SELECT a.*, p.denumire AS produs, ${UMC.SQL_UM} AS unitate_masura, c.numar AS comanda_numar, cl.nume AS client,
                c.data_livrare_promisa, c.data_livrare_ceruta
         FROM aprovizionari a
         JOIN produse p ON p.id = a.produs_id
         ${UMC.JOIN_UM}
         LEFT JOIN comenzi c ON c.id = a.comanda_id
         LEFT JOIN parteneri cl ON cl.id = c.partener_id
         WHERE a.sursa = 'productie'
         ORDER BY CASE a.status WHEN 'ceruta' THEN 0 WHEN 'confirmata' THEN 1 ELSE 2 END, a.id DESC
         LIMIT 200`
      )
      .all();
    const randuri = cereri.map((a) => {
      // Ce i s-a promis clientului. Termenul cerut de depozit ar trebui sa
      // vina de aici, dar a trecut prin mana unui om si poate fi altceva —
      // de-aia verificarea se face fata de comanda, nu fata de cerere.
      const dataClient = a.data_livrare_promisa || a.data_livrare_ceruta || null;
      const actiuni =
        a.status === "ceruta"
          ? `<form method="post" action="/productie/cereri/${a.id}/confirma" class="inline-form" style="gap:6px">
               <input type="hidden" name="termen" value="${esc(a.termen_cerut || azi())}">
               <button class="btn small" type="submit">Confirm ${esc(a.termen_cerut || azi())}</button>
             </form>
             <details style="margin-top:6px">
               <summary style="cursor:pointer;color:var(--danger);font-size:13px">Nu pot în termen</summary>
               <form method="post" action="/productie/cereri/${a.id}/confirma" style="margin-top:8px;display:grid;gap:6px;max-width:260px">
                 <label class="field" style="margin:0"><span style="font-size:12px">Când pot</span>
                   <input type="date" name="termen" required value="${esc(a.termen_cerut || azi())}"></label>
                 <label class="field" style="margin:0"><span style="font-size:12px">De ce</span>
                   <input name="motiv" required placeholder="ex. așteptăm granulă" maxlength="200"></label>
                 <button class="btn small" type="submit">Trimit alt termen</button>
               </form>
             </details>
             <details style="margin-top:6px" data-la-aprovizionare="${a.id}">
               <summary style="cursor:pointer;font-size:13px">Nu o producem noi → la aprovizionare</summary>
               <form method="post" action="/productie/cereri/${a.id}/la-aprovizionare" style="margin-top:8px;display:grid;gap:6px;max-width:260px">
                 <label class="field" style="margin:0"><span style="font-size:12px">De ce (opțional)</span>
                   <input name="motiv" placeholder="ex. nu e produsul nostru, se cumpără" maxlength="200"></label>
                 <button class="btn small secondary" type="submit">Trimite la aprovizionare</button>
               </form>
             </details>
             <form method="post" action="/productie/cereri/${a.id}/refuza" class="inline-form" style="margin-top:6px">
               <button class="link-btn danger" type="submit" style="font-size:12px">Nu putem face deloc</button>
             </form>`
          : a.status === "confirmata" && a.productie_id
            ? `<a class="btn small secondary" href="/productie/${a.productie_id}">Vezi comanda de producție</a>`
            : "";
      // Doua verificari diferite, si cea de-a doua e cea care conteaza:
      // productia poate confirma EXACT ce i s-a cerut — intern totul verde —
      // si tot sa depaseasca data promisa clientului, daca termenul cerut
      // era deja prea tarziu cand a plecat cererea din depozit.
      const cmp = T.compara(a.termen_cerut, a.termen_confirmat);
      const fataClient = a.termen_confirmat ? T.fataDeClient(a.termen_confirmat, dataClient) : null;
      const raspunsCelula =
        `${esc(a.termen_confirmat || "—")}` +
        (a.termen_confirmat && cmp.fel !== "confirmat"
          ? `<br><span class="badge ${cmp.culoare}" style="font-size:11px">${esc(cmp.eticheta)}</span>`
          : "") +
        (fataClient && fataClient.fel === "depaseste_clientul"
          ? `<br><span class="badge rosu" style="font-size:11px">${esc(fataClient.eticheta)}</span>`
          : "") +
        (a.raspuns && /motiv:/.test(String(a.raspuns))
          ? `<br><span style="font-size:11px;color:var(--text-muted)">${esc(String(a.raspuns).replace(/^.*motiv:\s*/, ""))}</span>`
          : "");
      const stare =
        a.status === "ceruta"
          ? '<span class="badge gri">așteaptă răspunsul producției</span>'
          : a.status === "confirmata"
            ? '<span class="badge albastru">confirmată</span>'
            : a.status === "gata"
              ? '<span class="badge albastru">gata, o preia depozitul</span>'
              : a.status === "refuzata"
                ? '<span class="badge rosu">refuzată</span>'
                : a.status === "primita"
                  ? '<span class="badge verde">intrată în stoc</span>'
                  : esc(a.status);
      return [
        esc(a.produs),
        `${a.cantitate} ${esc(a.unitate_masura || "")}`,
        a.comanda_id
          ? `<span data-filtru="${esc(a.client || a.comanda_numar || "#" + a.comanda_id)}">${esc(a.comanda_numar || "#" + a.comanda_id)}<br><span style="font-size:12px">${esc(a.client || "")}</span>` +
            (dataClient ? `<br><span style="font-size:11px;color:var(--text-muted)">promis clientului: ${esc(dataClient)}</span>` : "") + "</span>"
          : '<span data-filtru="pentru stoc">pentru stoc</span>',
        esc(a.termen_cerut || "—"),
        raspunsCelula,
        stare,
        actiuni,
      ];
    });
    const eroare = String(ctx.query.eroare || "");
    const body = `
      ${eroare ? `<p class="badge rosu" style="display:inline-block">${esc(eroare)}</p>` : ""}
      <p style="max-width:760px;color:var(--text-muted)">
        Ce cere depozitul de la producție, cu termenul pe care agentul l-a promis clientului. Dacă termenul se poate ține,
        confirmă-l — comanda de producție se deschide automat. Dacă nu, apasă „Nu pot în termen" și scrie când poți:
        comanda de producție se deschide tot, dar cu data ta, iar depozitul vede negru pe alb cu câte zile s-a mutat.
        Ce nu se produce la noi (sau nu se poate produce acum) se trimite cu „Nu o producem noi → la aprovizionare":
        cererea trece la Depozit · Aprovizionare, ca marfă de cumpărat de la un furnizor, cu același termen și legată de aceeași comandă.
        „Nu putem face deloc" e altceva și se folosește rar — acolo comanda de vânzare rămâne în listă fără nimic în
        spate și trebuie să se ocupe cineva de ea.
      </p>
      ${table(["Produs", "Cantitate", "Pentru comanda", "Termen cerut", "Răspunsul producției", "Stare", ""], randuri, { filtre: "productie-cereri" })}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Cereri din depozit", active: "/productie/cereri", body }));
  });

  router.post("/productie/cereri/:id/confirma", async (ctx) => {
    if (!ctx.user || !["admin", "productie", "depozit"].includes(ctx.user.rol)) return redirect(ctx.res, "/productie/cereri");
    const id = parseInt(ctx.params.id, 10);
    const a = await db.prepare("SELECT * FROM aprovizionari WHERE id = ?").get(id);
    if (!a || a.status !== "ceruta") return redirect(ctx.res, "/productie/cereri");

    // Raspunsul productiei: ori confirma termenul cerut, ori da altul. Daca
    // da unul mai tarziu, motivul e obligatoriu — peste doua saptamani
    // nimeni nu-si mai aminteste de ce s-a mutat, iar depozitul si agentul
    // raman cu o data schimbata si fara explicatie.
    const raspuns = T.validareRaspuns(ctx.body || {}, a.termen_cerut);
    if (raspuns.eroare) {
      return redirect(ctx.res, "/productie/cereri?eroare=" + encodeURIComponent(raspuns.eroare.slice(0, 200)));
    }
    const termen = raspuns.termen;
    // „id" era lipsa din SELECT, iar scrieLinii() scrie l.produs.id — deci
    // linia comenzii de productie se nastea cu produs_id gol. Acelasi fel de
    // greseala fusese deja prins o data pe randul parinte (vezi mai jos).
    const produs = await db.prepare("SELECT id, denumire, unitate_masura FROM produse WHERE id = ?").get(a.produs_id);
    // Unitatea în care s-a cerut: a cererii, altfel a liniei din comanda
    // clientului, abia apoi a produsului. Vali, 16.11.2026, comanda #107:
    // „Dacă a cerut kg, în comandă de ce apare în producție 160 rolă?" —
    // aici se lua mereu unitatea din nomenclator (lib/um-cerere.js).
    const linieClient = a.linie_id
      ? await db.prepare("SELECT um FROM comenzi_linii WHERE id = ?").get(a.linie_id).catch(() => null)
      : null;
    const umCerere = UMC.umCerere(a, linieClient, produs);
    const comanda = a.comanda_id
      ? await db
          .prepare("SELECT c.numar, c.partener_id, c.agent_id, c.moneda, c.curs_bnr, p.nume AS client FROM comenzi c LEFT JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?")
          .get(a.comanda_id)
      : null;

    // Câmpurile din registrul de comenzi, completate din ce ȘTIE deja ERP-ul.
    //
    // Până acum comanda de producție se năștea din cererea depozitului cu
    // jumătate de registru gol: fără reprezentant, fără valoare, fără
    // caracteristici. Producția o primea și nu știa nici al cui client e,
    // nici cât face — iar registrul pe care îl ține firma are exact
    // coloanele astea. Ce poate fi dedus se completează singur; ce scrie un
    // om (caracteristici, ambalare, DoC, fișă tehnică) rămâne gol, dar se
    // vede pe fișă că lipsește.
    const reprezentant = comanda ? await codPentruAgent(comanda.agent_id) : null;
    let valoareEstimata = null;
    if (a.comanda_id && a.produs_id) {
      const linie = await db
        .prepare("SELECT pret_unitar FROM comenzi_linii WHERE comanda_id = ? AND produs_id = ? LIMIT 1")
        .get(a.comanda_id, a.produs_id)
        .catch(() => null);
      // Valoarea estimată a comenzii de producție se ține în lei. Prețul unei
      // comenzi în valută trece în lei la cursul ei; fără curs rămâne nescrisă
      // — nu se trec euro drept lei.
      const pret = require("../lib/curs-comanda").pretInLei(linie && linie.pret_unitar, comanda || {});
      if (pret !== null && Number.isFinite(pret) && pret > 0) valoareEstimata = Math.round(pret * Number(a.cantitate || 0) * 100) / 100;
    }
    const numar = await numarComandaNou();
    const ins = await db
      .prepare(
        `INSERT INTO comenzi_productie (numar, initiator, initiator_id, reprezentant, agent_id, partener_id, client_text,
                                        tip_produs, cantitate, um, valoare_estimata,
                                        data_initiere, data_solicitata, data_propusa, data_livrare, status, sursa, comanda_id,
                                        aprovizionare_id, produs_id, observatii)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'noua', 'depozit', ?, ?, ?, ?) RETURNING id`
      )
      .run(
        numar,
        ctx.user.nume,
        ctx.user.id,
        reprezentant,
        comanda ? comanda.agent_id || null : null,
        comanda ? comanda.partener_id : null,
        comanda ? comanda.client : null,
        produs ? produs.denumire : null,
        String(a.cantitate),
        umCerere,
        valoareEstimata,
        azi(),
        a.termen_cerut || null,
        termen,
        termen,
        a.comanda_id || null,
        a.id,
        a.produs_id,
        comanda ? `Cerere din depozit pentru comanda ${comanda.numar || "#" + a.comanda_id}` : "Cerere din depozit, pentru stoc"
      );
    await db
      .prepare("UPDATE aprovizionari SET status = 'confirmata', termen_confirmat = ?, productie_id = ?, raspuns = ? WHERE id = ?")
      .run(
        termen,
        ins.lastInsertRowid,
        raspuns.motiv
          ? `${raspuns.comparatie.eticheta} de ${ctx.user.nume} — motiv: ${raspuns.motiv}`
          : `confirmat de ${ctx.user.nume}`,
        id
      );
    // Cine a cerut și agentul comenzii află pe loc (lib/anunturi.js).
    await require("../lib/anunturi").despreAprovizionare(a, ctx.user, { ce: "producția a confirmat termenul " + String(termen || "").split("-").reverse().join("."), detaliu: raspuns.motiv ? raspuns.comparatie.eticheta + " față de ce s-a cerut. Motivul: " + raspuns.motiv : "", legatura: "/depozit/aprovizionare" });
    if (a.comanda_id) {
      await db
        .prepare("UPDATE comenzi SET status = 'in_productie' WHERE id = ? AND status NOT IN ('facturata','livrata','anulata')")
        .run(a.comanda_id);
    }
    // Aici era un UPDATE care punea produs_id = produs.id. `produs` e citit
    // mai sus cu SELECT denumire, unitate_masura — fără id — deci scria
    // `undefined` peste valoarea bună pusă în INSERT, iar legătura cu
    // produsul se pierdea imediat ce se crea comanda. Dacă produsul fusese
    // între timp șters, rândul crăpa de tot. INSERT-ul pune deja a.produs_id,
    // care e corect, deci linia a fost scoasă.
    // O cerere din depozit e pentru un singur produs, dar se scrie ca linie, ca
    // să apară în tabelul de produse al comenzii ca toate celelalte.
    await scrieLinii(ins.lastInsertRowid, [
      // „completate" sunt caracteristicile scrise de om in formularul de
      // comanda noua. O cerere venita din depozit nu trece prin formularul
      // ala, deci nu are niciuna — lista goala, nu o variabila care nu
      // exista in acest scop. Asa cum era, handlerul arunca
      // „completate is not defined" si confirmarea nu mergea deloc.
      { produs, cantitate: String(a.cantitate), um: umCerere, completate: [] },
    ]);
    redirect(ctx.res, `/productie/${ins.lastInsertRowid}`);
  });

  // Producția nu face produsul ăsta: cererea merge la aprovizionare, ca marfă de cumpărat (Vali, 23.12.2026:
  // „comenzile din fulfillment pentru produse care nu sunt în stoc merg toate spre producție, doar că unele trebuie
  // la aprovizionare, nu le producem noi — producția să le poată direcționa direct la aprovizionare").
  // Doar cât e încă „cerută": odată confirmată are comandă de producție în spate.
  router.post("/productie/cereri/:id/la-aprovizionare", async (ctx) => {
    if (!ctx.user || !["admin", "productie", "depozit"].includes(ctx.user.rol)) return redirect(ctx.res, "/productie/cereri");
    const id = parseInt(ctx.params.id, 10);
    const a = await db.prepare("SELECT * FROM aprovizionari WHERE id = ?").get(id);
    if (!a || a.sursa !== "productie") return redirect(ctx.res, "/productie/cereri");
    if (a.status !== "ceruta" || a.productie_id)
      return redirect(ctx.res, "/productie/cereri?eroare=" + encodeURIComponent("Cererea e deja confirmată și are comandă de producție: nu se mai trimite la aprovizionare de aici."));
    const motiv = String((ctx.body && ctx.body.motiv) || "").trim().slice(0, 200);
    const nota = `trimisă la aprovizionare de producție (${ctx.user.nume}): nu se produce la noi${motiv ? " — motiv: " + motiv : ""}`;
    await db.prepare("UPDATE aprovizionari SET sursa = 'tert', furnizor_id = NULL, productie_id = NULL, termen_confirmat = NULL, raspuns = ? WHERE id = ? AND sursa = 'productie' AND status = 'ceruta'").run(nota, id);
    const mutata = await db.prepare("SELECT * FROM aprovizionari WHERE id = ?").get(id).catch(() => null);
    await require("../lib/anunturi").despreAprovizionare(mutata, ctx.user, { ce: "producția a trimis cererea la aprovizionare: produsul nu se face la noi", detaliu: motiv, legatura: "/depozit/aprovizionare" });
    redirect(ctx.res, "/productie/cereri");
  });

  router.post("/productie/cereri/:id/refuza", async (ctx) => {
    if (!ctx.user || !["admin", "productie", "depozit"].includes(ctx.user.rol)) return redirect(ctx.res, "/productie/cereri");
    await db
      .prepare("UPDATE aprovizionari SET status = 'refuzata', raspuns = ? WHERE id = ?")
      .run(`termen refuzat de ${ctx.user.nume}`, parseInt(ctx.params.id, 10));
    const refuzata = await db.prepare("SELECT * FROM aprovizionari WHERE id = ?").get(parseInt(ctx.params.id, 10)).catch(() => null);
    await require("../lib/anunturi").despreAprovizionare(refuzata, ctx.user, { ce: "producția a refuzat termenul cerut", legatura: "/depozit/aprovizionare" });
    redirect(ctx.res, "/productie/cereri");
  });

  // ---- Materie primă cerută de la depozit --------------------------------
  router.get("/productie/materie", async (ctx) => {
    const cereri = await db
      .prepare(
        `SELECT m.*, p.denumire AS produs FROM cereri_materie_prima m LEFT JOIN produse p ON p.id = m.produs_id
         ORDER BY CASE m.status WHEN 'ceruta' THEN 0 WHEN 'confirmata' THEN 1 ELSE 2 END, m.id DESC LIMIT 200`
      )
      .all();
    const produse = (await require("../lib/cod-vechi").pentruAles(await db.prepare("SELECT id, denumire FROM produse WHERE activ = 1 ORDER BY denumire LIMIT 6000").all())).map((p) =>
      Object.assign(p, { denumire: require("../lib/cod-vechi").cuEticheta(p.denumire, p) })
    );
    const comenzi = await db
      .prepare("SELECT id, numar FROM comenzi_productie WHERE status IN ('noua','in_productie') ORDER BY id DESC LIMIT 100")
      .all();
    const body = `
      <p style="max-width:760px;color:var(--text-muted)">
        Drumul invers: producția cere materie primă de la depozit. Depozitul validează cererea și dă un termen, la fel
        cum producția confirmă termenele care vin dinspre depozit.
      </p>
      <form method="post" action="/productie/materie" class="form" style="max-width:820px">
        <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:14px">
          <label class="field"><span>Produs din nomenclator</span>
            <select name="produs_id"><option value="">— altceva, scriu mai jos —</option>${produse
              .map((p) => `<option value="${p.id}">${esc(p.denumire)}</option>`)
              .join("")}</select>
          </label>
          <label class="field"><span>Cantitate</span><input type="number" step="0.001" name="cantitate" required></label>
          <label class="field"><span>UM</span><input name="um" value="kg"></label>
        </div>
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:14px">
          <label class="field"><span>Descriere (dacă nu e în nomenclator)</span><input name="descriere"></label>
          <label class="field"><span>Termen cerut</span><input type="date" name="termen_cerut"></label>
        </div>
        <label class="field"><span>Pentru comanda de producție</span>
          <select name="productie_id"><option value="">— fără legătură —</option>${comenzi
            .map((c) => `<option value="${c.id}">${esc(c.numar || "#" + c.id)}</option>`)
            .join("")}</select>
        </label>
        <label class="field"><span>Observații</span><input name="observatii"></label>
        <div class="form-actions"><button class="btn" type="submit">Cer materia primă</button></div>
      </form>
      ${table(
        ["Produs / descriere", "Cantitate", "Termen cerut", "Termen dat de depozit", "Stare", "Observații"],
        cereri.map((m) => [
          esc(m.produs || m.descriere || "—"),
          `${m.cantitate} ${esc(m.um || "")}`,
          esc(m.termen_cerut || "—"),
          esc(m.termen_confirmat || "—"),
          m.status === "ceruta"
            ? '<span class="badge gri">așteaptă depozitul</span>'
            : m.status === "confirmata"
              ? '<span class="badge albastru">confirmată</span>'
              : m.status === "primita"
                ? '<span class="badge verde">primită</span>'
                : m.status === "refuzata"
                  ? '<span class="badge rosu">refuzată</span>'
                  : esc(m.status),
          esc(m.observatii || ""),
        ])
      )}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Materie primă de la depozit", active: "/productie/materie", body }));
  });

  router.post("/productie/materie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const cant = Number(b.cantitate) || 0;
    if (cant <= 0) return redirect(ctx.res, "/productie/materie");
    await db
      .prepare(
        `INSERT INTO cereri_materie_prima (produs_id, descriere, cantitate, um, termen_cerut, status, cerut_de, productie_id, creata_la, observatii)
         VALUES (?, ?, ?, ?, ?, 'ceruta', ?, ?, ?, ?)`
      )
      .run(
        parseInt(b.produs_id, 10) || null,
        String(b.descriere || "").trim().slice(0, 300) || null,
        cant,
        String(b.um || "kg").slice(0, 20),
        String(b.termen_cerut || "") || null,
        ctx.user.nume,
        parseInt(b.productie_id, 10) || null,
        new Date().toISOString().slice(0, 19).replace("T", " "),
        String(b.observatii || "").trim().slice(0, 500) || null
      );
    redirect(ctx.res, "/productie/materie");
  });

  router.post("/productie/sterge", async (ctx) => {
    let ids = ctx.body.ids;
    if (!ids) return redirect(ctx.res, "/productie");
    if (!Array.isArray(ids)) ids = [ids];
    ids = ids.map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x));
    if (ids.length) await db.prepare(`DELETE FROM comenzi_productie WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
    redirect(ctx.res, "/productie");
  });

  router.post("/productie/sterge-tot", async (ctx) => {
    await db.prepare("DELETE FROM comenzi_productie").run();
    redirect(ctx.res, "/productie");
  });

  // ---- Creare -------------------------------------------------------------
  // Leagă de agenți comenzile intrate înainte ca legătura să existe, și
  // comenzile ale căror clienți nu erau încă în ERP. Se poate apăsa oricând:
  // atinge doar ce n-are încă legătură, deci a doua oară nu mai face nimic.
  // Util și după ce schimbi codul unui om — comenzile lui vechi rămân la
  // cine erau, dar cele nelegate se prind acum.
  // Schimbarea agentului direct din listă. Mută și clientul la noul agent
  // dacă n-avea deja alocare — altfel comanda ar fi a unuia și clientul a
  // altuia, iar pâlnia ar arăta două povești diferite.
  // Schimbarea starii direct din lista. Aceeasi validare ca pe fisa comenzii:
  // o stare care nu e in STATUSURI nu intra, oricine ar trimite formularul.
  router.post("/productie/stare", async (ctx) => {
    const inapoi = String((ctx.body && ctx.body.inapoi) || "/productie");
    const comandaId = parseInt((ctx.body && ctx.body.comanda_id) || 0, 10) || null;
    const stare = String((ctx.body && ctx.body.status) || "");
    const bun = STATUSURI.some(([v]) => v === stare);
    if (!comandaId || !bun) {
      if (!ctx.body.inapoi) return send(ctx.res, 400, "stare sau comandă greșită");
      return redirect(ctx.res, inapoi.startsWith("/") ? inapoi : "/productie");
    }
    const inainte = await db.prepare("SELECT status FROM comenzi_productie WHERE id = ?").get(comandaId);
    await db.prepare("UPDATE comenzi_productie SET status = ? WHERE id = ?").run(stare, comandaId);
    // Pana pe 05.11.2026 ruta asta schimba DOAR producția. Din lista se lucreaza
    // de fapt, deci „Finalizată" pusa aici nu ajungea nici la agent, nici la
    // depozit — doar fisa comenzii stia sa le anunte. Acum trece pe acelasi
    // drum ca fisa. O greseala acolo nu are voie sa strice schimbarea de
    // stare, care e deja scrisa: se scrie in log si gata.
    try {
      await STADIU.laSchimbareaProductiei(comandaId, inainte ? inainte.status : null, stare, { user: ctx.user });
    } catch (e) {
      console.error("[productie] nu am putut duce starea mai departe:", e.message);
    }
    // Chemata din lista, prin fetch, fara „inapoi": raspundem scurt, ca sa nu
    // trimitem o pagina intreaga pe care browserul o arunca oricum.
    if (!ctx.body.inapoi) {
      ctx.res.writeHead(204);
      return ctx.res.end();
    }
    redirect(ctx.res, inapoi.startsWith("/") ? inapoi : "/productie");
  });

  // Comenzile clienților rămase în urmă, aduse la zi de un admin.
  router.post("/productie/adu-la-zi", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/productie");
    const r = await STADIU.aduLaZi({ user: ctx.user });
    redirect(
      ctx.res,
      "/productie?ok=" +
        encodeURIComponent(
          `${r.comenzi} ${r.comenzi === 1 ? "comandă de client e" : "comenzi de clienți sunt"} acum „producție finalizată”; ` +
            `${r.receptii} ${r.receptii === 1 ? "recepție deschisă" : "recepții deschise"} la „De preluat din producție” în depozit.`
        )
    );
  });

  router.post("/productie/agent", async (ctx) => {
    const agentId = parseInt(ctx.body.agent_id, 10) || null;
    const comandaId = parseInt(ctx.body.comanda_id, 10) || null;
    const inapoi = String(ctx.body.inapoi || "/productie");
    if (!agentId || !comandaId) return redirect(ctx.res, inapoi);
    const u = await db.prepare("SELECT nume, cod_agent FROM utilizatori WHERE id = ?").get(agentId);
    if (!u) return redirect(ctx.res, inapoi);
    const c = await db.prepare("SELECT partener_id FROM comenzi_productie WHERE id = ?").get(comandaId);
    await db
      .prepare("UPDATE comenzi_productie SET agent_id = ?, reprezentant = ? WHERE id = ?")
      .run(agentId, String(u.cod_agent || "").trim() || initialeNume(u.nume), comandaId);
    if (c && c.partener_id) await alocaClientul(c.partener_id, agentId);
    redirect(ctx.res, inapoi.startsWith("/") ? inapoi : "/productie");
  });

  // „Leagă agenții și clienții" stătea în bara de sus din Producție, unde nu
  // avea ce căuta: nu atinge nicio comandă de producție ca atare, ci pune
  // agentul pe comenzi și creează clienții lipsă — treabă de CRM. Butonul a
  // trecut în Alocări (lângă „Alocă automat" și „Recalculează agentul"), unde
  // stau toate operațiile de agenți-clienți. Ruta a rămas aici fiindcă aici
  // sunt ajutoarele pe care le folosește (agentDinCod, alocaClientul,
  // partenerSauCreeaza); pagina de întoarcere vine din formular.
  router.post("/productie/leaga-agenti", async (ctx) => {
    const inapoiCerut = String((ctx.body && ctx.body.redirect) || "/alocari");
    const inapoiBaza = inapoiCerut.startsWith("/") ? inapoiCerut : "/alocari";
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, inapoiBaza);
    uitaAgentii();
    const fara = await db
      .prepare("SELECT id, reprezentant, client_text, partener_id, agent_id FROM comenzi_productie ORDER BY id")
      .all();
    const cache = new Map();
    let agenti = 0;
    let clienti = 0;
    let deja = 0;
    for (const c of fara) {
      let agentId = c.agent_id;
      if (!agentId) {
        agentId = await agentDinCod(c.reprezentant);
        if (agentId) {
          await db.prepare("UPDATE comenzi_productie SET agent_id = ? WHERE id = ?").run(agentId, c.id);
          agenti++;
        }
      } else deja++;
      if (!agentId) continue;
      if (c.partener_id) {
        await alocaClientul(c.partener_id, agentId);
      } else if (c.client_text) {
        const pid = await partenerSauCreeaza(c.client_text, agentId, cache);
        if (pid) {
          await db.prepare("UPDATE comenzi_productie SET partener_id = ? WHERE id = ?").run(pid, c.id);
          clienti++;
        }
      }
    }
    redirect(ctx.res, `${inapoiBaza}${inapoiBaza.includes("?") ? "&" : "?"}legat=${agenti}&clienti=${clienti}&aveau=${deja}`);
  });

  router.get("/productie/noua", async (ctx) => {
    // Toți clienții, nu doar ai agentului care completează: căutarea merge pe
    // toată baza, iar lângă fiecare firmă scrie al cui client e.
    const parteneri = await db
      .prepare("SELECT id, nume, cui, agent_id FROM parteneri WHERE tip IN ('client','ambele') ORDER BY nume LIMIT 5000")
      .all();
    // Produsele se iau din nomenclator, nu se mai scriu liber. Produse noi se
    // adaugă doar din Financiar → Produse, ca să nu se nască al treilea cod
    // pentru același articol direct din formularul de comandă.
    const produse = await require("../lib/cod-vechi").pentruAles(
      await db.prepare("SELECT id, cod, denumire, unitate_masura FROM produse WHERE activ = 1 ORDER BY denumire LIMIT 6000").all()
    );
    const caracToate = await db
      .prepare("SELECT * FROM produse_caracteristici WHERE activ = 1 ORDER BY produs_id, ordine, id")
      .all();
    const peProdus = {};
    for (const c of caracToate) {
      if (!peProdus[c.produs_id]) peProdus[c.produs_id] = [];
      peProdus[c.produs_id].push({
        id: c.id, denumire: c.denumire, tip: c.tip, unitate: c.unitate || "",
        valori: c.valori || "", obligatoriu: Number(c.obligatoriu) ? 1 : 0,
      });
    }
    const caracJson = JSON.stringify(peProdus).replace(/</g, "\\u003c");
    const umJson = JSON.stringify(Object.fromEntries(produse.map((p) => [p.id, p.unitate_masura || "buc"]))).replace(/</g, "\\u003c");
    const utilizatori = await db.prepare("SELECT id, nume, cod_agent FROM utilizatori WHERE activ = 1 ORDER BY nume").all();
    const nrNou = await numarComandaNou();
    const alesImplicit = ctx.user ? ctx.user.id : null;
    const daNuSelect = (nume) =>
      `<select name="${nume}"><option value=""></option><option value="DA">DA</option><option value="NU">NU</option><option value="NA">NA</option></select>`;

    const body = `
      <form class="form" method="post" action="/productie" style="max-width:860px">
        <div style="display:grid;grid-template-columns:200px 1fr;gap:14px">
          <label class="field">Nr. comandă<input name="numar" value="${esc(nrNou)}" required></label>
          <label class="field">Client${cautaClient({ nume: "client_nou" })}</label>
        </div>
        <p class="ajutor">Caută în toată baza, pe orice bucată din nume sau din CUI — inclusiv clienții colegilor, cu numele agentului scris dedesubt. Dacă firma nu e încă în ERP, scrii numele și se creează singură: partener nou, cu un lead convertit în spate, alocat agentului de mai jos.</p>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <label class="field">Reprezentant vânzări
            <select name="agent_id" required>
              ${utilizatori
                .map(
                  (u) =>
                    `<option value="${u.id}"${u.id === alesImplicit ? " selected" : ""}>${esc(u.nume)}${u.cod_agent ? ` (${esc(u.cod_agent)})` : ""}</option>`
                )
                .join("")}
            </select>
          </label>
          <label class="field">Tip ambalare<input name="tip_ambalare" placeholder="Ex: 6 role/pack, 500/cutie"></label>
        </div>

        <h2 style="margin:18px 0 4px;font-size:16px">Produsele comandate</h2>
        <p class="ajutor">O comandă poate avea mai multe produse. Fiecare cu cantitatea lui și cu caracteristicile lui — se aleg din nomenclator. Dacă articolul nu există încă, se adaugă din <a href="/produse/nou">Financiar → Produse</a>, nu de aici: așa nu mai apar două coduri pentru același lucru.</p>
        <div id="linii-produse"></div>
        <div class="form-actions" style="margin-top:4px">
          <button type="button" class="btn small secondary" id="adauga-produs">+ adaugă încă un produs</button>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
          <label class="field">Data plasare comandă<input type="date" name="data_initiere" value="${esc(azi())}"></label>
          <label class="field">Data livrare comandă<input type="date" name="data_livrare"></label>
          <label class="field">Stare comandă
            <select name="status">${STATUSURI.map(([v, t]) => `<option value="${v}"${v === "noua" ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>
          </label>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
          <label class="field">DoC emisă${daNuSelect("doc")}</label>
          <label class="field">Fișă tehnică emisă${daNuSelect("fisa")}</label>
          <label class="field">Facturat
            <select name="facturat"><option value=""></option><option value="Da">Da</option><option value="Nu">Nu</option></select>
          </label>
        </div>

        <label class="field">Valoare estimată (lei, opțional)<input name="valoare_estimata" inputmode="decimal" placeholder="Ex: 12500"></label>
        <p class="ajutor">Registrul n-are prețuri. Scrie aici cât crezi că valorează comanda și intră în „comisionul potențial" din pagina ta de comision. Se poate completa și mai târziu.</p>

        <label class="field">Rețetă / consum estimat<textarea name="reteta" rows="2" placeholder="Ex: 190 kg, LDPE-23, LLDPE-80, MB 4, Tape 15 role"></textarea></label>
        <label class="field">Observații<textarea name="observatii" rows="2"></textarea></label>
        <div class="form-actions"><button class="btn" type="submit">Înregistrează comanda</button> <a class="btn secondary" href="/productie">Renunță</a></div>
      </form>
      <p style="font-size:12px;color:var(--text-muted)">Sunt exact coloanele din registru. Numărul urmează formatul lui: ziua plus un contor.</p>
      ${cautaClientScript(randuriClienti(parteneri, utilizatori))}
      <script>
        // Liniile de produs ale comenzii.
        //
        // Fiecare linie are o CHEIE proprie (r0, r1, …), nu un index de poziție.
        // Caracteristicile se trimit ca "carac_<cheie>_<id>", deci ștergerea
        // liniei din mijloc nu amestecă valorile între produsele rămase — cu
        // indici de poziție, grosimea de la al treilea produs ar ajunge pe al
        // doilea, iar nimeni n-ar vedea asta până în atelier.
        (function () {
          var CARAC = ${caracJson};
          var UM = ${umJson};
          var OPTIUNI = ${JSON.stringify(
            '<option value="">— alege din nomenclator —</option>' +
              produse.map((p) => `<option value="${p.id}">${esc(p.denumire)}${p.cod ? ` (${esc(p.cod)})` : ""}${p.cod_vechi ? " — " + require("../lib/cod-vechi").ETICHETA : ""}</option>`).join("")
          ).replace(/</g, "\\u003c")};
          var zona = document.getElementById("linii-produse");
          var contor = 0;

          function caracteristici(cheie, produsId) {
            var lista = CARAC[produsId] || [];
            if (!produsId) return "";
            if (!lista.length)
              return '<p class="ajutor" style="margin:6px 0 0">Produsul nu are caracteristici definite. Se definesc pe fișa lui, din Financiar → Produse.</p>';
            var h = '<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border,#ddd)">' +
              '<div style="font-weight:600;margin-bottom:8px;font-size:13px">Caracteristicile produsului</div>' +
              '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">';
            for (var i = 0; i < lista.length; i++) {
              var c = lista[i];
              var et = c.denumire + (c.unitate ? " (" + c.unitate + ")" : "") + (c.obligatoriu ? " *" : "");
              var nume = "carac_" + cheie + "_" + c.id;
              var inp;
              if (c.tip === "lista") {
                var op = (c.valori || "").split("|").filter(Boolean)
                  .map(function (v) { return '<option value="' + v.replace(/"/g, "&quot;") + '">' + v + "</option>"; }).join("");
                inp = '<select name="' + nume + '"' + (c.obligatoriu ? " required" : "") + '><option value="">—</option>' + op + "</select>";
              } else if (c.tip === "numar") {
                inp = '<input name="' + nume + '" inputmode="decimal"' + (c.obligatoriu ? " required" : "") + ">";
              } else {
                inp = '<input name="' + nume + '"' + (c.obligatoriu ? " required" : "") + ">";
              }
              h += '<label class="field">' + et + inp + "</label>";
            }
            return h + "</div></div>";
          }

          function adauga() {
            var cheie = "r" + contor++;
            var rand = document.createElement("div");
            rand.className = "detail-box linie-produs";
            rand.style.cssText = "margin:0 0 10px";
            rand.dataset.cheie = cheie;
            rand.innerHTML =
              '<input type="hidden" name="linie_cheie[]" value="' + cheie + '">' +
              '<div style="display:grid;grid-template-columns:1fr 150px 90px 36px;gap:12px;align-items:end">' +
                '<label class="field">Produs<select name="linie_produs[]" class="alege-produs" required>' + OPTIUNI + "</select></label>" +
                '<label class="field">Cantitate<input name="linie_cantitate[]" required placeholder="Ex: 15000"></label>' +
                '<label class="field">UM<input name="linie_um[]" value="buc"></label>' +
                '<button type="button" class="link-btn danger scoate-linie" title="Scoate produsul" style="padding-bottom:8px">×</button>' +
              "</div>" +
              '<div class="zona-carac"></div>';
            zona.appendChild(rand);
            innoiesteScoaterea();
          }

          // Butonul de scos apare doar când sunt cel puțin două produse: o
          // comandă fără niciun produs n-are sens, iar un × care golește tot
          // formularul e o capcană.
          function innoiesteScoaterea() {
            var randuri = zona.querySelectorAll(".linie-produs");
            for (var i = 0; i < randuri.length; i++) {
              randuri[i].querySelector(".scoate-linie").style.visibility = randuri.length > 1 ? "visible" : "hidden";
            }
          }

          zona.addEventListener("change", function (e) {
            if (!e.target.classList || !e.target.classList.contains("alege-produs")) return;
            var rand = e.target.closest(".linie-produs");
            rand.querySelector(".zona-carac").innerHTML = caracteristici(rand.dataset.cheie, e.target.value);
            var um = rand.querySelector('input[name="linie_um[]"]');
            if (um && UM[e.target.value]) um.value = UM[e.target.value];
          });
          zona.addEventListener("click", function (e) {
            if (!e.target.classList || !e.target.classList.contains("scoate-linie")) return;
            var rand = e.target.closest(".linie-produs");
            if (zona.querySelectorAll(".linie-produs").length > 1) rand.remove();
            innoiesteScoaterea();
          });
          document.getElementById("adauga-produs").addEventListener("click", adauga);
          adauga();
        })();
      </script>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Comandă nouă în producție", active: "/productie", body }));
  });

  router.post("/productie", async (ctx) => {
    const b = ctx.body;
    const agentId = parseInt(b.agent_id, 10) || (ctx.user ? ctx.user.id : null);
    // Clientul: fie ales din listă, fie scris de mână. Dacă e scris și nu-l
    // avem, se creează — cu lead-ul lui, ca să nu apară un partener din senin.
    const numeClient = String(b.client_nou || "").trim();
    const cache = new Map();
    let partenerId = parseInt(b.partener_id, 10) || null;
    if (!partenerId && numeClient) partenerId = await partenerSauCreeaza(numeClient, agentId, cache);
    else if (partenerId) await alocaClientul(partenerId, agentId);

    const p = partenerId ? await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(partenerId) : null;
    const agent = agentId ? await db.prepare("SELECT nume, cod_agent FROM utilizatori WHERE id = ?").get(agentId) : null;
    const numar = String(b.numar || "").trim() || (await numarComandaNou());
    const livrare = String(b.data_livrare || "") || null;
    const stare = String(b.status || "noua").trim() || "noua";

    const nuMerge = (mesaj) =>
      send(
        ctx.res,
        400,
        layout({
          user: ctx.user,
          title: "Comanda nu se poate înregistra",
          active: "/productie",
          body: `<p>${esc(mesaj)}</p><p><a class="btn secondary" href="/productie/noua">Înapoi la formular</a></p>`,
        })
      );

    // Produsele vin din nomenclator, oricâte ar fi. Fără niciunul nu se
    // înregistrează comanda: altfel se întorc codurile scrise de mână pe care
    // tocmai le-am unificat.
    //
    // `linie_cheie[]` ține cheia fiecărui rând din formular, ca valorile
    // caracteristicilor să rămână lipite de produsul lor chiar dacă s-a șters
    // un rând din mijloc. Formularul vechi, cu un singur `produs_id`, e
    // acceptat în continuare — un ecran rămas deschis nu trebuie să dea 400.
    const linii = await citesteLinii(b);
    if (linii.eroare) return nuMerge(linii.eroare);
    if (!linii.lista.length)
      return nuMerge("Alege cel puțin un produs din nomenclator. Dacă articolul nu există, adaugă-l întâi din Financiar → Produse.");

    // Coloanele plate de pe comandă rămân umplute: vreo douăzeci de locuri le
    // citesc direct (comision, utilaje, rapoarte, punte). `tip_produs` adună
    // denumirile, iar cantitatea și UM sunt ale PRIMEI linii — restul se văd
    // în tabelul de produse de pe comandă.
    const prima = linii.lista[0];
    const denumiri = linii.lista.map((l) => l.produs.denumire).join(" + ").slice(0, 300);
    const rezumat =
      linii.lista
        .map((l) => {
          const c = l.completate.map(({ c: k, val }) => `${k.denumire}: ${val}${k.unitate ? " " + k.unitate : ""}`).join(", ");
          return linii.lista.length > 1 ? `${l.produs.denumire}${c ? " — " + c : ""}` : c;
        })
        .filter(Boolean)
        .join("; ") || null;

    const ins = await db
      .prepare(
        `INSERT INTO comenzi_productie (numar, initiator, initiator_id, reprezentant, agent_id, partener_id, client_text, tip_produs, caracteristici, cantitate, um, tip_ambalare, data_initiere, data_livrare, data_solicitata, data_finalizare, status, doc_emisa, fisa_tehnica, doc_emisa_txt, fisa_tehnica_txt, facturat, valoare_estimata, observatii, reteta, sursa)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual') RETURNING id`
      )
      .run(
        numar,
        ctx.user ? ctx.user.nume : null,
        ctx.user ? ctx.user.id : null,
        agent ? String(agent.cod_agent || "").trim() || initialeNume(agent.nume) : null,
        agentId,
        partenerId,
        p ? p.nume : numeClient || null,
        denumiri,
        rezumat,
        prima.cantitate,
        prima.um,
        String(b.tip_ambalare || "").trim() || null,
        String(b.data_initiere || "") || azi(),
        livrare,
        livrare,
        ["finalizata", "facturata"].includes(stare) ? livrare : null,
        stare,
        daNu(b.doc),
        daNu(b.fisa),
        String(b.doc || "").trim() || null,
        String(b.fisa || "").trim() || null,
        String(b.facturat || "").trim() || null,
        Number(String(b.valoare_estimata || "").replace(/\s/g, "").replace(",", ".")) || null,
        String(b.observatii || "").trim() || null,
        String(b.reteta || "").trim() || null
      );
    const comandaId = ins.lastInsertRowid;
    await db.prepare("UPDATE comenzi_productie SET produs_id = ? WHERE id = ?").run(prima.produs.id, comandaId);
    await scrieLinii(comandaId, linii.lista);
    redirect(ctx.res, `/productie/${comandaId}`);
  });

  // FIȘA ÎNSOȚITOARE DE LOT ------------------------------------------------
  //
  // Ce se tipărește și pleacă cu marfa prin hală: operațiile, cu câte un cod
  // de bare de scanat la fiecare post, parametrii ceruți lângă casetele goale
  // pentru cei realizați, și cantitățile bune/rebut pe fiecare operație.
  //
  // Aici se adună doar datele — comanda, produsele, caracteristicile, fluxul
  // tehnologic, alocarea. Desenul fișei stă în lib/fisa-lot.js, ca să poată fi
  // tipărită o fișă de probă dintr-un test, fără bază de date.
  router.get("/productie/:id/pdf", async (ctx) => {
    const c = await db
      .prepare(
        `SELECT c.*, p.nume AS partener_nume, p.cui AS partener_cui, u.nume AS agent_nume
           FROM comenzi_productie c
           LEFT JOIN parteneri p ON p.id = c.partener_id
           LEFT JOIN utilizatori u ON u.id = c.agent_id
          WHERE c.id = ?`
      )
      .get(ctx.params.id);
    if (!c) return send(ctx.res, 404, "Comanda nu există.");

    // O comandă cu mai multe produse are o singură fișă, dar toate produsele pe
    // ea: dacă fișa ar arăta doar primul, restul s-ar produce din memorie.
    const liniiPdf = await db
      .prepare(
        `SELECT l.*, p.cod AS produs_cod FROM comenzi_productie_linii l
           LEFT JOIN produse p ON p.id = l.produs_id
          WHERE l.comanda_id = ? ORDER BY l.ordine, l.id`
      )
      .all(ctx.params.id);
    const caracPdf = await db
      .prepare("SELECT denumire, valoare, unitate, linie_id FROM comenzi_productie_caracteristici WHERE comanda_id = ? ORDER BY id")
      .all(ctx.params.id);

    const f = await fluxulComenzii(c, liniiPdf);

    const aloc = await db
      .prepare(
        `SELECT a.*, u.denumire AS utilaj, u.cod AS utilaj_cod
           FROM alocari_productie a LEFT JOIN utilaje u ON u.id = a.utilaj_id
          WHERE a.comanda_productie_id = ? ORDER BY a.data, a.ora_start`
      )
      .all(c.id);
    const ora = (v) => {
      const n = Number(v || 0);
      const h = Math.floor(n);
      const m = Math.round((n - h) * 60);
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    };
    const alocari = [];
    for (const a of aloc) {
      const r = await db
        .prepare("SELECT r.nume FROM alocari_resurse ar JOIN resurse r ON r.id = ar.resursa_id WHERE ar.alocare_id = ?")
        .all(a.id);
      alocari.push({
        data: a.data || "",
        interval: `${ora(a.ora_start)}–${ora(Number(a.ora_start) + Number(a.ore || 0))}`,
        utilaj: [a.utilaj_cod, a.utilaj].filter(Boolean).join(" · ") || "—",
        cantitate: a.cantitate,
        oameni: r.map((x) => x.nume).join(", "),
      });
    }

    // CINE LUCREAZĂ LA FIECARE POST ------------------------------------------
    //
    // Fluxul scrie „UT10|UT11" — două mașini alternative. Pe hârtie, în hală,
    // asta nu ajută pe nimeni: omul trebuie să știe pe CARE din două merge
    // lotul lui. Dacă s-a făcut alocarea, fișa ia utilajul ales de acolo.
    //
    // Și, lângă el, cine are voie să-l lucreze. Lista vine din competențele
    // scrise pe oameni (Producție → Resurse), aceleași pe care le filtrează
    // pagina de alocare. Fără ea, fișa ajunge la un post unde nu e nimeni
    // calificat, iar asta se descoperă la șase dimineața.
    const toateUtilajele = await db.prepare("SELECT id, cod, denumire FROM utilaje WHERE activ = 1").all().catch(() => []);
    const utilajDupaCod = new Map(toateUtilajele.map((u) => [String(u.cod || "").toUpperCase(), u]));

    const competente = await db
      .prepare(
        `SELECT rc.utilaj_id, rc.nivel, r.nume
           FROM resurse_competente rc JOIN resurse r ON r.id = rc.resursa_id
          WHERE r.activ = 1 ORDER BY rc.nivel DESC, r.nume`
      )
      .all()
      .catch(() => []);
    const potLucra = new Map();
    for (const x of competente) {
      const k = Number(x.utilaj_id);
      if (!potLucra.has(k)) potLucra.set(k, []);
      // Cine abia învață se scrie, dar se vede că învață — altfel ajunge singur
      // pe mașină într-o tură de noapte.
      potLucra.get(k).push(x.nume + (Number(x.nivel) === 1 ? " (învață)" : ""));
    }

    // Pe ce utilaje chiar s-a alocat comanda, cu oamenii puși pe fiecare.
    const alocatPeUtilaj = new Map();
    for (const a of aloc) {
      if (!a.utilaj_id) continue;
      const k = Number(a.utilaj_id);
      if (!alocatPeUtilaj.has(k)) alocatPeUtilaj.set(k, { utilaj: a, oameni: [] });
      const r = await db
        .prepare("SELECT r.nume FROM alocari_resurse ar JOIN resurse r ON r.id = ar.resursa_id WHERE ar.alocare_id = ?")
        .all(a.id);
      for (const om of r) {
        if (!alocatPeUtilaj.get(k).oameni.includes(om.nume)) alocatPeUtilaj.get(k).oameni.push(om.nume);
      }
    }

    const MAX_NUME = 6;
    const pasiCuOameni = f.pasi.map((p) => {
      // „UT10|UT11" → cele două utilaje candidate; un cod simplu → unul singur.
      const coduri = String(p.utilaj_cod || "")
        .split("|")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      let candidati = coduri.map((cod) => utilajDupaCod.get(cod)).filter(Boolean);
      if (!candidati.length && p.utilaj_id) {
        const u = toateUtilajele.find((x) => Number(x.id) === Number(p.utilaj_id));
        if (u) candidati = [u];
      }

      // Dintre candidați, cel pe care chiar s-a alocat comanda. Dacă pasul are
      // oricum un singur utilaj, el e „ales" doar când există o alocare pe el —
      // altfel am minți spunând că s-a hotărât ceva ce nu s-a hotărât.
      const peCareSAlocat = candidati.filter((u) => alocatPeUtilaj.has(Number(u.id)));
      const ales = peCareSAlocat.length === 1 ? peCareSAlocat[0] : null;

      const pentru = ales ? [ales] : candidati;
      const nume = [];
      for (const u of pentru) for (const n of potLucra.get(Number(u.id)) || []) if (!nume.includes(n)) nume.push(n);
      const alocati = ales ? (alocatPeUtilaj.get(Number(ales.id)) || {}).oameni || [] : [];
      const ramasi = nume.filter((n) => !alocati.includes(n));

      return Object.assign({}, p, {
        ales: ales ? [ales.cod, ales.denumire].filter(Boolean).join(" · ") : null,
        alocati,
        operatori: ramasi.slice(0, MAX_NUME),
        altiiCalificati: Math.max(0, ramasi.length - MAX_NUME),
      });
    });

    // Unitatea de la finalul fișei — bucăți la pungi, kilograme la folie
    // debitată. Până la confecționare se lucrează oricum folie, deci kg.
    const umFinal =
      (liniiPdf[0] && unitate(liniiPdf[0].cantitate, liniiPdf[0].um)) || unitate(c.cantitate, c.um) || "buc";
    const operatii = FL.operatii(pasiCuOameni, { um: umFinal });

    // Materia primă aleasă pe comandă și furnizorul ei, ca omul de la post să
    // știe ce material ia din depozit.
    const materiePdf = { nume: await FC.materiileText(c), cod: "" };
    // Ce știe deja ERP-ul se scrie pe fișă, nu se copiază de mână (14.12.2026):
    // lotul și documentul materiei, destinatarul, ambalarea. Vezi lib/fisa-lot-completari.js.
    const auto = await require("../lib/fisa-lot-completari").completari(c, await FC.materiileComenzii(c)).catch(() => ({ completari: [], furnizor: "" }));
    const furnizorPdf = materiePdf.nume ? (await FC.furnizorulComenzii(c)) || auto.furnizor : "";

    const html = FL.fisa({
      comanda: c,
      materieText: materiePdf.nume
        ? materiePdf.nume + (materiePdf.cod ? ` (${materiePdf.cod})` : "") + (furnizorPdf ? ` · supplier / furnizor: ${furnizorPdf}` : "")
        : "",
      linii: liniiPdf,
      caracteristici: caracPdf,
      completari: auto.completari,
      operatii,
      alocari,
      lot: FL.codLot(c),
      tiparitLa: new Date().toISOString().slice(0, 10),
      proces: f.flux ? "REALIZARE " + String(f.flux.denumire || f.flux.cod).toUpperCase() : "PRODUCȚIE",
      procesEn: FL.procesEnglez(f.flux),
      fluxText: f.flux
        ? `${f.flux.cod} · ${f.flux.denumire || ""}${f.cum ? ` (${f.cum})` : ""}`
        : "no routing set — choose it on the order",
    });
    send(ctx.res, 200, dateleInText(html));
  });

  router.get("/productie/:id", async (ctx) => {
    const c = await db
      .prepare("SELECT c.*, p.nume AS partener_nume, u.nume AS agent_nume FROM comenzi_productie c LEFT JOIN parteneri p ON p.id = c.partener_id LEFT JOIN utilizatori u ON u.id = c.agent_id WHERE c.id = ?")
      .get(ctx.params.id);
    if (!c) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsită", active: "/productie", body: "<p>Comanda nu există.</p>" }));

    const utilizatoriComanda = await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1 ORDER BY nume").all();
    const fluxuriLista = await db.prepare("SELECT id, cod, denumire FROM fluxuri WHERE activ = 1 ORDER BY cod").all();
    // Unde e marfa după producție: recepția din depozit și comanda clientului.
    // Producția vede aici că „Finalizată" a ajuns mai departe, fără să sune.
    const receptia = c.receptie_id
      ? await db.prepare("SELECT id, numar, stare, finalizata_la, primita_de FROM receptii WHERE id = ?").get(c.receptie_id).catch(() => null)
      : null;
    const vanzarea = c.comanda_id
      ? await db.prepare("SELECT id, numar, status, branding FROM comenzi WHERE id = ?").get(c.comanda_id).catch(() => null)
      : null;

    // Costul comenzii, din rețeta produsului. Registrul de comenzi n-are
    // prețuri, dar rețeta știe din ce e făcut produsul — deci costul comenzii
    // se poate ști din prima zi, nu după ce se închide luna. Când produsul de
    // pe comandă nu e legat de unul din catalog, încercăm o potrivire după
    // denumire; dacă nici aia nu iese, spunem pe față că nu se poate calcula.
    let produsComanda = null;
    const caracComanda = await db
      .prepare("SELECT denumire, valoare, unitate, linie_id FROM comenzi_productie_caracteristici WHERE comanda_id = ? ORDER BY id")
      .all(ctx.params.id);
    // Produsele comenzii. Comenzile de dinainte de linii n-au niciunul — pentru
    // ele rămâne valabil ce scrie în coloanele plate ale comenzii.
    const liniiComanda = await db
      .prepare(
        `SELECT l.*, p.cod AS produs_cod FROM comenzi_productie_linii l
           LEFT JOIN produse p ON p.id = l.produs_id
          WHERE l.comanda_id = ? ORDER BY l.ordine, l.id`
      )
      .all(ctx.params.id);
    const caracPeLinie = {};
    for (const x of caracComanda) {
      const k = x.linie_id === null || x.linie_id === undefined ? "fara" : String(x.linie_id);
      if (!caracPeLinie[k]) caracPeLinie[k] = [];
      caracPeLinie[k].push(x);
    }
    if (c.produs_id) {
      produsComanda = await db
        .prepare("SELECT id, denumire, unitate_masura, cost_reteta, cost_reteta_lipsa, pret_vanzare FROM produse WHERE id = ?")
        .get(c.produs_id)
        .catch(() => null);
    }
    if (!produsComanda && c.tip_produs) {
      produsComanda = await db
        .prepare("SELECT id, denumire, unitate_masura, cost_reteta, cost_reteta_lipsa, pret_vanzare FROM produse WHERE LOWER(TRIM(denumire)) = LOWER(TRIM(?)) LIMIT 1")
        .get(String(c.tip_produs))
        .catch(() => null);
    }
    const costPeBucata = produsComanda ? Number(produsComanda.cost_reteta) || 0 : 0;
    const cantComanda = COST.cantitateComanda(c.cantitate, c.um);
    const costComanda = costPeBucata * cantComanda;
    // Aceeași judecată ca pe pagina rețetei și pe cardul din /productie: o
    // rețetă care iese de peste trei ori prețul de vânzare e scrisă pe lot, iar
    // costul ei înmulțit cu cantitatea comenzii nu e o cifră reală.
    const reperComanda =
      costPeBucata > 0
        ? COST.pretReperProdus(
            await COST.preturiReper(produsComanda.id),
            produsComanda.id,
            produsComanda.pret_vanzare,
            Number(c.valoare_estimata) > 0 && cantComanda > 0 ? Number(c.valoare_estimata) / cantComanda : 0
          )
        : { pret: 0, sursa: "" };
    const verdictComanda = COST.verdictReteta(costPeBucata, reperComanda.pret);
    const retetaPeLot = verdictComanda.cheie === "prea_mare";

    // Legarea comenzii de un produs din catalog. Fără ea, comanda n-are de
    // unde să-și ia rețeta, deci nici costul. Căutăm cu ce scrie omul în
    // caseta de căutare, iar dacă n-a scris nimic pornim de la denumirea
    // produsului de pe comandă — de cele mai multe ori aia e și căutarea bună.
    const cautaProdus = String(ctx.query.produs || "").trim() || String(c.tip_produs || "").trim();
    let candidati = [];
    if (cautaProdus) {
      candidati = await db
        .prepare(
          `SELECT id, cod, denumire, cost_reteta FROM produse
            WHERE denumire ILIKE ? OR cod ILIKE ?
            ORDER BY CASE WHEN LOWER(TRIM(denumire)) = LOWER(TRIM(?)) THEN 0
                          WHEN denumire ILIKE ? THEN 1 ELSE 2 END,
                     CASE WHEN COALESCE(cost_reteta, 0) > 0 THEN 0 ELSE 1 END,
                     LENGTH(denumire), denumire
            LIMIT 25`
        )
        .all(`%${cautaProdus}%`, `%${cautaProdus}%`, cautaProdus, `${cautaProdus}%`)
        .catch(() => []);
    }
    const legatDeja = Boolean(c.produs_id);
    const alegeProdus = `
      <details class="lega-produs"${legatDeja ? "" : " open"} style="margin-top:12px;border:1px solid var(--border);border-radius:8px;padding:10px 12px">
        <summary style="cursor:pointer;font-weight:600">${legatDeja ? "Schimbă produsul din catalog" : "Leagă comanda de un produs din catalog"}</summary>
        <p class="mic" style="margin:8px 0 10px">
          Produsul din catalog e cel care ține rețeta. Odată legat, costul comenzii se știe din prima zi,
          nu după ce se închide luna.
        </p>
        <form method="get" action="/productie/${c.id}" class="filtre" style="margin:0 0 10px">
          <input type="search" name="produs" value="${esc(cautaProdus)}" placeholder="Caută în catalog…" style="min-width:260px">
          <button class="btn small" type="submit">Caută</button>
        </form>
        ${
          candidati.length
            ? `<form method="post" action="/productie/${c.id}/leaga-produs">
                 <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px;max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:8px">
                   ${candidati
                     .map(
                       (p) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:0;font-size:13px">
                         <input type="radio" name="produs_id" value="${p.id}"${Number(p.id) === Number(c.produs_id) ? " checked" : ""}>
                         <span>${esc(p.denumire)}<br><span class="mic">${esc(p.cod || "fără cod")}${Number(p.cost_reteta) > 0 ? ` · are rețetă, ${money(Number(p.cost_reteta))}/buc` : " · fără rețetă"}</span></span>
                       </label>`
                     )
                     .join("")}
                 </div>
                 <div class="form-actions" style="margin-top:10px"><button class="btn" type="submit">Leagă produsul</button></div>
               </form>`
            : `<p class="mic">Nimic în catalog pentru „${esc(cautaProdus || "—")}".</p>`
        }
        ${
          String(c.tip_produs || "").trim()
            ? `<form method="post" action="/productie/${c.id}/creeaza-produs" style="margin-top:6px">
                 <button class="btn secondary small" type="submit">Creează „${esc(String(c.tip_produs).slice(0, 60))}" în catalog și leagă-l</button>
                 <span class="mic"> — apoi îi scrii rețeta.</span>
               </form>`
            : ""
        }
      </details>`;

    // Fluxul de producție și utilajul fiecărei etape (Vali, 07.12.2026;
    // lib/flux-etape.js): se aleg ÎNAINTE de alocarea pe utilaj.
    const FE = require("../lib/flux-etape");
    const stareFlux = await FE.stare(c, liniiComanda);
    const blocFlux = FE.bloc(c, stareFlux, {
      poateScrie: FE.POATE(ctx.user),
      fluxuri: fluxuriLista,
      utilaje: await db.prepare("SELECT id, cod, denumire FROM utilaje WHERE activ = 1 ORDER BY denumire").all().catch(() => []),
      eroare: ctx.query.eroare_flux,
      mesaj: ctx.query.ok_flux,
    });

    // Alocările: pe ce mașină și cu cine stă comanda asta. Fără ele, pagina
    // spune ce e de făcut, dar nu și cine o face.
    const alocari = await db
      .prepare(
        `SELECT a.*, u.denumire AS utilaj FROM alocari_productie a
           LEFT JOIN utilaje u ON u.id = a.utilaj_id
          WHERE a.comanda_productie_id = ? AND a.status <> 'anulata' ORDER BY a.data, a.ora_start`
      )
      .all(c.id);
    const oameniAlocati = new Map();
    if (alocari.length) {
      const legaturi = await db
        .prepare(
          `SELECT ar.alocare_id, r.nume FROM alocari_resurse ar JOIN resurse r ON r.id = ar.resursa_id
            WHERE ar.alocare_id IN (SELECT id FROM alocari_productie WHERE comanda_productie_id = ?)`
        )
        .all(c.id);
      for (const l of legaturi) {
        const k = Number(l.alocare_id);
        if (!oameniAlocati.has(k)) oameniAlocati.set(k, []);
        oameniAlocati.get(k).push(l.nume);
      }
    }

    const partiale = await STADIU.situatiePartiala(c);

    const body = `
      ${ctx.query.ok ? `<p class="badge verde" style="display:inline-block;white-space:normal;max-width:820px;line-height:1.5">${esc(ctx.query.ok)}</p>` : ""}
      <div class="detail-box">
        <h1 style="margin-top:0">Comanda ${esc(c.numar || c.id)} ${badge(c.status)}
          ${c.doc_emisa ? '<span class="badge verde">DoC emisă</span>' : '<span class="badge gri">fără DoC</span>'}
          ${c.fisa_tehnica ? '<span class="badge verde">Fișă tehnică</span>' : '<span class="badge gri">fără FT</span>'}
        </h1>
        <p style="margin:-4px 0 12px">
          <a class="btn small" href="/productie/${c.id}/pdf" target="_blank">Fișă de lot — de printat</a>
          <a class="btn small secondary" href="/productie/etichete/noua?productie=${c.id}" title="Etichete de produs pe lotul comenzii, cu cod de bare, 100×150 sau 100×50">Etichete produs</a>
          <span style="font-size:12px;color:var(--text-muted);margin-left:8px">
            operațiile, codurile de scanat la fiecare post, parametrii de măsurat
          </span>
        </p>
        <div class="detail-grid">
          <div><div class="k">Client</div>${c.partener_id ? `<a href="/parteneri/${c.partener_id}">${esc(c.partener_nume || c.client_text)}</a>` : esc(c.client_text || "—")}</div>
          ${
            liniiComanda.length
              ? `<div><div class="k">Produse</div>${liniiComanda.length === 1 ? esc(liniiComanda[0].denumire || c.tip_produs || "—") : `${liniiComanda.length} produse, în tabelul de mai jos`}</div>`
              : `<div><div class="k">Produs</div>${esc(c.tip_produs || "—")}</div>
                 <div><div class="k">Caracteristici</div>${
                   caracComanda.length
                     ? caracComanda.map((x) => `<div><strong>${esc(x.denumire)}:</strong> ${esc(x.valoare)}${x.unitate ? " " + esc(x.unitate) : ""}</div>`).join("")
                     : esc(c.caracteristici || "—")
                 }</div>
                 <div><div class="k">Cantitate</div>${esc(cantitate(c.cantitate, c.um)) || "—"}</div>
                 <div><div class="k">UM</div>${esc(unitate(c.cantitate, c.um))}</div>`
          }
          <div><div class="k">Ambalare</div>${esc(c.tip_ambalare || "—")}</div>
          <div><div class="k">Reprezentant</div>${esc(c.agent_nume || c.reprezentant || c.initiator || "—")}</div>
          <div><div class="k">Plasată la</div>${esc(c.data_initiere || "—")}</div>
          <div><div class="k">Introdusă de</div>${
            // Cererea lui Vali, 27.10.2026: „cine a introdus comanda DPD". Pana
            // acum coloana `initiator` exista in tabel dar nu se vedea nicaieri,
            // iar raspunsul nu se putea da din ERP.
            //
            // `initiator` NU e acelasi lucru cu reprezentantul: reprezentantul e
            // al cui e clientul, initiatorul e cine a scris randul. La comenzile
            // venite din importul registrului de Excel initiatorul lipseste —
            // atunci se scrie de unde a venit, nu „—", ca sa nu para ca s-a
            // pierdut informatia.
            c.initiator
              ? esc(c.initiator)
              : c.sursa && String(c.sursa) !== "manual"
                ? `<span style="color:var(--text-muted)">din ${esc(String(c.sursa))}</span>`
                : '<span style="color:var(--text-muted)">nescris</span>'
          }</div>
          <div><div class="k">Livrare promisă</div>${esc(c.data_livrare || c.data_solicitata || "—")}</div>
          <div><div class="k">Finalizată la</div>${esc(c.data_finalizare || "—")}</div>
          ${
            // Brandingul cerut pe comanda clientului (Vali, 09.11.2026): producția
            // știe de aici dacă imprimă Cash Machine sau face produsul nepersonalizat.
            vanzarea ? `<div><div class="k">Branding</div>${require("../lib/branding").eticheta(vanzarea)}</div>` : ""
          }
        </div>
        ${
          ["finalizata", "facturata"].includes(c.status)
            ? c.trimisa_depozit_la
              ? `<p style="margin-top:12px">${
                  // Fără recepție finală: totul plecase deja prin finalizări
                  // parțiale, iar starea o spun recepțiile lor.
                  !c.receptie_id && partiale.areTrimiteri
                    ? `${
                        partiale.trimiteri.every((t) => t.stare === "finalizata")
                          ? '<span class="badge verde">preluată în depozit</span>'
                          : '<span class="badge galben">de preluat în depozit</span>'
                      } · totul a plecat prin finalizări parțiale`
                    : receptia && receptia.stare === "finalizata"
                    ? `<span class="badge verde">preluată în depozit</span> la ${esc(String(receptia.finalizata_la || "").slice(0, 16))}${receptia.primita_de ? " de " + esc(receptia.primita_de) : ""}`
                    : receptia && receptia.stare === "in_lucru"
                      ? `<span class="badge galben">depozitul o preia acum</span>`
                      : `<span class="badge galben">de preluat în depozit</span> din ${esc(c.trimisa_depozit_la)}`
                }${c.receptie_id ? ` · <a href="/depozit/receptie/${c.receptie_id}">recepția ${esc((receptia && receptia.numar) || "")}</a>` : ""}${
                  vanzarea
                    ? ` · comanda clientului <a href="/comenzi/${vanzarea.id}">${esc(vanzarea.numar || "#" + vanzarea.id)}</a> ${STARI.eticheta(vanzarea.status)}`
                    : ""
                }</p>`
              : `<form method="post" action="/productie/${c.id}/trimite-depozit" class="inline-form" style="margin-top:12px">
                   <button class="btn" type="submit">Trimit marfa în depozit</button>
                 </form>
                 <p style="font-size:12px;color:var(--text-muted);max-width:620px;margin-top:6px">
                   Deschide o recepție în depozit cu ce ai făcut și cât. Depozitul o preia rând cu rând, scrie cât a
                   venit de fapt și pe ce raft a pus-o. Până atunci marfa nu e pe stoc — ceea ce e corect: nimeni
                   n-a văzut-o încă.
                 </p>`
            : ""
        }
        ${c.observatii ? `<p style="margin-top:12px;white-space:pre-wrap"><strong>Observații:</strong> ${esc(c.observatii)}</p>` : ""}
        ${c.reteta ? `<p style="white-space:pre-wrap"><strong>Rețetă / consum:</strong> ${esc(c.reteta)}</p>` : ""}
        ${
          liniiComanda.length
            ? `<h2 style="font-size:15px;margin:16px 0 6px">Produsele comenzii</h2>
               ${table(
                 ["Produs", "Cod", "Cantitate", "UM", "Caracteristici"],
                 liniiComanda.map((l) => [
                   l.produs_id ? `<a href="/produse/${l.produs_id}">${esc(l.denumire || "")}</a>` : esc(l.denumire || ""),
                   esc(l.produs_cod) || "—",
                   esc(cantitate(l.cantitate, l.um)) || "—",
                   esc(unitate(l.cantitate, l.um)),
                   (caracPeLinie[String(l.id)] || [])
                     .map((x) => `${esc(x.denumire)}: <strong>${esc(x.valoare)}</strong>${x.unitate ? " " + esc(x.unitate) : ""}`)
                     .join("<br>") || "—",
                 ])
               )}`
            : ""
        }
        ${
          retetaPeLot
            ? `<div class="detail-box reteta-pe-lot" style="margin-top:12px;border-left:4px solid var(--danger)">
                 <strong>Cost din rețetă: de verificat.</strong>
                 Rețeta dă ${pret4(costPeBucata)} pe bucată, de ${Math.round(costPeBucata / reperComanda.pret).toLocaleString("ro-RO")} ori
                 mai mult decât ${pret4(reperComanda.pret)} (${esc(reperComanda.sursa)}). Aproape sigur e scrisă pe lot — cât s-a consumat
                 pentru o șarjă întreagă, de exemplu 1.000 de bucăți — nu pe o bucată. Înmulțită cu ${esc(String(cantComanda.toLocaleString("ro-RO")))}
                 ar da ${money(costComanda)}, care nu e o cifră reală, așa că nu se adună la costul marfă al comenzilor deschise.
                 <a class="link-btn" href="/productie/retete/${produsComanda.id}" style="margin-left:8px">repară rețeta →</a>
                 <a class="btn small secondary" href="/productie/${c.id}/necesar" style="margin-left:8px">Necesar de materie primă</a>
               </div>`
            : costPeBucata > 0
            ? `<p style="margin-top:12px">
                 <strong>Cost din rețetă:</strong>
                 ${pretLei(costPeBucata)} pe bucată${costComanda > 0 ? ` · <strong>${money(costComanda)}</strong> pe toată comanda` : ""}
                 ${Number(produsComanda.cost_reteta_lipsa) > 0 ? `<span style="color:var(--warn);font-size:12px"> — ${produsComanda.cost_reteta_lipsa} ${Number(produsComanda.cost_reteta_lipsa) === 1 ? "componentă n-are" : "componente n-au"} cost, deci e o limită de jos</span>` : ""}
                 <a class="link-btn" href="/productie/retete/${produsComanda.id}" style="margin-left:8px">vezi rețeta →</a>
                 <a class="btn small" href="/productie/${c.id}/necesar" style="margin-left:8px">Necesar de materie primă</a>
               </p>`
            : produsComanda
              ? `<p style="margin-top:12px;color:var(--text-muted)">
                   <strong>Cost din rețetă:</strong> nu se poate calcula — produsul
                   <a href="/productie/retete/${produsComanda.id}">${esc(produsComanda.denumire)}</a> n-are rețetă definită.
                   <a class="btn small" href="/productie/retete/${produsComanda.id}" style="margin-left:8px">Scrie rețeta</a>
                 </p>`
              : `<p style="margin-top:12px;color:var(--text-muted)">
                   <strong>Cost din rețetă:</strong> comanda nu e legată de un produs din catalog, așa că n-are de unde
                   să-și ia rețeta. Alege-l mai jos.
                 </p>`
        }
        ${alegeProdus}
      </div>

      ${
        STARI_IN_LUCRU.includes(c.status) || partiale.areTrimiteri
          ? `<div class="detail-box caseta-partial" style="margin-top:12px">
               <h2 style="font-size:15px;margin:0 0 6px">Finalizare parțială</h2>
               ${
                 STARI_IN_LUCRU.includes(c.status)
                   ? `<p class="mic" style="margin:0 0 8px">O parte e gata înaintea restului? Trimite-o în depozit, la alocare; comanda rămâne în producție până la „Finalizată”.</p>
                      <a class="btn small" href="/productie/${c.id}/partial">Finalizează parțial</a>`
                   : ""
               }
               ${sectiunePartiale(partiale, { titlu: "" })}
             </div>`
          : ""
      }

      ${await FC.casetaProductie(c, { inapoi: `/productie/${c.id}`, poateScrie: poateAlegeFurnizor(ctx.user), eroareMaterie: ctx.query.eroare_materie, okMaterie: ctx.query.ok_materie })}

      ${blocFlux}

      ${await require("../lib/etape-lucru").blocComanda(c, { poateScrie: FE.POATE(ctx.user), eroare: ctx.query.eroare_etape, mesaj: ctx.query.ok_etape })}

      <h2 style="margin-bottom:4px">Pe ce se lucrează</h2>
      <div class="toolbar" style="margin-top:0">${
        stareFlux.flux
          ? `<a class="btn secondary" href="/productie/aloca/${c.id}">+ Altă alocare, în afara etapelor</a>`
          : `<span class="btn secondary" aria-disabled="true" data-aloca-oprita style="opacity:.55;cursor:not-allowed" title="Alege întâi fluxul de producție">+ Alocă pe un utilaj</span> <a href="#flux">alege întâi fluxul</a>`
      }
        <a class="btn secondary" href="/productie/planificare">Vezi planificarea</a></div>
      ${
        alocari.length
          ? table(
              ["Data", "Ora", "Ore", "Utilaj", "Oameni", "Cant.", "Stare", ""],
              alocari.map((a) => [
                esc(a.data),
                `${esc(String(Number(a.ora_start) || 0))}:00`,
                esc(String(Number(a.ore) || 0)),
                a.utilaj_id ? `<a href="/productie/utilaje/${a.utilaj_id}">${esc(a.utilaj || "—")}</a>` : '<span class="badge gri">fără utilaj</span>',
                (oameniAlocati.get(Number(a.id)) || []).map((n) => esc(n)).join(", ") || '<span class="badge rosu">niciun om</span>',
                a.cantitate ? esc(String(a.cantitate)) : "—",
                esc(a.status),
                `<form method="post" action="/productie/alocari/${a.id}/sterge" class="inline-form" onsubmit="return confirm('Ștergi alocarea?')"><button class="link-btn danger" type="submit">Șterge</button></form>`,
              ])
            )
          : `<p style="color:var(--text-muted)">Comanda nu e încă pusă pe nicio mașină.</p>`
      }

      <form class="form" method="post" action="/productie/${c.id}/actualizeaza" style="max-width:680px">
        <h2 style="margin-top:0">Actualizare</h2>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <label class="field">Status
            <select name="status">${STATUSURI.map(([v, t]) => `<option value="${v}"${c.status === v ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>
          </label>
          <label class="field">Data livrare promisă<input type="date" name="data_livrare" value="${esc(c.data_livrare || "")}"></label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="doc_emisa" value="1"${c.doc_emisa ? " checked" : ""}> DoC emisă</label>
          <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="fisa_tehnica" value="1"${c.fisa_tehnica ? " checked" : ""}> Fișă tehnică emisă</label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <label class="field">Caracteristici<input name="caracteristici" value="${esc(c.caracteristici || "")}"></label>
          <label class="field">Tip ambalare<input name="tip_ambalare" value="${esc(c.tip_ambalare || "")}"></label>
          <label class="field">Reprezentant vânzări
            <select name="agent_id">${utilizatoriComanda
              .map((u) => `<option value="${u.id}"${Number(u.id) === Number(c.agent_id) ? " selected" : ""}>${esc(u.nume)}</option>`)
              .join("")}</select>
          </label>
          <label class="field">Valoare estimată (lei)<input name="valoare_estimata" inputmode="decimal" value="${c.valoare_estimata != null ? esc(String(c.valoare_estimata)) : ""}" placeholder="ex. 12500"></label>
          <label class="field">Flux tehnologic (operațiile de pe fișa de lot)
            <select name="flux_id">
              <option value="">— după produs, altfel ghicit după denumire —</option>
              ${fluxuriLista
                .map((f) => `<option value="${f.id}"${Number(f.id) === Number(c.flux_id) ? " selected" : ""}>${esc(f.cod)} · ${esc(f.denumire || "")}</option>`)
                .join("")}
            </select>
          </label>
        </div>
        <label class="field">Rețetă / consum<textarea name="reteta" rows="2">${esc(c.reteta || "")}</textarea></label>
        <label class="field">Observații<textarea name="observatii" rows="2">${esc(c.observatii || "")}</textarea></label>
        <div class="form-actions"><button class="btn" type="submit">Salvează</button> <a class="btn secondary" href="/productie">Înapoi</a></div>
      </form>
      ${await require("../lib/cost-loturi").blocProductie(c.id, ctx.user)}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Comanda ${c.numar || c.id}`, active: "/productie", body }));
  });

  // Leagă comanda de un produs din catalog. Doar atât — nu atinge nimic
  // altceva din comandă, ca să se poată da înapoi punând alt produs.
  router.post("/productie/:id/leaga-produs", async (ctx) => {
    const produsId = parseInt(ctx.body.produs_id, 10) || null;
    if (produsId) await db.prepare("UPDATE comenzi_productie SET produs_id = ? WHERE id = ?").run(produsId, ctx.params.id);
    return redirect(ctx.res, `/productie/${ctx.params.id}`);
  });

  // Creează în catalog produsul scris pe comandă și îl leagă. E scurtătura
  // pentru comenzile de produs nou: intri o dată, ai produsul, apoi îi scrii
  // rețeta și de-atunci comanda își știe costul singură. Dacă produsul
  // există deja cu aceeași denumire, îl refolosim în loc să facem dublură.
  router.post("/productie/:id/creeaza-produs", async (ctx) => {
    const c = await db.prepare("SELECT id, tip_produs, um FROM comenzi_productie WHERE id = ?").get(ctx.params.id);
    const denumire = c ? String(c.tip_produs || "").trim() : "";
    if (!denumire) return redirect(ctx.res, `/productie/${ctx.params.id}`);
    let p = await db
      .prepare("SELECT id FROM produse WHERE LOWER(TRIM(denumire)) = LOWER(TRIM(?)) LIMIT 1")
      .get(denumire)
      .catch(() => null);
    if (!p) {
      const ins = await db
        .prepare("INSERT INTO produse (denumire, unitate_masura) VALUES (?, ?) RETURNING id")
        .run(denumire, String(c.um || "buc").trim() || "buc");
      p = { id: ins.lastInsertRowid };
    }
    if (p && p.id) {
      await db.prepare("UPDATE comenzi_productie SET produs_id = ? WHERE id = ?").run(p.id, ctx.params.id);
      return redirect(ctx.res, `/productie/retete/${p.id}`);
    }
    return redirect(ctx.res, `/productie/${ctx.params.id}`);
  });

  // ---- Finalizare parțială ------------------------------------------------
  // Vali, 10.11.2026: „să am și opțiune de finalizare parțială, caz în care se
  // duce spre alocare partea indicată din marfa comandată, însă rămâne în
  // producție până la finalizarea completă". Regula e în lib/stadiu-comanda.js.
  router.get("/productie/:id/partial", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db
      .prepare("SELECT c.*, p.nume AS partener_nume FROM comenzi_productie c LEFT JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?")
      .get(parseInt(ctx.params.id, 10) || 0);
    if (!c) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsită", active: "/productie", body: "<p>Comanda nu există.</p>" }));
    const inapoi = inapoiSigur(ctx.query.inapoi, `/productie/${c.id}`);
    const s = await STADIU.situatiePartiala(c);
    const inLucru = STARI_IN_LUCRU.includes(c.status);
    const body = `
      <div class="toolbar"><a class="btn secondary" href="${esc(inapoi)}">← Înapoi</a>
        <a class="btn secondary" href="/productie/${c.id}">Comanda ${esc(c.numar || c.id)}</a></div>
      <h1 style="margin:6px 0 2px">Finalizare parțială — comanda ${esc(c.numar || c.id)} ${badge(c.status)}</h1>
      <p class="mic" style="margin:0 0 12px">${esc(c.partener_nume || c.client_text || "")}</p>
      ${ctx.query.eroare ? `<p class="badge rosu" style="display:inline-block;white-space:normal;max-width:820px;line-height:1.5">${esc(ctx.query.eroare)}</p>` : ""}
      ${ctx.query.ok ? `<p class="badge verde" style="display:inline-block;white-space:normal;max-width:820px;line-height:1.5">${esc(ctx.query.ok)}</p>` : ""}
      <p style="max-width:820px;color:var(--text-muted)">
        Scrie cât s-a terminat până acum. Partea asta pleacă în depozit, la „De alocat pe raft”, de unde se pune
        pe raft, în fulfillment sau direct la livrare. Comanda rămâne în producție până o pui pe „Finalizată”; atunci pleacă
        doar ce a mai rămas. Dacă s-a făcut mai mult decât era comandat, scrie cât s-a făcut: cantitatea din comandă nu e o limită.
        La „Plecat până acum” se vede ce a primit depozitul, nu ce s-a anunțat.
      </p>
      ${
        inLucru
          ? `<form method="post" action="/productie/${c.id}/partial" class="form" style="max-width:920px">
               <input type="hidden" name="inapoi" value="${esc(inapoi)}">
               ${table(
                 ["Produs", "Comandat", "Plecat până acum", "Rămas de făcut", "Gata acum"],
                 s.linii.map((l) => [
                   esc(l.denumire || "—"),
                   l.comandat > 0 ? esc(cantRo(l.comandat, l.um)) : '<span class="mic">nescris</span>',
                   l.trimis > 0 ? esc(cantRo(l.trimis, l.um)) : "—",
                   l.comandat > 0 ? esc(cantRo(l.rest, l.um)) : "—",
                   // Fără „max": se poate scrie și peste ce a rămas (cantitatea
                   // comenzii nu e plafon — lib/stadiu-comanda.js, finalizeazaPartial).
                   `<input type="number" step="any" min="0" name="cant_${esc(l.cheie)}" inputmode="decimal" style="width:130px"
                           aria-label="Gata acum, ${esc(l.denumire || "produs")}"> ${esc(l.um || "")}`,
                 ])
               )}
               <div class="form-actions"><button class="btn" type="submit">Trimite partea gata în depozit</button>
                 <a class="btn secondary" href="${esc(inapoi)}">Renunță</a></div>
             </form>`
          : `<p><strong>Comanda nu mai e în lucru</strong> (${badge(c.status)}), deci nu mai are ce trimite parțial.</p>`
      }
      ${sectiunePartiale(s, { titlu: "Ce a plecat până acum" })}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Finalizare parțială ${c.numar || c.id}`, active: "/productie", body }));
  });

  router.post("/productie/:id/partial", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10) || 0;
    const b = ctx.body || {};
    const inapoi = inapoiSigur(b.inapoi, `/productie/${id}`);
    const cantitati = {};
    for (const [k, v] of Object.entries(b)) if (/^cant_\d+$/.test(k)) cantitati[k.slice(5)] = v;
    const r = await STADIU.finalizeazaPartial(id, cantitati, { user: ctx.user });
    if (r.eroare) {
      return redirect(ctx.res, `/productie/${id}/partial?inapoi=${encodeURIComponent(inapoi)}&eroare=${encodeURIComponent(r.eroare)}`);
    }
    redirect(ctx.res, inapoi + (inapoi.includes("?") ? "&" : "?") + "ok=" + encodeURIComponent(r.mesaj));
  });

  router.post("/productie/:id/actualizeaza", async (ctx) => {
    const b = ctx.body;
    const status = STATUSURI.some((s) => s[0] === b.status) ? b.status : "noua";
    const inainte = await db.prepare("SELECT status FROM comenzi_productie WHERE id = ?").get(ctx.params.id);
    const finalizare = ["finalizata", "facturata"].includes(status) ? azi() : null;
    await db
      .prepare(
        `UPDATE comenzi_productie SET status = ?, data_livrare = ?, doc_emisa = ?, fisa_tehnica = ?, caracteristici = ?, tip_ambalare = ?, observatii = ?, reteta = ?,
         agent_id = COALESCE(?, agent_id), valoare_estimata = ?, flux_id = ?, data_finalizare = COALESCE(data_finalizare, ?) WHERE id = ?`
      )
      .run(
        status,
        String(b.data_livrare || "") || null,
        b.doc_emisa ? 1 : 0,
        b.fisa_tehnica ? 1 : 0,
        String(b.caracteristici || "").trim() || null,
        String(b.tip_ambalare || "").trim() || null,
        String(b.observatii || "").trim() || null,
        String(b.reteta || "").trim() || null,
        parseInt(b.agent_id, 10) || null,
        Number(String(b.valoare_estimata || "").replace(/\s/g, "").replace(",", ".")) || null,
        // Gol înseamnă „lasă-l să se ia de la produs" — nu „niciun flux". De-aia
        // se scrie NULL, nu 0: zero ar fi fost un flux inexistent, și fișa ar fi
        // ieșit fără operații fără să spună nimănui de ce.
        parseInt(b.flux_id, 10) || null,
        finalizare,
        ctx.params.id
      );

    // Ce urmează în restul ERP-ului — comanda clientului, cererea depozitului,
    // recepția de preluat — se face în lib/stadiu-comanda.js, la fel ca din
    // listă. Până pe 05.11.2026 regula stătea aici, numai aici, și punea
    // comanda clientului direct „în stoc depozit", înainte ca depozitul să fi
    // văzut marfa; o comandă de producție anulată anula și comanda clientului.
    try {
      await STADIU.laSchimbareaProductiei(ctx.params.id, inainte ? inainte.status : null, status, { user: ctx.user });
    } catch (e) {
      console.error("[productie] nu am putut sincroniza comanda de vânzare:", e.message);
    }

    redirect(ctx.res, `/productie/${ctx.params.id}`);
  });

  // Productia a terminat si trimite marfa in depozit. Nu scrie stoc: scrie o
  // RECEPTIE, pe care depozitul o face rand cu rand. Pana atunci marfa nu e
  // pe stoc, si asta e corect — n-a vazut-o inca nimeni de acolo.
  // Furnizorul materialului, ales când se alocă materialul (Vali, 06.11.2026:
  // „furnizorul se alocă când se alocă materialul în producție"). Ajunge pe
  // liniile comenzii clientului care n-aveau furnizor și, la recepție, pe
  // paleții care ies din producția asta. Vezi lib/furnizor-comanda.js.
  router.post("/productie/:id/furnizor", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const b = ctx.body || {};
    const cerut = String(b.inapoi || "");
    // Doar înapoi pe pagina comenzii sau pe necesarul ei — nu oriunde scrie formularul.
    const inapoi = cerut === `/productie/${id}/necesar` ? cerut : `/productie/${id}`;
    if (!poateAlegeFurnizor(ctx.user)) return redirect(ctx.res, inapoi);
    const ales = await FC.rezolvaFurnizor(b);
    const r = await FC.seteazaLaProductie(id, ales, ctx.user);
    if (!r.gasita) return redirect(ctx.res, "/productie");
    redirect(ctx.res, inapoi);
  });

  // Materia primă a comenzii, aleasă din aceeași casetă cu furnizorul ei
  // (Vali, 10.11.2026: „și să poată alege și materia primă tot de aici").
  // Vezi lib/furnizor-comanda.js.
  router.post("/productie/:id/materie", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const b = ctx.body || {};
    const cerut = String(b.inapoi || "");
    const inapoi = cerut === `/productie/${id}/necesar` ? cerut : `/productie/${id}`;
    if (!poateAlegeFurnizor(ctx.user)) return redirect(ctx.res, inapoi);
    // De la 07.12.2026 materia se ADAUGĂ (pot fi mai multe pe comandă), nu o
    // înlocuiește pe cea dinainte; se scoate cu ruta de mai jos.
    const ales = await FC.rezolvaMaterie(b);
    const r = await FC.adaugaMaterie(id, ales, ctx.user, b.cantitate);
    if (!r.gasita) return redirect(ctx.res, "/productie");
    const okSupl = r.suplimentata ? `Cantitatea cerută din „${r.nume}” a crescut${r.inainte ? " de la " + r.inainte : ""} la ${r.cantitate}. Depozitul vede restul la „De dat în producție”.` : "";
    redirect(ctx.res, inapoi + (r.eroare ? "?eroare_materie=" + encodeURIComponent(r.eroare) : okSupl ? "?ok_materie=" + encodeURIComponent(okSupl) : ""));
  });
  // Fluxul comenzii și utilajul fiecărei etape (lib/flux-etape.js).
  router.post("/productie/:id/flux", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const r = await require("../lib/flux-etape").seteazaFlux(id, (ctx.body || {}).flux_id, ctx.user);
    if (r.lipsa) return redirect(ctx.res, "/productie");
    redirect(ctx.res, `/productie/${id}?${r.ok ? "ok_flux=" + encodeURIComponent(r.schimbat ? "Fluxul e ales. Alege acum utilajul fiecărei etape." : "Fluxul era deja acesta.") : "eroare_flux=" + encodeURIComponent(r.eroare)}#flux`);
  });
  router.post("/productie/:id/flux/utilaje", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const r = await require("../lib/flux-etape").seteazaUtilaje(id, ctx.body || {}, ctx.user);
    if (r.lipsa) return redirect(ctx.res, "/productie");
    redirect(ctx.res, `/productie/${id}?${r.ok ? "ok_flux=" + encodeURIComponent("Utilajele etapelor sunt salvate. Alocă fiecare etapă de pe rândul ei.") : "eroare_flux=" + encodeURIComponent(r.eroare)}#flux`);
  });
  // Toată materia propusă de ERP (ultimul consum + 10%, sau estimare din rețetă), cerută dintr-o apăsare.
  router.post("/productie/:id/materie-propuse", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const cerut = String((ctx.body || {}).inapoi || "");
    const inapoi = cerut === `/productie/${id}/necesar` ? cerut : `/productie/${id}`;
    if (!poateAlegeFurnizor(ctx.user)) return redirect(ctx.res, inapoi);
    const r = await require("../lib/necesar-sugerat").cereTot(id, ctx.user);
    if (!r.gasita) return redirect(ctx.res, "/productie");
    // Rândurile pe categorie cu mai multe materii pe stoc (sau niciuna) le alege omul (lib/necesar-sugerat.js).
    const alese = (r.deAles || []).length ? ` La ${r.deAles.length === 1 ? "categoria" : "categoriile"} ${r.deAles.map((x) => "„" + x + "”").join(", ")} alege tu materia din listă și apasă „Cere”.` : "";
    const mesaj = r.adaugate
      ? `${r.adaugate} ${r.adaugate === 1 ? "materie primă cerută" : "materii prime cerute"} din depozit, cu cantitățile propuse. Depozitul le vede la „De dat în producție”.${r.fara.length ? " Fără cantitate au rămas: " + r.fara.join(", ") + "." : ""}${alese}`
      : "";
    redirect(ctx.res, inapoi + (mesaj ? "?ok_materie=" + encodeURIComponent(mesaj) : r.fara.length ? "?eroare_materie=" + encodeURIComponent("Nimic de cerut automat: ingredientele n-au cantitate propusă. Scrie cât la fiecare și apasă „Cere”." + alese) : alese ? "?eroare_materie=" + encodeURIComponent("Nimic de cerut automat." + alese) : ""));
  });
  router.post("/productie/:id/materie/:cheie/scoate", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const cerut = String((ctx.body || {}).inapoi || "");
    const inapoi = cerut === `/productie/${id}/necesar` ? cerut : `/productie/${id}`;
    if (!poateAlegeFurnizor(ctx.user)) return redirect(ctx.res, inapoi);
    const r = await FC.scoateMaterie(id, ctx.params.cheie);
    if (!r.gasita) return redirect(ctx.res, "/productie");
    redirect(ctx.res, inapoi);
  });

  router.post("/productie/:id/trimite-depozit", async (ctx) => {
    if (!ctx.user || !["admin", "productie", "depozit"].includes(ctx.user.rol)) return redirect(ctx.res, "/productie");
    const id = parseInt(ctx.params.id, 10);
    const c = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(id);
    if (!c) return redirect(ctx.res, "/productie");
    // A doua apasare n-are voie sa deschida a doua receptie: ar intra marfa
    // de doua ori pe stoc, pe doua documente, si nimeni n-ar sti care e bun.
    if (c.trimisa_depozit_la) return redirect(ctx.res, `/productie/${id}`);

    // Aceeași funcție care deschide recepția singură la „Finalizată".
    const receptieId = await STADIU.trimiteInDepozit(c, { user: ctx.user });
    // Fără recepție nouă: totul plecase deja prin finalizări parțiale.
    if (!receptieId) return redirect(ctx.res, `/productie/${id}`);
    redirect(ctx.res, `/depozit/receptie/${receptieId}`);
  });

// ---- Import din REGISTRUL oficial de comenzi (modelul bun) ---------------
  // Coloane: Nr. comandă (20260803-001) | Client | Reprezentant vânzări |
  // Produs comandat | Caracteristici | Cantitate | UM | Tip ambalare | Data
  // plasare | Data livrare | Stare comandă | DoC emisa | Fisa tehnica |
  // Facturat | Reteta | Observații. Dedup pe numărul de comandă (aici chiar
  // e unic). Datele vin iar amestecat (08/03/2026 american, 06.08.2026
  // românesc) — aceeași regulă: punct = românesc, slash = american.
  router.post("/import/registru-comenzi", async (ctx) => {
    const files = (ctx.body.__files && ctx.body.__files.fisier) || [];
    const file = files[0];
    if (!file) return redirect(ctx.res, "/import");

    let rows;
    try {
      rows = parseFisier(file.filename, file.data);
    } catch (e) {
      return send(ctx.res, 200, layout({ user: ctx.user, title: "Eroare import", active: "/import", body: `<p>${esc(e.message)}</p><a class="btn" href="/import">Înapoi</a>` }));
    }

    const CHEI = {
      numar: ["nrcomanda", "numarcomanda"],
      client: ["client"],
      reprezentant: ["reprezentantvanzari", "reprezentant"],
      produs: ["produscomandat", "produs"],
      caracteristici: ["caracteristiciprodus", "caracteristici"],
      cantitate: ["cantitatecomandata", "cantitate"],
      um: ["unitatedemasuraum", "unitatedemasura", "um"],
      ambalare: ["tipambalare", "ambalare"],
      plasare: ["dataplasarecomanda", "dataplasare"],
      livrare: ["datalivrarecomanda", "datalivrare"],
      stare: ["starecomanda", "stare", "status"],
      doc: ["docemisadanu", "docemisa", "doc"],
      fisa: ["fisatehnicaemisadanu", "fisatehnicaemisa", "fisatehnica"],
      facturat: ["facturat"],
      reteta: ["reteta"],
      observatii: ["observatii"],
    };
    let randHeader = -1;
    const idx = {};
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const norm = (rows[i] || []).map(normalizeHeader);
      const iNr = norm.findIndex((h) => CHEI.numar.some((k) => h.includes(k)));
      const iCl = norm.findIndex((h) => CHEI.client.some((k) => h === k));
      if (iNr !== -1 && iCl !== -1) {
        randHeader = i;
        for (const [cheie, aliasuri] of Object.entries(CHEI)) {
          idx[cheie] = norm.findIndex((h) => h && aliasuri.some((k) => h.includes(k)));
        }
        break;
      }
    }
    if (randHeader === -1) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Coloane nerecunoscute",
          active: "/import",
          body: `<h1>N-am recunoscut registrul de comenzi</h1><pre style="background:var(--surface);padding:12px;border-radius:8px;overflow-x:auto">${esc(rows.slice(0, 5).map((r, i) => `${i + 1}: ${r.join(" | ")}`).join("\n"))}</pre><a class="btn" href="/import">Înapoi</a>`,
        })
      );
    }

    const val = (row, cheie) => (idx[cheie] !== undefined && idx[cheie] !== -1 ? String(row[idx[cheie]] ?? "").trim() : "");
    const existente = new Set((await db.prepare("SELECT numar FROM comenzi_productie WHERE numar IS NOT NULL").all()).map((r) => String(r.numar)));
    const cacheP = new Map();

    let create = 0;
    let sarite = 0;
    const erori = [];
    for (let r = randHeader + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.every((c) => String(c ?? "").trim() === "")) continue;
      try {
        const rez = await scrieRandRegistru(
          {
            numar: val(row, "numar"),
            client: val(row, "client"),
            reprezentant: val(row, "reprezentant"),
            produs: val(row, "produs"),
            caracteristici: val(row, "caracteristici"),
            cantitate: val(row, "cantitate"),
            um: val(row, "um"),
            ambalare: val(row, "ambalare"),
            plasare: val(row, "plasare"),
            livrare: val(row, "livrare"),
            stare: val(row, "stare"),
            doc: val(row, "doc"),
            fisa: val(row, "fisa"),
            facturat: val(row, "facturat"),
            reteta: val(row, "reteta"),
            observatii: val(row, "observatii"),
          },
          cacheP,
          existente
        );
        if (rez === "creat") create++;
        else sarite++;
      } catch (e) {
        erori.push(`Rând ${r + 1}: ${e.message}`);
      }
    }

    const body = `
      <h1>Import registru comenzi — rezultat</h1>
      <div class="cards">
        <div class="card"><div class="label">Comenzi importate</div><div class="value">${create}</div></div>
        <div class="card"><div class="label">Sărite (dubluri / rânduri goale)</div><div class="value">${sarite}</div></div>
        <div class="card"><div class="label">Erori</div><div class="value">${erori.length}</div></div>
      </div>
      ${erori.length ? `<ul>${erori.slice(0, 20).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      <a class="btn" href="/productie">Vezi comenzile de producție</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Import registru comenzi", active: "/import", body }));
  });

  // ---- Import din Excelul "Comenzi_in_lucru" ------------------------------
  router.post("/import/comenzi-productie", async (ctx) => {
    const files = (ctx.body.__files && ctx.body.__files.fisier) || [];
    const file = files[0];
    if (!file) return redirect(ctx.res, "/import");

    let rows;
    try {
      rows = parseFisier(file.filename, file.data);
    } catch (e) {
      return send(ctx.res, 200, layout({ user: ctx.user, title: "Eroare import", active: "/import", body: `<p>${esc(e.message)}</p><a class="btn" href="/import">Înapoi</a>` }));
    }

    // Header-ul fișierului real: Numar comanda | Initiator | Tip produs |
    // Data initiere | Client | Cantitate | Data estimata de la client... |
    // Data estimata de finalizare | Start Productie | Status | Data
    // finalizare | Info aditionale | REteta.
    const CHEI = {
      numar: ["numarcomanda", "numar", "nr"],
      initiator: ["initiator"],
      tip: ["tipprodus", "produs"],
      dataInit: ["datainitiere"],
      client: ["client"],
      cantitate: ["cantitate"],
      solicitata: ["dataestimatadelaclient", "dataclient", "urgente"],
      propusa: ["dataestimatadefinalizare", "datafinalizareestimata"],
      start: ["startproductie"],
      status: ["status"],
      finalizare: ["datafinalizarecomanda", "datafinalizare"],
      info: ["infoaditionale", "observatii", "info"],
      reteta: ["reteta"],
    };
    let randHeader = -1;
    const idx = {};
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const norm = (rows[i] || []).map(normalizeHeader);
      const iClient = norm.findIndex((h) => CHEI.client.some((k) => h.includes(k)));
      const iTip = norm.findIndex((h) => CHEI.tip.some((k) => h.includes(k)));
      if (iClient !== -1 && iTip !== -1) {
        randHeader = i;
        for (const [cheie, aliasuri] of Object.entries(CHEI)) {
          idx[cheie] = norm.findIndex((h) => h && aliasuri.some((k) => h.includes(k)));
        }
        break;
      }
    }
    if (randHeader === -1) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Coloane nerecunoscute",
          active: "/import",
          body: `<h1>N-am recunoscut coloanele</h1><pre style="background:var(--surface);padding:12px;border-radius:8px;overflow-x:auto">${esc(rows.slice(0, 4).map((r) => r.join(" | ")).join("\n"))}</pre><a class="btn" href="/import">Înapoi</a>`,
        })
      );
    }

    const val = (row, cheie) => (idx[cheie] !== undefined && idx[cheie] !== -1 ? String(row[idx[cheie]] ?? "").trim() : "");

    // Dedup: amprentă din (client + tip produs + cantitate + data inițierii).
    // Numărul de comandă NU e de încredere — în fișierul real se repetă și
    // lipsește pe sute de rânduri.
    const amprenta = (c) =>
      [c.client_text, c.tip_produs, c.cantitate, c.data_initiere].map((x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim()).join("|");
    const existente = new Set(
      (await db.prepare("SELECT client_text, tip_produs, cantitate, data_initiere FROM comenzi_productie").all()).map(amprenta)
    );

    const cacheU = new Map();
    const cacheP = new Map();
    let create = 0;
    let sarite = 0;
    let faraStatus = 0;
    const erori = [];

    for (let r = randHeader + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.every((c) => String(c ?? "").trim() === "")) continue;
      const client = val(row, "client");
      const tip = val(row, "tip");
      // Rânduri "de completare" (doar o notiță pe rândul următor) — le sărim.
      if (!client && !tip) {
        sarite++;
        continue;
      }
      try {
        const dataInit = parseDataComenzi(val(row, "dataInit"));
        const c = {
          numar: val(row, "numar") || null,
          initiator: val(row, "initiator") || null,
          client_text: client || null,
          tip_produs: tip || null,
          cantitate: val(row, "cantitate") || null,
          data_initiere: dataInit,
          data_solicitata: parseDataComenzi(val(row, "solicitata")),
          data_propusa: parseDataComenzi(val(row, "propusa")),
          start_productie: parseDataComenzi(val(row, "start")),
          data_finalizare: parseDataComenzi(val(row, "finalizare")),
          observatii: [val(row, "solicitata"), val(row, "info")].filter((x) => x && !parseDataComenzi(x)).join(" · ") || null,
          reteta: val(row, "reteta") || null,
        };
        const st = statusDinRand(row);
        // Fără niciun marcaj de status: comenzile vechi (inițiate acum >30 de
        // zile) le considerăm finalizate (Excelul pur și simplu nu era
        // completat), cele recente rămân "în lucru" ca să fie văzute.
        if (st) c.status = st;
        else if (dataInit && dataInit < new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)) {
          c.status = "finalizata";
          faraStatus++;
        } else {
          c.status = "in_productie";
          faraStatus++;
        }

        const amp = amprenta(c);
        if (existente.has(amp)) {
          sarite++;
          continue;
        }
        existente.add(amp);

        c.initiator_id = await utilizatorDupaNume(c.initiator, cacheU);
        c.partener_id = await partenerDupaNume(c.client_text, cacheP);

        await db
          .prepare(
            `INSERT INTO comenzi_productie (numar, initiator, initiator_id, partener_id, client_text, tip_produs, cantitate, data_initiere, data_solicitata, data_propusa, start_productie, data_finalizare, status, observatii, reteta, sursa)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import_excel')`
          )
          .run(
            c.numar,
            c.initiator,
            c.initiator_id,
            c.partener_id,
            c.client_text,
            c.tip_produs,
            c.cantitate,
            c.data_initiere,
            c.data_solicitata,
            c.data_propusa,
            c.start_productie,
            c.data_finalizare,
            c.status,
            c.observatii,
            c.reteta
          );
        create++;
      } catch (e) {
        erori.push(`Rând ${r + 1}: ${e.message}`);
      }
    }

    const body = `
      <h1>Import comenzi producție — rezultat</h1>
      <div class="cards">
        <div class="card"><div class="label">Comenzi importate</div><div class="value">${create}</div></div>
        <div class="card"><div class="label">Sărite (dubluri / rânduri goale)</div><div class="value">${sarite}</div></div>
        <div class="card"><div class="label">Fără status în Excel (status dedus)</div><div class="value">${faraStatus}</div></div>
        <div class="card"><div class="label">Erori</div><div class="value">${erori.length}</div></div>
      </div>
      ${erori.length ? `<h2>Erori</h2><ul>${erori.slice(0, 30).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      <p style="font-size:12px;color:var(--text-muted)">Comenzile fără marcaj de status în Excel au fost deduse: cele inițiate acum peste 30 de zile → finalizate; cele recente → în producție (verifică-le în listă). De acum comenzile se introduc direct din <a href="/productie/noua">Producție → Comandă nouă</a>.</p>
      <a class="btn" href="/productie">Vezi comenzile de producție</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Import comenzi producție", active: "/import", body }));
  });
}

module.exports = { register, STATUSURI, ingestRegistruComenzi };
