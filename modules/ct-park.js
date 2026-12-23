"use strict";
// Depozitul CT-Park, desenat la scară: secțiunea transversală prin rafturi,
// exact cum arată planul de montaj.
//
// Tot desenul se naște din constantele de mai jos, în milimetri. Dacă se mai
// adaugă un rând, se mută un culoar sau se schimbă adâncimea raftului, se
// schimbă cifra aici și desenul, cotele și tabelul de trasare se refac
// singure — nu se umblă în SVG cu mâna. Sistemul de coordonate al desenului
// e tot în milimetri (viewBox), deci ce citești în cod e ce se măsoară pe
// hârtie.
const db = require("../lib/db");
const { SUB_STOC } = require("../lib/stoc");
const { esc, layout, table, numeLung, dateleInText } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const { poateAccesa } = require("../lib/auth");
const XLS = require("../lib/export-xlsx");
// Planul intrării de marfă (ce palet pe ce loc) — vezi comentariul de acolo.
const CI = require("../lib/ct-intrare");
const CPL = require("../lib/ct-palet-linii");
const codbare = require("../lib/codbare");
const SCAN = require("../lib/scan");
const CTM = require("../lib/ct-mutare");
// Prețul scris în lei sau în valută, cu cursul lui (Vali, 17.11.2026).
const PV = require("../lib/pret-valuta");

// Planul halei. Erau constante scrise în sursă — acum sunt DATE: se pot
// schimba din „Planul halei", fără să umble cineva prin cod. Valorile de aici
// rămân cele din planul de montaj și se folosesc cât timp nu s-a salvat
// altceva. Sunt stare de aplicație, nu de cerere: se citesc o dată la pornire
// și se rescriu după fiecare salvare, de-aia stau în modul și nu se cară prin
// toate funcțiile de desen.
let ADANCIME = 1100; // adâncimea unui rând de raft, văzută în secțiune
let SPATE = 200; // jocul dintre două rânduri așezate spate în spate
let CULOAR = 3200; // culoarul de lucru dintre grupuri
const CONSOLA = 50; // cât iese structura de sus în afara cadrului, pe fiecare parte
const MONTANT = 100; // lățimea profilului montantului

// Înălțimile, măsurate de la pardoseală. Planul nu cotează pe verticală, așa
// că valorile astea sunt luate din proporțiile desenului — se pot corecta
// aici fără să se strice nimic altceva.
const INALTIME = 9100;
const BAZA = 130;
const CONTRAV_JOS = 180;
const CONTRAV_SUS = 5980;
const CONTRAV_CAMPURI = 4;
const NIVEL_JOS = 6400;
const NIVEL_SUS = 8150;

// Rândurile, în ordinea în care stau în hală de la stânga la dreapta.
// Grupate cum sunt și în realitate: două rânduri lipite spate în spate fac
// un grup, între grupuri rămâne culoarul.
let GRUPURI = [[8], [7, 6], [5, 4], [3, 2], [1]];

const PLAN_IMPLICIT = { grupuri: GRUPURI, adancime: ADANCIME, spate: SPATE, culoar: CULOAR };

const MARGINE_X = 900;
const MARGINE_SUS = 1500;
const MARGINE_JOS = 2650;

const CULORI = {
  montant: "#3f5fc4",
  contravantuire: "#b9bcc2",
  nivel: "#c8781f",
  talpa: "#e3b23c",
  pardoseala: "#8a8f98",
  cota: "#1f2328",
};

// Poziția fiecărui rând, în milimetri de la marginea din stânga a halei.
function pozitii() {
  const rez = [];
  let x = 0;
  GRUPURI.forEach((grup, gi) => {
    if (gi) x += CULOAR;
    grup.forEach((nr, i) => {
      if (i) x += SPATE;
      rez.push({ nr, x, grup: gi });
      x += ADANCIME;
    });
  });
  return rez;
}

const y = (deLaPardoseala) => INALTIME - deLaPardoseala;

// --- cărămizile desenului ---------------------------------------------------

function sageata(x, yy, spre) {
  const l = 150;
  const h = 55;
  const s = spre === "stanga" ? 1 : -1;
  return `<polygon points="${x},${yy} ${x + s * l},${yy - h} ${x + s * l},${yy + h}" fill="${CULORI.cota}"/>`;
}

// O cotă orizontală: linie cu săgeți la capete, liniile ajutătoare le pune
// apelantul (sunt comune mai multor cote).
function cota(x1, x2, yy, text, sub) {
  const mij = (x1 + x2) / 2;
  const inauntru = x2 - x1 > 900;
  return `
    <line x1="${x1}" y1="${yy}" x2="${x2}" y2="${yy}" stroke="${CULORI.cota}" stroke-width="1" vector-effect="non-scaling-stroke"/>
    ${inauntru ? sageata(x1, yy, "stanga") + sageata(x2, yy, "dreapta") : ""}
    ${inauntru ? "" : sageata(x1, yy, "dreapta") + sageata(x2, yy, "stanga")}
    <text x="${mij}" y="${sub ? yy + 420 : yy - 160}" text-anchor="middle" font-size="300" fill="${CULORI.cota}">${esc(text)}</text>`;
}

// Un rând de raft: doi montanți, tălpile lor, contravântuirea în X pe zona de
// jos și cadrul de sus (cel portocaliu din plan), care iese cu 50 mm în
// culoar de fiecare parte.
function rand(r) {
  const xs = r.x;
  const xd = r.x + ADANCIME;
  const intS = xs + MONTANT;
  const intD = xd - MONTANT;

  const montant = (mx) => `
    <rect x="${mx}" y="${y(INALTIME)}" width="${MONTANT}" height="${INALTIME}" fill="none" stroke="${CULORI.montant}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
    <line x1="${mx + MONTANT / 2}" y1="${y(INALTIME)}" x2="${mx + MONTANT / 2}" y2="${y(0)}" stroke="${CULORI.montant}" stroke-width="0.6" vector-effect="non-scaling-stroke" opacity="0.7"/>`;

  const talpa = (mx) => `
    <rect x="${mx - 60}" y="${y(BAZA)}" width="${MONTANT + 120}" height="${BAZA}" fill="none" stroke="${CULORI.talpa}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>`;

  // contravântuirea: câmpuri suprapuse de X, ca în plan
  const pas = (CONTRAV_SUS - CONTRAV_JOS) / CONTRAV_CAMPURI;
  let contra = "";
  for (let i = 0; i < CONTRAV_CAMPURI; i++) {
    const jos = CONTRAV_JOS + i * pas;
    const sus = jos + pas;
    contra += `
      <line x1="${intS}" y1="${y(jos)}" x2="${intD}" y2="${y(sus)}" stroke="${CULORI.contravantuire}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
      <line x1="${intD}" y1="${y(jos)}" x2="${intS}" y2="${y(sus)}" stroke="${CULORI.contravantuire}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`;
  }

  // cadrul de sus, cu diagonalele și grinda dublă de la bază
  const nx = xs - CONSOLA;
  const nl = ADANCIME + 2 * CONSOLA;
  const nivel = `
    <rect x="${nx}" y="${y(NIVEL_SUS)}" width="${nl}" height="${NIVEL_SUS - NIVEL_JOS}" fill="none" stroke="${CULORI.nivel}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
    <line x1="${nx}" y1="${y(NIVEL_JOS)}" x2="${nx + nl}" y2="${y(NIVEL_SUS)}" stroke="${CULORI.nivel}" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
    <line x1="${nx + nl}" y1="${y(NIVEL_JOS)}" x2="${nx}" y2="${y(NIVEL_SUS)}" stroke="${CULORI.nivel}" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
    <line x1="${nx}" y1="${y(NIVEL_JOS - 190)}" x2="${nx + nl}" y2="${y(NIVEL_JOS - 190)}" stroke="${CULORI.nivel}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
    <line x1="${nx}" y1="${y(NIVEL_JOS - 190)}" x2="${nx}" y2="${y(NIVEL_JOS)}" stroke="${CULORI.nivel}" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
    <line x1="${nx + nl}" y1="${y(NIVEL_JOS - 190)}" x2="${nx + nl}" y2="${y(NIVEL_JOS)}" stroke="${CULORI.nivel}" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
    <line x1="${xs + ADANCIME * 0.35}" y1="${y(NIVEL_JOS - 190)}" x2="${xs + ADANCIME * 0.35}" y2="${y(NIVEL_JOS)}" stroke="${CULORI.nivel}" stroke-width="0.8" vector-effect="non-scaling-stroke"/>
    <line x1="${xs + ADANCIME * 0.65}" y1="${y(NIVEL_JOS - 190)}" x2="${xs + ADANCIME * 0.65}" y2="${y(NIVEL_JOS)}" stroke="${CULORI.nivel}" stroke-width="0.8" vector-effect="non-scaling-stroke"/>
    <rect x="${xs + ADANCIME * 0.42}" y="${y(NIVEL_SUS + 260)}" width="${ADANCIME * 0.16}" height="180" fill="none" stroke="${CULORI.nivel}" stroke-width="0.8" vector-effect="non-scaling-stroke"/>`;

  // semnele mici galbene de pe montanți, la nodurile de prindere
  const semne = [NIVEL_JOS - 520, CONTRAV_SUS - 120, CONTRAV_JOS + 60, INALTIME - 480]
    .map(
      (h) =>
        `<rect x="${intS - 40}" y="${y(h)}" width="80" height="150" fill="none" stroke="${CULORI.talpa}" stroke-width="0.8" vector-effect="non-scaling-stroke"/>
         <rect x="${intD - 40}" y="${y(h)}" width="80" height="150" fill="none" stroke="${CULORI.talpa}" stroke-width="0.8" vector-effect="non-scaling-stroke"/>`
    )
    .join("");

  return `
    <g class="rand" data-rand="${r.nr}" data-x="${r.x}" tabindex="0" role="button" aria-label="Rândul ${r.nr}">
      <rect class="zona" x="${xs - CONSOLA - 120}" y="${y(INALTIME + 700)}" width="${ADANCIME + 2 * CONSOLA + 240}" height="${INALTIME + 900}" fill="transparent"/>
      ${contra}
      ${montant(xs)}
      ${montant(xd - MONTANT)}
      ${talpa(xs)}
      ${talpa(xd - MONTANT)}
      ${semne}
      ${nivel}
      <text class="eticheta" x="${xs + ADANCIME / 2}" y="${y(INALTIME + 380)}" text-anchor="middle" font-size="430" fill="${CULORI.cota}">${r.nr}</text>
    </g>`;
}

function desen() {
  const poz = pozitii();
  const latime = poz[poz.length - 1].x + ADANCIME;

  // liniile ajutătoare + lanțul de cote de sub pardoseală
  const yCota = y(0) + 1150;
  const yCota2 = y(0) + 1900;
  let ajutatoare = "";
  let cote = "";
  const muchii = [];
  poz.forEach((r) => {
    muchii.push(r.x, r.x + ADANCIME);
  });
  [...new Set(muchii)].forEach((mx) => {
    ajutatoare += `<line x1="${mx}" y1="${y(0) + 120}" x2="${mx}" y2="${yCota + 260}" stroke="${CULORI.cota}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`;
  });
  poz.forEach((r, i) => {
    cote += cota(r.x, r.x + ADANCIME, yCota, String(ADANCIME));
    const urm = poz[i + 1];
    if (urm && urm.grup !== r.grup) cote += cota(r.x + ADANCIME, urm.x, yCota, String(CULOAR));
  });
  // jocul spate în spate: prea îngust ca să încapă cota pe lanț, deci stă pe
  // al doilea rând, sub perechea la care se referă
  GRUPURI.forEach((grup, gi) => {
    if (grup.length < 2) return;
    const p = poz.filter((r) => r.grup === gi);
    const x1 = p[0].x + ADANCIME;
    const x2 = p[1].x;
    cote += `
      <line x1="${x1}" y1="${yCota + 260}" x2="${x1}" y2="${yCota2}" stroke="${CULORI.cota}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>
      <line x1="${x2}" y1="${yCota + 260}" x2="${x2}" y2="${yCota2}" stroke="${CULORI.cota}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>
      ${cota(x1, x2, yCota2, String(SPATE), true)}`;
  });

  // cota dintre cadrele de sus, peste culoar (cea din plan, 3100)
  const p2 = poz[poz.length - 2];
  const p1 = poz[poz.length - 1];
  const yPeste = y(NIVEL_SUS - 700);
  const coteSus = cota(p2.x + ADANCIME + CONSOLA, p1.x - CONSOLA, yPeste, String(CULOAR - 2 * CONSOLA));

  const vbX = -MARGINE_X;
  const vbY = -MARGINE_SUS;
  const vbW = latime + 2 * MARGINE_X;
  const vbH = INALTIME + MARGINE_SUS + MARGINE_JOS;

  return `
    <svg class="ct-desen" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet" role="img"
         aria-label="Secțiune transversală prin rafturile depozitului CT-Park">
      <line x1="${-MARGINE_X + 200}" y1="${y(0)}" x2="${latime + MARGINE_X - 200}" y2="${y(0)}" stroke="${CULORI.pardoseala}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
      <line x1="${-MARGINE_X + 200}" y1="${y(0) + 120}" x2="${latime + MARGINE_X - 200}" y2="${y(0) + 120}" stroke="${CULORI.pardoseala}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
      ${poz.map(rand).join("")}
      <g class="cote">${ajutatoare}${cote}${coteSus}</g>
    </svg>`;
}

// --- pagina -----------------------------------------------------------------

async function paginaSectiune(ctx) {
    const poz = pozitii();
    const latime = poz[poz.length - 1].x + ADANCIME;

    // Locațiile deja definite în ERP, cu stocul lor. Rândurile din desen nu
    // sunt încă legate de ele: cât timp nu știm care rând e care gestiune,
    // e mai cinstit să le arătăm alături decât să inventăm o potrivire.
    let locatii = [];
    try {
      locatii = await db
        .prepare(
          `SELECT d.id, d.denumire, d.locatie,
                  COUNT(DISTINCT s.produs_id) AS produse,
                  COALESCE(SUM(s.stoc), 0) AS stoc
             FROM depozite d
             LEFT JOIN ${SUB_STOC} s ON s.depozit_id = d.id
            GROUP BY d.id, d.denumire, d.locatie
            ORDER BY d.denumire`
        )
        .all();
    } catch (e) {
      locatii = [];
    }

    const randuriTabel = poz
      .slice()
      .sort((a, b) => a.nr - b.nr)
      .map(
        (r) => `<tr data-rand="${r.nr}">
          <td><strong>${r.nr}</strong></td>
          <td>${(r.x / 1000).toFixed(1)} m</td>
          <td>${((r.x + ADANCIME) / 1000).toFixed(1)} m</td>
          <td>${GRUPURI[r.grup].length > 1 ? "spate în spate" : "rând simplu"}</td>
        </tr>`
      )
      .join("");

    const body = `
      ${subtabs("/stocuri/ct-park/sectiune", ctx.user)}
      <div class="ct-antet">
        <div>
          <h2 style="margin:0">Depozit CT-Park — secțiune prin rafturi</h2>
          <p style="margin:4px 0 0;color:var(--text-muted);font-size:13px">
            Desenul e la scară, din cotele de montaj: ${poz.length} rânduri de raft de ${ADANCIME} mm,
            lipite câte două la ${SPATE} mm, cu ${GRUPURI.length - 1} culoare de ${CULOAR} mm între grupuri.
          </p>
        </div>
        <label class="ct-comutator"><input type="checkbox" id="ct-cote" checked> cote</label>
      </div>

      <div class="cards">
        <div class="card"><div class="label">Rânduri de raft</div><div class="value">${poz.length}</div></div>
        <div class="card"><div class="label">Culoare de lucru</div><div class="value">${GRUPURI.length - 1} × ${(CULOAR / 1000).toFixed(1)} m</div></div>
        <div class="card"><div class="label">Lățime ocupată</div><div class="value">${(latime / 1000).toFixed(2)} m</div></div>
        <div class="card"><div class="label">Adâncime rând</div><div class="value">${(ADANCIME / 1000).toFixed(1)} m</div></div>
        <div class="card"><div class="label">Rând selectat</div><div class="value" id="ct-ales">—</div></div>
      </div>

      <div class="ct-plansa">${desen()}</div>

      <p class="ct-legenda">
        <span><i style="background:${CULORI.montant}"></i>montanți</span>
        <span><i style="background:${CULORI.contravantuire}"></i>contravântuiri</span>
        <span><i style="background:${CULORI.nivel}"></i>cadru superior</span>
        <span><i style="background:${CULORI.talpa}"></i>tălpi și prinderi</span>
        <span style="color:var(--text-muted)">Click pe un rând ca să-l evidențiezi.</span>
      </p>

      <h2>Trasare — poziția fiecărui rând</h2>
      <p style="margin:-6px 0 10px;color:var(--text-muted);font-size:13px">Distanțe măsurate de la marginea din stânga a zonei de rafturi (rândul 8).</p>
      <table class="table ct-tabel">
        <thead><tr><th>Rând</th><th>De la</th><th>Până la</th><th>Așezare</th></tr></thead>
        <tbody>${randuriTabel}</tbody>
      </table>

      <h2>Locații de stoc definite în ERP</h2>
      ${
        locatii.length
          ? `<table class="table"><thead><tr><th>Locație</th><th>Adresă</th><th>Produse</th><th>Stoc total</th></tr></thead><tbody>
              ${locatii
                .map(
                  (l) =>
                    `<tr><td><a href="/depozite/${l.id}/editare">${esc(l.denumire)}</a></td><td>${esc(l.locatie || "—")}</td><td>${l.produse || 0}</td><td>${Number(l.stoc || 0)}</td></tr>`
                )
                .join("")}
            </tbody></table>
            <p style="font-size:12px;color:var(--text-muted)">
              Desenul ăsta e planul de montaj, nu harta de lucru. Ce marfă stă efectiv în fiecare loc de palet se
              vede în <a href="/stocuri/ct-park">harta depozitului</a>.
            </p>`
          : `<p style="color:var(--text-muted)">Nicio locație definită încă. Se adaugă din <a href="/depozite">Locații</a>.</p>`
      }

      <style>
        .ct-antet { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-bottom:12px; }
        .ct-comutator { font-size:13px; color:var(--text-muted); display:flex; align-items:center; gap:6px; white-space:nowrap; }
        .ct-plansa { background:#fff; border:1px solid var(--border); border-radius:8px; padding:10px; overflow-x:auto; }
        .ct-desen { width:100%; min-width:900px; height:auto; display:block; }
        .ct-desen .rand { cursor:pointer; }
        .ct-desen .rand:hover .zona, .ct-desen .rand:focus .zona { fill:rgba(63,95,196,.07); }
        .ct-desen .rand.ales .zona { fill:rgba(63,95,196,.14); }
        .ct-desen .rand.ales .eticheta { font-weight:700; fill:var(--primary); }
        .ct-desen.fara-cote .cote { display:none; }
        .ct-legenda { display:flex; gap:18px; flex-wrap:wrap; align-items:center; font-size:12px; color:var(--text); margin:10px 0 18px; }
        .ct-legenda i { display:inline-block; width:12px; height:12px; border-radius:2px; margin-right:6px; vertical-align:-1px; }
        .ct-tabel tr.ales td { background:rgba(63,95,196,.10); font-weight:600; }
      </style>
      <script>
        (function () {
          var desen = document.querySelector(".ct-desen");
          if (!desen) return;
          var ales = null;
          function alege(nr) {
            ales = ales === nr ? null : nr;
            desen.querySelectorAll(".rand").forEach(function (g) {
              g.classList.toggle("ales", g.dataset.rand === ales);
            });
            document.querySelectorAll(".ct-tabel tbody tr").forEach(function (tr) {
              tr.classList.toggle("ales", tr.dataset.rand === ales);
            });
            document.getElementById("ct-ales").textContent = ales ? "rândul " + ales : "—";
          }
          desen.querySelectorAll(".rand").forEach(function (g) {
            g.addEventListener("click", function () { alege(g.dataset.rand); });
            g.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); alege(g.dataset.rand); } });
          });
          document.querySelectorAll(".ct-tabel tbody tr").forEach(function (tr) {
            tr.style.cursor = "pointer";
            tr.addEventListener("click", function () { alege(tr.dataset.rand); });
          });
          var bifa = document.getElementById("ct-cote");
          if (bifa) bifa.addEventListener("change", function () { desen.classList.toggle("fara-cote", !bifa.checked); });
        })();
      </script>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "CT-Park — secțiune prin rafturi", active: "/stocuri/ct-park", body }));
}

// ===========================================================================
// HARTA DE LUCRU: rânduri → locuri de palet → marfă
//
// Desenul de mai sus e planul de montaj: bun când se ridică raftul, inutil
// când cauți un palet. Partea asta e cealaltă jumătate — harta pe care o
// folosește omul din depozit.
//
// Structura e cea din hală, nu una inventată: un rând de raft are câmpuri
// (deschiderile dintre montanți) și niveluri; în fiecare câmp, la fiecare
// nivel, încap trei paleți unul lângă altul. Adresa unui loc e „R3-05-2-1" —
// rândul 3, câmpul 5, nivelul 2, poziția 1. Aia se scrie pe etichetă și aia
// se strigă în hală.
//
// Marfa lată stă pe două sau trei locuri, de-aia legătura palet–loc e un
// tabel separat (ct_ocupari), nu o coloană: un palet poate ține mai multe
// locuri, iar un loc e liber sau nu, indiferent câte locuri ține paletul de
// pe el.
// ===========================================================================

// Ce fel de marfă ține o zonă. Lista asta e sursa unică: din ea se fac
// lista derulantă de pe zone, eticheta rândului, formularul de intrare,
// legenda de sub desen ȘI filtrul care validează ce se salvează. De-aia se
// adaugă într-un singur loc.
//
// „Produsele intermediare" au venit pe 24.10.2026, cerute de Vali. Atenție,
// fiindcă e o capcană care s-a văzut deja: ecranul de locuri din recepție
// (modules/receptie.js) are lista LUI, mai lungă și scrisă la singular —
// „materie primă, produs intermediar, produs finit, ambalaje, consumabile".
// Sunt două sisteme de locuri diferite (ct_locuri vs locuri), deci rândurile
// nu se amestecă, dar cuvintele da: cine adaugă o categorie într-un loc
// trebuie să se uite și în celălalt, altfel apar pe ecrane vecine două
// vocabulare pentru aceleași rafturi.
const CATEGORII = ["produse finite", "mărfuri", "produse intermediare", "consumabile", "materie primă"];
const CULORI_CATEGORII = {
  "produse finite": "#2f7d4f",
  "mărfuri": "#2f5d9c",
  "produse intermediare": "#1a6e8e",
  consumabile: "#8a5cc4",
  "materie primă": "#c07018",
  // Scrierea de pe ecranul de recepție, ca un palet venit de acolo să-și
  // păstreze culoarea în loc să cadă pe griul de „nu știu ce e".
  "produs intermediar": "#1a6e8e",
  "produs finit": "#2f7d4f",
};

const nr = (v) => Number(v || 0);
// „1 palet", nu „1 paleți". Mărunt, dar se citește de zeci de ori pe zi.
const plural = (n, unu, multi) => `${nr(n)} ${nr(n) === 1 ? unu : multi}`;
const procent = (v, z = 1) =>
  Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: z, maximumFractionDigits: z }) + "%";
const lei = (v) =>
  Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " lei";

function aziStr() {
  return new Date().toISOString().slice(0, 10);
}

function doua(n) {
  return String(n).padStart(2, "0");
}

// Adresa unui loc. Ordinea e cea în care o caută omul: întâi rândul (unde
// merg), apoi câmpul (cât merg pe rând), apoi nivelul (unde ridic), apoi
// poziția (care din cele trei).
function adresaLoc(rand, camp, nivel, pozitie) {
  return `R${rand}-${doua(camp)}-${nivel}-${pozitie}`;
}

function codPalet(id, data) {
  return `CT${String(data || aziStr()).replace(/-/g, "").slice(2)}-${String(id).padStart(4, "0")}`;
}

// Desenul tehnic de secțiune (rândul văzut din lateral, cu cotele de montaj)
// e scos din meniu: la treaba de zi cu zi nu ajută pe nimeni. Codul și ruta
// rămân întregi — se aprinde înapoi punând asta pe „true", și reapare în
// subnavigație exact unde era.
const ARATA_SECTIUNEA_TEHNICA = false;

// Fiecare vede doar ce poate deschide: un link spre o pagină care răspunde
// „Nu ai acces" nu e navigație, e o capcană. Cine n-are Depozitul — agentul de
// vânzări și, de pe 09.11.2026, oricine altcineva — rămâne cu „Stoc la zi" și
// „Rezervări" (vezi PAGINI_AGENT în lib/auth).
function subtabs(activ, user) {
  const toate = [
    ["/stocuri/ct-park", "Harta depozitului"],
    ["/stocuri/ct-park/tot", "Tot depozitul"],
    ["/stocuri/ct-park/intrare", "Intrare marfă"],
    ["/stocuri/ct-park/muta", "Mută marfă"],
    ["/stocuri/ct-park/iesire", "Ieșire marfă"],
    // Ce s-a scos pentru consum intern, pentru ce și la cererea cui.
    ["/stocuri/ct-park/consum", "Consum intern"],
    // Intrarea și ieșirea cu terminalul în mână, și ce are de scos imprimanta
    // după ele (modules/ct-scaner.js).
    ["/stocuri/ct-park/scaner", "Scaner"],
    ["/stocuri/ct-park/tipar", "De tipărit"],
    ["/stocuri/ct-park/liste-scaner", "Liste de pe scaner"],
    // Avizele se emit de aici (ieșirea pe comandă) și se fac și manual. Le vede
    // doar cine are bifa „Avize” — taburile se filtrează după acces, mai jos.
    ["/avize", "Avize"],
    ["/avize/nou", "Aviz nou"],
    ["/stocuri/ct-park/stoc", "Stoc la zi"],
    // Rezervările agenților făcute din „Stoc la zi" (modules/stoc-la-zi.js).
    ["/stocuri/ct-park/stoc/rezervari", "Rezervări"],
    ["/stocuri/ct-park/paleti", "Paleți în depozit"],
    ["/stocuri/ct-park/configurare", "Configurare rânduri"],
    ["/stocuri/ct-park/plan", "Planul halei"],
  ];
  if (ARATA_SECTIUNEA_TEHNICA) toate.push(["/stocuri/ct-park/sectiune", "Secțiune tehnică"]);
  // Avizele, în bara depozitului, doar pentru cine are Avizele întregi: agentul
  // de vânzări le face de la 18.11.2026 pentru clienții lui, dar le găsește în
  // meniul Comenzi — pe „Stoc la zi" rămâne cu „Stoc la zi" și „Rezervări".
  const { areAvize } = require("../lib/auth");
  const linkuri = user ? toate.filter(([h]) => poateAccesa(user, h) && (!h.startsWith("/avize") || areAvize(user))) : toate;
  // Meniul Depozitului (De livrat, Comenzi deschise, Recepție…) și aici, deasupra
  // taburilor CT-Park (Vali, 03.12.2026: „aceste submeniuri să fie vizibile și
  // direct din Depozit"). Butonul „Depozit" de sus deschide harta, iar harta
  // avea doar taburile ei — meniul se vedea abia după încă un clic. Doar pentru
  // cine are Depozitul; agentul rămâne cu „Stoc la zi" și „Rezervări".
  let meniuDepozit = "";
  try {
    if (user && poateAccesa(user, "/depozit")) meniuDepozit = `<div data-meniu-depozit-pe-ct-park>${require("../lib/render").subnavDepozit("/stocuri/ct-park", user)}</div>`;
  } catch (e) {
    meniuDepozit = "";
  }
  return `${meniuDepozit}<div class="subnav" style="margin-top:-6px">${linkuri
    .map(([h, t]) => `<a href="${h}" class="subnav-link${activ === h ? " activ" : ""}">${esc(t)}</a>`)
    .join("")}</div>`;
}

// Culoarea mărfii pe hartă: aceeași marfă (același cod) = aceeași culoare, pe
// orice rând, la orice deschidere. Vali, 30.10.2026: „fă aceeași marfă ca și
// cod cu aceeași culoare peste tot, fără legendă, doar culori diferite".
// Culoarea iese dintr-un hash al codului (FNV-1a), nu dintr-o listă: nu se
// ține nicăieri și nu se schimbă când apare marfă nouă. Fără cod, după
// denumire; un palet cu mai multe produse e gri dungat — nu e „o marfă".
function cheieMarfa(l) {
  const cod = String((l && l.produs_cod) || "").trim();
  if (cod) return "C:" + cod.toUpperCase();
  const nume = String((l && (l.produs || l.produs_text)) || "").trim();
  if (!nume) return "";
  if (/^\d+ produse:/i.test(nume)) return "MIXT";
  return "N:" + nume.toLowerCase().replace(/\s+/g, " ");
}

function culoareMarfa(cheie) {
  if (!cheie) return { fond: "#eef0f3", margine: "#9aa3ad" };
  if (cheie === "MIXT") return { fond: "repeating-linear-gradient(135deg,#eceff3 0 6px,#dde1e6 6px 12px)", margine: "#868e96" };
  let h = 2166136261;
  for (let i = 0; i < cheie.length; i++) {
    h ^= cheie.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const nuanta = h % 360;
  const sat = 60 + ((h >>> 9) % 3) * 10; // 60 / 70 / 80 %
  const lum = 76 + ((h >>> 12) % 3) * 5; // 76 / 81 / 86 % — textul negru rămâne citeț
  return { fond: `hsl(${nuanta}, ${sat}%, ${lum}%)`, margine: `hsl(${nuanta}, ${Math.min(sat, 70)}%, 40%)` };
}

// Paleta de culori cât mai diferite între ele — Vali, 30.10.2026: „folosește
// culori cât mai diferite între ele la depozit". Aleasă o dată, cu punctul cel
// mai depărtat în OKLab (spațiul în care distanța e cea văzută de ochi):
// fiecare culoare e cât se poate de departe de toate de dinaintea ei și de
// griul locului liber. Primele sunt cele mai diferite, deci cât timp sunt
// puține mărfuri, culorile sunt foarte diferite. `t` e textul care se citește
// mai bine pe ea (contrast ≥ 4,6), `m` marginea, aceeași nuanță mai închisă.
const PALETA_MARFA = [
  { f: "#e11e4b", t: "#fff", m: "#8c132f" }, { f: "#003ce1", t: "#fff", m: "#00258c" }, { f: "#009600", t: "#111", m: "#005d00" }, { f: "#b478ff", t: "#111", m: "#704a9e" },
  { f: "#2dff5a", t: "#111", m: "#1c9e38" }, { f: "#e19600", t: "#111", m: "#8c5d00" }, { f: "#00c3d2", t: "#111", m: "#007982" }, { f: "#870f96", t: "#fff", m: "#54095d" },
  { f: "#784b00", t: "#fff", m: "#4a2f00" }, { f: "#1e7896", t: "#fff", m: "#134a5d" }, { f: "#ff87b4", t: "#111", m: "#9e5470" }, { f: "#f0e13c", t: "#111", m: "#958c25" },
  { f: "#1e87ff", t: "#111", m: "#13549e" }, { f: "#78c34b", t: "#111", m: "#4a792f" }, { f: "#d20fb4", t: "#fff", m: "#820970" }, { f: "#2dffe1", t: "#111", m: "#1c9e8c" },
  { f: "#965a78", t: "#fff", m: "#5d384a" }, { f: "#c3b4ff", t: "#111", m: "#79709e" }, { f: "#873cf0", t: "#fff", m: "#542595" }, { f: "#00692d", t: "#fff", m: "#00411c" },
  { f: "#87874b", t: "#111", m: "#54542f" }, { f: "#a5001e", t: "#fff", m: "#660013" }, { f: "#ff5af0", t: "#111", m: "#9e3895" }, { f: "#4b4b96", t: "#fff", m: "#2f2f5d" },
  { f: "#ff5a00", t: "#111", m: "#9e3800" }, { f: "#b487b4", t: "#111", m: "#705470" }, { f: "#b45a0f", t: "#fff", m: "#703809" }, { f: "#ffb487", t: "#111", m: "#9e7054" },
  { f: "#00a587", t: "#111", m: "#006654" }, { f: "#b4d296", t: "#111", m: "#70825d" }, { f: "#ff3c96", t: "#111", m: "#9e255d" }, { f: "#5a96c3", t: "#111", m: "#385d79" },
  { f: "#6969c3", t: "#fff", m: "#414179" }, { f: "#78e1ff", t: "#111", m: "#4a8c9e" }, { f: "#b40069", t: "#fff", m: "#700041" }, { f: "#d26969", t: "#111", m: "#824141" },
  { f: "#ff96ff", t: "#111", m: "#9e5d9e" }, { f: "#4b5aff", t: "#fff", m: "#2f389e" }, { f: "#00e1a5", t: "#111", m: "#008c66" }, { f: "#691ec3", t: "#fff", m: "#411379" },
];

// Culorile mărfurilor din tot depozitul. Fiecare marfă de pe raft are culoarea
// ei, diferită de a celorlalte cât timp ajung culorile paletei (40); după
// aceea se refolosește culoarea purtată de cele mai puține mărfuri. Culoarea
// se ține în ct_culori_marfa, deci o marfă o păstrează de la o zi la alta, pe
// orice rând; una nouă ia prima culoare liberă — cea mai diferită de cele
// deja folosite. Fără tabel (bază veche), cade pe culoarea din hash.
async function culoriDepozit() {
  const prezente = await db
    .prepare(
      `SELECT DISTINCT pr.cod AS produs_cod, pr.denumire AS produs, p.produs_text
         FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
        WHERE p.data_iesire IS NULL`
    )
    .all()
    .catch(() => []);
  const chei = [...new Set(prezente.map(cheieMarfa).filter((k) => k && k !== "MIXT"))];
  const memorate = await db.prepare("SELECT id, cheie, idx FROM ct_culori_marfa ORDER BY id").all().catch(() => null);
  if (memorate === null) return new Map(chei.map((k) => [k, culoareMarfa(k)]));
  const dupaCheie = new Map(memorate.map((r) => [r.cheie, r]));
  // Cine are culoare de mai demult o păstrează; cei noi vin după, alfabetic.
  const ordine = chei.slice().sort((a, b) => {
    const ra = dupaCheie.get(a), rb = dupaCheie.get(b);
    if (ra && rb) return Number(ra.id) - Number(rb.id);
    if (ra) return -1;
    if (rb) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const N = PALETA_MARFA.length;
  const folosite = new Map();
  const rez = new Map();
  for (const k of ordine) {
    const r = dupaCheie.get(k);
    let idx = r ? Number(r.idx) : -1;
    if (!(idx >= 0 && idx < N) || folosite.get(idx)) {
      idx = -1;
      for (let i = 0; i < N; i++) if (!folosite.get(i)) { idx = i; break; }
      if (idx < 0) {
        let min = Infinity;
        for (let i = 0; i < N; i++) if ((folosite.get(i) || 0) < min) { min = folosite.get(i) || 0; idx = i; }
      }
      await db
        .prepare("INSERT INTO ct_culori_marfa (cheie, idx) VALUES (?, ?) ON CONFLICT (cheie) DO UPDATE SET idx = EXCLUDED.idx")
        .run(k, idx)
        .catch(() => null);
    }
    folosite.set(idx, (folosite.get(idx) || 0) + 1);
    const c = PALETA_MARFA[idx];
    rez.set(k, { fond: c.f, margine: c.m, text: c.t });
  }
  return rez;
}

function pastila(categorie) {
  const c = String(categorie || "").trim();
  if (!c) return "";
  const culoare = CULORI_CATEGORII[c] || "#5a6472";
  return `<span style="display:inline-block;padding:1px 7px;border-radius:10px;font-size:11px;background:${culoare}1a;color:${culoare};border:1px solid ${culoare}55">${esc(c)}</span>`;
}

// Mesajul de după o salvare: verde pentru "gata", roșu pentru "nu merge".
// Textul vine din adresa paginii, deci se scapă întotdeauna.
function mesaje(q) {
  const ok = String((q && q.ok) || "");
  const er = String((q && q.eroare) || "");
  return (
    (er ? `<div class="detail-box" style="border-left:4px solid var(--danger);max-width:860px">${esc(er)}</div>` : "") +
    (ok ? `<div class="detail-box" style="border-left:4px solid #2f7d4f;max-width:860px">${esc(ok)}</div>` : "")
  );
}

// Perechea de butoane care adaugă sau scoate un nivel. Stă în două formulare
// separate fiindcă fiecare e un POST de sine stătător — fără JavaScript, deci
// merge și pe telefonul din hală.
function butoaneNivel(r, inapoi) {
  const f = (spre, semn, titlu, dezactivat) => `<form method="post" action="/stocuri/ct-park/configurare/${r.id}/nivel" style="display:inline">
      <input type="hidden" name="spre" value="${spre}"><input type="hidden" name="inapoi" value="${inapoi || ""}">
      <button class="ct-mic" type="submit" title="${esc(titlu)}"${dezactivat ? " disabled" : ""}>${semn}</button>
    </form>`;
  return `<span class="ct-niv-ctrl">
      ${f("scoate", "−", "Scoate nivelul de sus", nr(r.niveluri) <= 1)}
      <strong>${nr(r.niveluri)}</strong>
      ${f("adauga", "+", "Adaugă un nivel deasupra", nr(r.niveluri) >= 12)}
    </span>`;
}

// Toate locurile unui rând, cu paletul de pe ele (dacă e vreunul). Un palet pe
// trei locuri apare de trei ori — o dată pe fiecare loc — și se strânge la
// desenare.
async function locuriRand(randId) {
  return db
    .prepare(
      `SELECT l.*, p.id AS palet_id, p.cod, p.produs_text, p.cantitate, p.um, p.lot,
              p.data_intrare, p.categorie AS palet_categorie, pr.denumire AS produs, pr.cod AS produs_cod
         FROM ct_locuri l
         LEFT JOIN ct_ocupari o ON o.loc_id = l.id
         LEFT JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL
         LEFT JOIN produse pr ON pr.id = p.produs_id
        WHERE l.rand_id = ?
        ORDER BY l.nivel DESC, l.camp, l.pozitie`
    )
    .all(randId);
}

// Fișa fiecărui palet de pe harta unui rând, pentru mouseover — cererea lui
// Vali, 30.10.2026: „când faci mouseover pe ceva în vizualul de la depozit să
// scrie într-un tooltip toate info despre palet, produs etc."
//
// Se întoarce gata de afișat (texte, nu cifre brute): pagina doar le pune în
// fișă. Trei interogări pentru tot rândul, nu câte una pe palet — un rând plin
// are zeci de paleți.
// ---- Marfa de pe un palet: liniile, rezumatul, produsul după cod -----------
//
// Folosite de „Adaugă" și „Scoate" de pe pagina paletului (cererea lui Vali,
// 30.10.2026: „să pot adăuga sau lua din ea când dau click pe ea").

// Liniile paletului, cu denumirea din nomenclator unde linia n-are text scris.
function liniiPalet(paletId) {
  return db
    .prepare(
      `SELECT pl.id, pl.palet_id, pl.produs_id, pl.cantitate, pl.um, pl.lot, pl.pret_unitar, pl.pret_sursa,
              COALESCE(NULLIF(pl.produs_text, ''), pr.denumire) AS produs_text, pr.cod AS produs_cod,
              pr.unitate_masura AS produs_um
         FROM ct_palet_linii pl LEFT JOIN produse pr ON pr.id = pl.produs_id
        WHERE pl.palet_id = ? ORDER BY pl.id`
    )
    .all(paletId);
}

// Coloanele vechi de pe ct_paleti (harta, eticheta, fișa citesc din ele),
// recalculate din linii — tot prin CPL.rezumat, singurul loc care le face.
async function rescrieRezumat(paletId) {
  const linii = await liniiPalet(paletId);
  const r = CPL.rezumat(linii);
  // La un singur produs, și de unde vine prețul (poate fi acum o medie).
  const cuMarfa = linii.filter((l) => Number(l.cantitate) > CPL.EPS);
  const sursa = cuMarfa.length === 1 ? cuMarfa[0].pret_sursa || null : null;
  await db
    .prepare(
      `UPDATE ct_paleti SET produs_id = ?, produs_text = ?, cantitate = ?, um = ?, lot = ?, pret_unitar = ?,
              pret_sursa = COALESCE(?, pret_sursa) WHERE id = ?`
    )
    .run(r.produs_id, r.produs_text, r.cantitate, r.um, r.lot, r.pret_unitar, sursa, paletId);
  return r;
}

// „Alt produs pe palet": codul vostru întâi (e codul produsului peste tot),
// apoi denumirea exactă. Ce nu se găsește rămâne scris liber, ca la intrare.
async function produsDupaCodSauNume(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  const activ = "COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL";
  return (
    (await db
      .prepare(`SELECT id, cod, denumire, unitate_masura FROM produse WHERE ${activ} AND UPPER(TRIM(COALESCE(cod, ''))) = ? ORDER BY id LIMIT 1`)
      .get(t.toUpperCase())) ||
    (await db
      .prepare(`SELECT id, cod, denumire, unitate_masura FROM produse WHERE ${activ} AND LOWER(TRIM(denumire)) = ? ORDER BY id LIMIT 1`)
      .get(t.toLowerCase())) ||
    null
  );
}

// Stilul desenului de rând (grila, căsuțele, fișa de la mouseover). Același pe
// pagina rândului și pe „Tot depozitul", ca să arate la fel.
const STIL_HARTA = `
        .ct-fata { background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px; overflow-x:auto; }
        .ct-grila { display:flex; flex-direction:column; gap:6px; min-width:600px; }
        .ct-nivel { display:flex; align-items:stretch; gap:8px; }
        .ct-nivel-eticheta { width:58px; flex:none; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:1px; font-weight:600; font-size:12px; color:var(--text-muted); border-right:2px solid var(--border); }
        .ct-nivel-mm { font-weight:400; font-size:10px; }
        /* min-width:0 ține câmpurile unul sub altul pe toate nivelurile. Fără
           el, un nivel cu un palet care are un cuvânt lung în denumire
           („780mm*565mm") se lățea după text, câmpurile lui ieșeau mai late,
           și coloanele o luau razna spre dreapta (poza lui Vali, 30.10.2026).
           Textul lung se taie în căsuță; fișa de la mouseover îl arată întreg. */
        .ct-nivel-campuri { display:flex; gap:8px; flex:1; min-width:0; }
        .ct-camp { flex:1; min-width:96px; }
        .ct-camp-locuri { display:flex; gap:2px; }
        .ct-camp-eticheta { font-size:10px; color:var(--text-muted); text-align:center; margin-top:2px; }
        .ct-loc { flex:1; min-width:26px; border:1px solid var(--border); border-radius:3px; background:#f7f8fa;
                  display:flex; flex-direction:column; align-items:center; justify-content:center; text-decoration:none; color:inherit; overflow:hidden; }
        .ct-loc.ocupat { cursor:pointer; }
        .ct-loc.ocupat:hover { outline:2px solid var(--primary); }
        .ct-loc.lipsa { background:repeating-linear-gradient(45deg,#f0f0f0,#f0f0f0 4px,#fff 4px,#fff 8px); border-style:dashed; }
        .ct-loc.blocat { background:#f0e2e2; }
        .ct-loc-adresa { font-size:10px; color:var(--text-muted); }
        /* Pe un palet, textul ia culoarea aleasă pentru fondul lui (negru sau alb). */
        .ct-loc.ocupat .ct-loc-adresa { color:inherit; opacity:.8; }
        .ct-loc-marfa { font-size:9px; line-height:1.05; text-align:center; padding:0 2px; overflow-wrap:anywhere; }
        .ct-podea { margin-top:6px; margin-left:66px; border-top:3px solid #8a8f98; font-size:11px; color:var(--text-muted); padding-top:2px; }
        /* Ce are atributul hidden chiar se ascunde. Bara „Pune marfă pe
           locurile astea”, bara „Mută aici” și banda de editare pe câmp aveau
           hidden, dar regulile lor de display:flex băteau stilul implicit al
           browserului — deci stăteau la vedere tot timpul. Bara de marfă se
           putea apăsa fără niciun loc ales (și ajungeai la intrare fără loc),
           iar butoanele − / + ale benzii schimbă raftul pe loc. (30.10.2026) */
        [hidden] { display:none !important; }
        /* Fișa paletului la mouseover. */
        .ct-fisa { position:fixed; z-index:50; max-width:340px; pointer-events:none;
          background:var(--surface,#fff); color:var(--text,#1d2733); border:1px solid var(--border,#d9dee5);
          border-radius:8px; box-shadow:0 8px 24px rgba(16,24,40,.18); padding:10px 12px; font-size:12.5px; line-height:1.45; }
        .ct-fisa[hidden] { display:none; }
        .ct-fisa .f-cod { font-weight:700; font-size:13px; }
        .ct-fisa .f-adr { color:var(--text-muted); font-size:11.5px; margin-bottom:6px; }
        .ct-fisa .f-produs { font-weight:600; margin-bottom:4px; }
        .ct-fisa table { border-collapse:collapse; width:100%; }
        .ct-fisa td { padding:1px 0; vertical-align:top; }
        .ct-fisa td.k { color:var(--text-muted); padding-right:10px; white-space:nowrap; }
        .ct-fisa .f-linii { margin:6px 0 0; padding:6px 0 0; border-top:1px solid var(--border,#e1e4e9); }
`;

// Fișa paletului la mouseover: datele paleților (JSON), cardul și scriptul.
function fisaPaletilor(infoPaleti) {
  return `
      ${/* Datele paletilor din randul asta, o singura data, ca JSON — nu cate
           un atribut lung pe fiecare casuta. Semnul „<” e scris \\u003c, ca un text
           de observatii sa nu poata inchide eticheta script. */ ""}
      <script type="application/json" id="ct-info-paleti">${JSON.stringify(infoPaleti).replace(/</g, "\\u003c")}</script>
      <div class="ct-fisa" id="ct-fisa" hidden role="tooltip"></div>
      <script>
      (function () {
        var date = {};
        try { date = JSON.parse(document.getElementById("ct-info-paleti").textContent || "{}"); } catch (e) {}
        var fisa = document.getElementById("ct-fisa");
        function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
        function rand(tbl, k, v) {
          if (v === null || v === undefined || v === "") return;
          var tr = el("tr"); tr.appendChild(el("td", "k", k)); tr.appendChild(el("td", null, v)); tbl.appendChild(tr);
        }
        function arata(p) {
          fisa.innerHTML = "";
          fisa.appendChild(el("div", "f-cod", p.cod || ("palet #" + p.id)));
          if (p.adrese) fisa.appendChild(el("div", "f-adr", p.adrese));
          fisa.appendChild(el("div", "f-produs", p.produs || "marfă fără denumire"));
          var t = el("table");
          rand(t, "Cantitate", p.cantitate);
          rand(t, "Lot", p.lot);
          rand(t, "Categorie", p.categorie);
          rand(t, "Furnizor", p.furnizor);
          rand(t, "Intrat", p.intrat);
          rand(t, "Preț intrare", p.pret);
          rand(t, "Valoare", p.valoare);
          rand(t, "Pus de", p.pus_de);
          rand(t, "Observații", p.observatii);
          fisa.appendChild(t);
          if (p.linii && p.linii.length > 1) {
            var l = el("div", "f-linii");
            l.appendChild(el("div", "k", "Pe palet:"));
            p.linii.forEach(function (x) { l.appendChild(el("div", null, "• " + x)); });
            fisa.appendChild(l);
          }
          fisa.hidden = false;
        }
        function muta(ev) {
          var x = ev.clientX + 16, y = ev.clientY + 16;
          var w = fisa.offsetWidth, h = fisa.offsetHeight;
          if (x + w > window.innerWidth - 8) x = Math.max(8, ev.clientX - w - 16);
          if (y + h > window.innerHeight - 8) y = Math.max(8, ev.clientY - h - 16);
          fisa.style.left = x + "px"; fisa.style.top = y + "px";
        }
        // Doar cu mouse-ul. Pe telefon nu exista mouseover: o atingere ar fi
        // aratat fisa, iar Safari pe iPhone, cand pagina se schimba la
        // atingere, nu mai trimite click-ul — paletul s-ar fi deschis abia la a
        // doua atingere, iar la mutare paletul n-ar fi fost prins din prima.
        // Cu pointerType "mouse", pe telefon atingerea face ce facea si inainte.
        function eMouse(ev) { return ev.pointerType === "mouse"; }
        document.addEventListener("pointerover", function (ev) {
          if (!eMouse(ev)) return;
          var c = ev.target.closest && ev.target.closest(".ct-loc[data-palet]");
          if (!c) return;
          var p = date[c.getAttribute("data-palet")];
          if (!p) return;
          arata(p); muta(ev);
        });
        document.addEventListener("pointermove", function (ev) { if (eMouse(ev) && !fisa.hidden) muta(ev); });
        document.addEventListener("pointerout", function (ev) {
          var c = ev.target.closest && ev.target.closest(".ct-loc[data-palet]");
          if (!c) return;
          if (ev.relatedTarget && c.contains(ev.relatedTarget)) return;
          fisa.hidden = true;
        });
        window.addEventListener("scroll", function () { fisa.hidden = true; }, { passive: true });
        // Intors cu „Inapoi" de pe pagina paletului: fisa ramasa din cache pleaca.
        window.addEventListener("pageshow", function () { fisa.hidden = true; });
      })();
      </script>`;
}

// Desenul unui rând: nivelurile, de sus în jos, cu câmpurile și locurile lor.
// Același pe pagina rândului și pe „Tot depozitul" (toate rândurile unul sub
// altul — Vali, 30.10.2026), ca să arate la fel: aceleași culori, F/L, căsuțe
// duble. `alegere`: pe pagina rândului locurile libere sunt căsuțe de bifat;
// altfel, linkuri spre intrarea de marfă pe locul ăla.
function desenRand(r, plan, locuri, etCamp, culoriMarfa, { alegere = true } = {}) {
  const niveluri = plan.niveluri;
  const peCamp = plan.peCamp;
  const h = new Map();
  for (const l of locuri) h.set(`${l.nivel}|${l.camp}|${l.pozitie}`, l);
  // Câte locuri ține fiecare palet din rândul ăsta. Îl pun pe fiecare căsuță
  // ocupată, ca modul de mutare să poată spune din prima „mai alege două".
  const cateLocuriArePalet = new Map();
  for (const l of locuri) if (l.palet_id) cateLocuriArePalet.set(Number(l.palet_id), (cateLocuriArePalet.get(Number(l.palet_id)) || 0) + 1);

  // Desenul e la scară pe verticală: un nivel de 2,2 m se vede mai înalt
  // decât unul de 1,2 m. Altfel „designul de stocare" arată la fel oricum
  // l-ai configura, și nu se vede ce-ai făcut.
  const PX_PE_MM = 0.024;
  const inaltimePx = (mm) => Math.max(26, Math.min(120, Math.round(nr(mm) * PX_PE_MM)));

  let grila = "";
  for (let i = niveluri.length - 1; i >= 0; i--) {
    const n = niveluri[i];
    const nivel = n.nivel;
    const hPx = inaltimePx(n.inaltime);
    let celule = "";
    for (let camp = 1; camp <= nr(r.campuri); camp++) {
      // Câmpul ăsta nu urcă până aici: rândul e mai scund pe porțiunea lui.
      // Desenăm un gol de aceeași lățime, ca să nu se decaleze grila și ca
      // să se vadă silueta adevărată a raftului, nu una dreaptă inventată.
      if (nivel > (peCamp.get(camp) || 0)) {
        const goluri = new Array(plan.locuriLa(camp, nivel))
          .fill(`<div class="ct-loc fara-raft" style="height:${hPx}px"></div>`)
          .join("");
        celule += `<div class="ct-camp gol" data-nivel="${nivel}" data-camp="${camp}" title="Câmpul ${camp} are ${peCamp.get(camp) || 0} niveluri — aici nu e raft">
            <div class="ct-camp-locuri">${goluri}</div>
            <div class="ct-camp-eticheta">&nbsp;</div>
          </div>`;
        continue;
      }
      let pozitii = "";
      // Câți paleți intră AICI, nu pe nivel în general: un câmp dintr-un
      // sector de 2 paleți are două căsuțe, nu trei. Cum .ct-camp e
      // flex:1 și .ct-loc la fel, cele două ies mai late în aceeași
      // deschidere — adică exact ce se vede în hală.
      for (let poz = 1; poz <= plan.locuriLa(camp, nivel); poz++) {
        const l = h.get(`${nivel}|${camp}|${poz}`);
        if (!l) {
          pozitii += `<div class="ct-loc lipsa" style="height:${hPx}px"></div>`;
          continue;
        }
        const ocupat = !!l.palet_id;
        const culoare = ocupat ? culoriMarfa.get(cheieMarfa(l)) || culoareMarfa(cheieMarfa(l)) : null;
        const titlu = ocupat
          ? `${l.adresa} · ${l.produs || l.produs_text || "marfă"} · ${nr(l.cantitate) || "?"} ${l.um || ""} · intrat ${l.data_intrare}`
          : `${l.adresa} · liber${l.categorie ? " · zonă " + l.categorie : ""}`;
        // Locul OCUPAT ramane link catre paletul lui. Locul LIBER era un div
        // mort: se vedea ca e liber si atat. Acum e o casuta bifabila —
        // arati cu degetul unde vrei marfa, exact ca in hala, in loc sa
        // speri ca propunerea automata nimereste raftul la care te gandeai.
        // `data-loc` e pentru modul de editare: acolo un click pe loc nu-l
        // mai alege pentru marfă, ci îl scoate din uz sau îl repune.
        if (ocupat) {
          // Un palet lat (pe 2–3 locuri lipite) se desenează ca O SINGURĂ
          // căsuță dublă sau triplă, cât locurile pe care le ține — cererea
          // lui Vali, 30.10.2026. Lățimea iese exact cât k căsuțe plus
          // golurile dintre ele (flex-grow k, bază (k−1)×2 px — golul e de
          // 2 px), deci marginile rămân aliniate cu nivelurile de deasupra.
          let k = 1;
          while (poz + k <= plan.locuriLa(camp, nivel)) {
            const urm = h.get(`${nivel}|${camp}|${poz + k}`);
            if (!urm || Number(urm.palet_id) !== Number(l.palet_id)) break;
            k++;
          }
          const adrese = [];
          for (let j = 0; j < k; j++) adrese.push(h.get(`${nivel}|${camp}|${poz + j}`).adresa);
          const eticheta = k > 1 ? `${l.pozitie}–${Number(l.pozitie) + k - 1}` : String(l.pozitie);
          const titluLat = k > 1 ? titlu.replace(l.adresa, adrese.join(" + ")) : titlu;
          const latime = k > 1 ? `flex:${k} ${k} ${(k - 1) * 2}px;min-width:${k * 26 + (k - 1) * 2}px;` : "";
          // Fără `title`: pe un loc ocupat, la mouseover apare fișa paletului
          // (scriptul de mai jos), iar un title ar fi pus încă o etichetă
          // galbenă peste ea. Textul scurt rămâne pentru cititoarele de ecran.
          pozitii += `<a href="/stocuri/ct-park/palet/${l.palet_id}" class="ct-loc ocupat${k > 1 ? " lat" : ""}${nr(l.blocat) ? " blocat" : ""}"
              aria-label="${esc(titluLat)}" data-adresa="${esc(adrese.join(" + "))}" data-loc="${l.id}" data-ocupat="1"
              data-palet="${l.palet_id}" data-palet-locuri="${cateLocuriArePalet.get(Number(l.palet_id)) || 1}" data-latime="${k}"
              data-marfa="${esc(String(l.produs || l.produs_text || "marfă").slice(0, 40))}"
              style="${latime}height:${hPx}px;background:${culoare.fond};border-color:${culoare.margine}${culoare.text ? `;color:${culoare.text}` : ""}">
              <span class="ct-loc-adresa">${esc(eticheta)}</span>
              <span class="ct-loc-marfa">${esc(String(l.produs || l.produs_text || "").slice(0, k > 1 ? 22 * k : 22))}</span>
            </a>`;
          poz += k - 1;
        } else if (nr(l.blocat)) {
          pozitii += `<div class="ct-loc liber blocat" title="${esc(titlu)} · scos din uz" data-adresa="${esc(l.adresa)}"
              data-loc="${l.id}" data-blocat="1" style="height:${hPx}px">
              <span class="ct-loc-adresa">${esc(String(l.pozitie))}</span></div>`;
        } else if (!alegere) {
          // Pe „Tot depozitul": locul liber duce la intrarea de marfă, cu
          // locul ăsta deja ales.
          pozitii += `<a class="ct-loc liber" href="/stocuri/ct-park/intrare?rand=${r.id}&amp;locuri=${l.id}"
              title="${esc(titlu)} · click ca să pui marfă aici" data-adresa="${esc(l.adresa)}" style="height:${hPx}px">
              <span class="ct-loc-adresa">${esc(String(l.pozitie))}</span></a>`;
        } else {
          pozitii += `<label class="ct-loc liber alegibil" title="${esc(titlu)}" data-adresa="${esc(l.adresa)}"
              data-loc="${l.id}" style="height:${hPx}px">
              <input type="checkbox" name="loc" value="${l.id}" data-adresa="${esc(l.adresa)}"
                     data-nivel="${nivel}" data-camp="${camp}" data-pozitie="${l.pozitie}">
              <span class="ct-loc-adresa">${esc(String(l.pozitie))}</span>
            </label>`;
        }
      }
      const zona = h.get(`${nivel}|${camp}|1`);
      celule += `<div class="ct-camp" data-nivel="${nivel}" data-camp="${camp}">
          <div class="ct-camp-locuri">${pozitii}</div>
          <div class="ct-camp-eticheta">${etCamp.get(camp) || camp}${zona && zona.categorie ? ` · ${esc(zona.categorie)}` : ""}</div>
        </div>`;
    }
    grila += `<div class="ct-nivel">
        <div class="ct-nivel-eticheta" title="${esc(n.eticheta || "")}">
          <span>N${nivel}</span>
          <span class="ct-nivel-mm">${(n.inaltime / 1000).toFixed(2)} m</span>
          <span class="ct-nivel-mm">${n.locuri} pal.</span>
        </div>
        <div class="ct-nivel-campuri">${celule}</div>
      </div>`;
  }
  return grila;
}

async function infoPaletiPentruHarta(ids) {
  const lista = [...new Set((ids || []).map(Number).filter(Boolean))];
  if (!lista.length) return {};
  const semne = lista.map(() => "?").join(",");
  const cuFurnizor = await areColoana("ct_paleti", "furnizor_id");
  const paleti = await db
    .prepare(
      `SELECT p.id, p.cod, p.produs_text, p.cantitate, p.um, p.lot, p.categorie, p.data_intrare,
              p.pret_unitar, p.pret_sursa, p.observatii, p.creat_de,
              pr.denumire AS produs, pr.cod AS produs_cod
              ${cuFurnizor ? ", p.furnizor_text, f.nume AS furnizor_nume" : ""}
         FROM ct_paleti p
         LEFT JOIN produse pr ON pr.id = p.produs_id
         ${cuFurnizor ? "LEFT JOIN parteneri f ON f.id = p.furnizor_id" : ""}
        WHERE p.id IN (${semne})`
    )
    .all(...lista)
    .catch(() => []);
  const adrese = await db
    .prepare(
      `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id
        WHERE o.palet_id IN (${semne}) ORDER BY l.nivel, l.camp, l.pozitie`
    )
    .all(...lista)
    .catch(() => []);
  const linii = await db
    .prepare(
      `SELECT pl.palet_id, pl.produs_text, pl.cantitate, pl.um, pl.lot, pr.denumire AS produs
         FROM ct_palet_linii pl LEFT JOIN produse pr ON pr.id = pl.produs_id
        WHERE pl.palet_id IN (${semne}) AND COALESCE(pl.cantitate, 0) > 0
        ORDER BY pl.id`
    )
    .all(...lista)
    .catch(() => []);

  const cifra = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
  const bani = (v) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const azi = Date.parse(aziStr());
  const out = {};
  for (const p of paleti) {
    const id = Number(p.id);
    const um = String(p.um || "").trim();
    const cant = nr(p.cantitate);
    const pret = nr(p.pret_unitar);
    const intrare = String(p.data_intrare || "").slice(0, 10);
    const zile = intrare ? Math.round((azi - Date.parse(intrare)) / 86400000) : null;
    const produs = p.produs || p.produs_text || "";
    const liniiPalet = linii.filter((x) => Number(x.palet_id) === id);
    out[id] = {
      id,
      cod: p.cod || "",
      adrese: adrese.filter((a) => Number(a.palet_id) === id).map((a) => a.adresa).join(" + "),
      produs: produs + (p.produs_cod ? ` (${p.produs_cod})` : ""),
      cantitate: cant ? `${cifra(cant)} ${um}`.trim() : "nescrisă",
      lot: p.lot || "",
      categorie: p.categorie || "",
      furnizor: (cuFurnizor && (p.furnizor_nume || p.furnizor_text)) || "",
      intrat: intrare
        ? `${intrare.slice(8, 10)}.${intrare.slice(5, 7)}.${intrare.slice(0, 4)}${zile !== null && zile >= 0 ? ` · ${zile === 0 ? "azi" : zile === 1 ? "acum o zi" : `acum ${zile} zile`}` : ""}`
        : "",
      pret: pret ? `${bani(pret)} lei${um ? " / " + um : ""}${p.pret_sursa ? ` (${p.pret_sursa})` : ""}` : "",
      valoare: pret && cant ? `${bani(pret * cant)} lei` : "",
      pus_de: p.creat_de || "",
      observatii: p.observatii || "",
      linii: liniiPalet.map((x) => `${x.produs || x.produs_text || "?"} — ${cifra(x.cantitate)} ${x.um || ""}${x.lot ? ` · lot ${x.lot}` : ""}`.trim()),
    };
  }
  return out;
}


// Grosimea grinzii de sub un nivel. Intră în înălțimea totală a rândului, deci
// stă aici, nu în desen — se vede în cifrele de pe pagina de configurare.
const GRINDA = 140;

// O coloană adăugată ulterior poate să nu existe încă: fișierul cu migrarea
// se urcă separat de cel cu codul, iar între cele două deploy-uri baza e mai
// veche decât aplicația. O pagină n-are voie să cadă cu 500 din cauza asta —
// deci întrebăm baza ce coloane are și ne purtăm după. Răspunsul se ține minte
// pe toată viața procesului: schema nu se schimbă sub noi fără o repornire.
const coloaneStiute = new Map();
async function areColoana(tabel, coloana) {
  const cheie = tabel + "." + coloana;
  if (coloaneStiute.has(cheie)) return coloaneStiute.get(cheie);
  let are = false;
  try {
    const r = await db
      .prepare("SELECT 1 AS x FROM information_schema.columns WHERE table_name = ? AND column_name = ?")
      .get(tabel, coloana);
    are = Boolean(r);
  } catch (e) {
    are = false;
  }
  coloaneStiute.set(cheie, are);
  return are;
}

// ---- Punerea mărfii pe locuri ----------------------------------------------
// Fiecare grup de locuri devine un palet (un grup de 2–3 locuri lipite = un
// palet lat). Se cheamă din două locuri: confirmarea locurilor propuse
// (/ocupa) și „Adaugă marfă" direct, când locul a fost ales pe hartă sau scris
// în căsuțe. Un singur loc de cod, ca cele două să nu ajungă să scrie paletul
// diferit.
//
// CE S-A STRICAT (30.10.2026): /ocupa folosea `cuFurnizorLaIntrare`, o
// variabilă definită doar în pasul dinainte. La fiecare confirmare pagina
// cădea cu „cuFurnizorLaIntrare is not defined" și nu se salva nimic — nici
// marfa, nici locul ales. Acum întrebarea despre coloană se pune aici, unde
// se și folosește.
// Rândul de recepție din care vine marfa, pentru Intrare marfă: ce e, cât a
// venit, cât s-a pus deja pe raft și cât mai e de pus. Vali, 05.11.2026:
// „recepție marfă: când preiau spun și unde îl plasez, pe ce rafturi, loc".
async function dinReceptie(lid) {
  if (!lid) return null;
  const l = await db
    .prepare(
      `SELECT l.*, r.id AS rid, r.numar AS receptie_numar, r.partener_id, r.sursa, r.comanda_productie_id,
              pa.tip AS partener_tip, p.denumire, p.unitate_masura
         FROM receptii_linii l
         JOIN receptii r ON r.id = l.receptie_id
         LEFT JOIN produse p ON p.id = l.produs_id
         LEFT JOIN parteneri pa ON pa.id = r.partener_id
        WHERE l.id = ?`
    )
    .get(lid)
    .catch(() => null);
  if (!l) return null;
  // Marfa venită din producție poartă furnizorul ales acolo pentru material
  // (lib/furnizor-comanda.js): paletul știe de la cine e folia din el.
  const dinProductie =
    !["furnizor", "ambele"].includes(String(l.partener_tip || "")) && nr(l.comanda_productie_id)
      ? await require("../lib/furnizor-comanda").furnizorReceptiei({ sursa: l.sursa, comanda_productie_id: l.comanda_productie_id })
      : { furnizor_id: null, furnizor_text: null, nume: "" };
  const pus = await db
    .prepare(`SELECT COALESCE(SUM(${require("../lib/gata-productie").cantPusa("x")}), 0) AS c FROM ct_paleti x WHERE x.receptie_linie_id = ?`)
    .get(lid)
    .catch(() => ({ c: 0 }));
  const primit = nr(l.cantitate_primita);
  return {
    linie_id: Number(l.id),
    receptie_id: Number(l.rid),
    numar: l.receptie_numar || "#" + l.rid,
    produs_id: l.produs_id ? Number(l.produs_id) : null,
    denumire: l.denumire || l.produs_text || "",
    produs_text: l.produs_id ? "" : l.produs_text || "",
    um: l.um || l.unitate_masura || "",
    lot: l.lot || "",
    pret: l.pret_unitar == null ? "" : String(l.pret_unitar).replace(".", ","),
    furnizor_id: ["furnizor", "ambele"].includes(String(l.partener_tip || "")) ? Number(l.partener_id) : dinProductie.furnizor_id,
    furnizor_text: dinProductie.furnizor_text || "",
    furnizor_nume: dinProductie.nume || "",
    primit,
    pus: nr(pus && pus.c),
    ramas: Math.max(0, Math.round((primit - nr(pus && pus.c)) * 1000) / 1000),
    // Ce vine din producția noastră e produs finit.
    categorie: l.sursa === "productie" ? "produse finite" : "",
    sursa: l.sursa,
  };
}

// ---- Prețul de intrare ------------------------------------------------------
//
// Vali, 11.11.2026, cu poza listei de paleți („107 paleți n-au preț la
// intrare"): „să pot pune preț de intrare de aici / modifica la care nu au, și
// să fie obligatoriu de introdus la intrare marfă în depozit preț intrare".
//
// REGULA. Un palet nu mai intră în depozit fără preț. Prețul e, în ordine:
//   1. ce a scris omul („scris la intrare");
//   2. ce știe ERP-ul: prețul de pe rândul recepției din care vine marfa
//      („prețul din recepție"), apoi costul produsului — rețeta, costul de
//      producție, prețul de achiziție, în ordinea din Produse (costBaza).
// Dacă nu-l știe nimeni, intrarea e refuzată cu MESAJ_FARA_PRET. Două
// excepții, amândouă pentru că omul din depozit n-are de unde ști prețul și
// l-ar scrie din burtă ca să treacă:
//   • marfa care pleacă direct la client sau în fulfillment, fără raft
//     (opt.faraPret la puneMarfa): paletul există doar ca să rămână urma
//     ieșirii, iar un drum spre client nu se oprește pentru un preț;
//   • marfa făcută de noi (recepția din producție, cererea depozitului către
//     producție) al cărei produs n-are cost: prețul ei e costul din rețetă,
//     nu ceva de pe o factură. Paletul intră fără preț, se vede în „Paleți în
//     depozit → fără preț", iar prețul îl pune biroul.
//
// Prețul scris egal cu cel propus își păstrează sursa: formularul vine cu
// propunerea gata scrisă, iar „scris la intrare" ar minți despre de unde e.
// „7,35" și „7.35" sunt același preț: căsuța e text, ca să primească virgula.
//
// ÎN LEI SAU ÎN VALUTĂ (Vali, 17.11.2026: „prețurile se introduc în RON sau
// EUR; se păstrează cursul introdus sau BNR; odată plasat, așa rămâne… la
// marfa intrată în stoc sau oriunde"). Prețul se poate scrie și în euro sau
// dolari, cum e pe factura furnizorului. Pe palet rămâne în lei — din el iese
// valoarea stocului și costul cu care pleacă marfa —, trecut la cursul ales:
// BNR-ul zilei sau cel scris de om. Sursa ține minte din ce s-a făcut: „scris
// la intrare: 1,25 EUR × 5,0912 (BNR din 17.11.2026)". Cursul nu se mai
// recalculează: paletul intrat ieri rămâne cu leii lui de ieri.
// (lib/pret-valuta.js; câmpurile `pret_moneda` și `pret_curs`.)
const MESAJ_FARA_PRET =
  "Scrie prețul de intrare, pe unitatea de măsură — în lei sau, cu moneda aleasă, în euro ori dolari. ERP-ul nu-l știe: marfa n-are preț nici în recepție, nici pe produs.";
// Șase zecimale: o etichetă costă 0,016678 lei, iar la patru zecimale s-ar pierde.
// Niciun palet pe loc fără denumirea mărfii (Vali, 11.11.2026: „Nu trebuie să
// bage produs fără denumire pe spațiu" — CT261111-0370 intrase cu 1.515, fără
// nume și fără unitate). Produs din catalog sau denumire scrisă: una din două.
const MESAJ_FARA_NUME = "Spune ce marfă e: alege produsul din catalog sau scrie denumirea. Un palet fără denumire nu se pune pe loc.";
const areNume = (b) => nr(b && b.produs_id) > 0 || String((b && b.produs_text) || "").trim() !== "";
const rotPret = (x) => Math.round(nr(x) * 1e6) / 1e6;
const acelasiPret = (a, b) => Math.abs(nr(a) - nr(b)) <= Math.max(1e-6, Math.abs(nr(b)) * 1e-6);
// Cum se scrie un preț într-o căsuță sau într-un mesaj: „7,35", „0,016678".
const scriePret = (x) => String(rotPret(x)).replace(".", ",");
const cuPret = (v, sursa) => (rotPret(v) > 0 ? { pret: rotPret(v), sursa } : null);

// Costul unui produs, din rândul lui din nomenclator.
function costDinProdus(p) {
  if (!p) return null;
  if (nr(p.cost_reteta) > 0) {
    const lipsa = Math.round(nr(p.cost_reteta_lipsa));
    return cuPret(p.cost_reteta, lipsa > 0 ? `costul din rețetă (${plural(lipsa, "componentă fără cost", "componente fără cost")})` : "costul din rețetă");
  }
  if (nr(p.pret_productie) > 0) return cuPret(p.pret_productie, "costul de producție de pe produs");
  if (nr(p.pret_achizitie) > 0) return cuPret(p.pret_achizitie, "preț de achiziție de pe produs");
  return null;
}
const COLOANE_COST = "cost_reteta, cost_reteta_lipsa, pret_productie, pret_achizitie";
async function costProdus(produsId) {
  if (!nr(produsId)) return null;
  return costDinProdus(await db.prepare(`SELECT ${COLOANE_COST} FROM produse WHERE id = ?`).get(nr(produsId)).catch(() => null));
}

// Ce știe ERP-ul despre prețul mărfii, fără ce a scris omul.
async function pretStiut(b) {
  const m = b || {};
  if (nr(m.receptie_linie_id)) {
    // Prețul scris în valută pe rândul recepției (sau venit dintr-o comandă
    // la furnizor în valută) își poartă nota: din ce s-au făcut leii.
    const l = await db.prepare("SELECT * FROM receptii_linii WHERE id = ?").get(nr(m.receptie_linie_id)).catch(() => null);
    const r = l ? cuPret(l.pret_unitar, "prețul din recepție" + (String(l.pret_nota || "").trim() ? ": " + String(l.pret_nota).trim() : "")) : null;
    if (r) return r;
  }
  return costProdus(m.produs_id);
}

// Marfa făcută de noi: vine dintr-o recepție din producție sau dintr-o cerere
// a depozitului către producție.
async function dinProductiaNoastra(b) {
  const m = b || {};
  if (nr(m.receptie_linie_id)) {
    const r = await db
      .prepare("SELECT r.sursa FROM receptii_linii l JOIN receptii r ON r.id = l.receptie_id WHERE l.id = ?")
      .get(nr(m.receptie_linie_id))
      .catch(() => null);
    if (r && r.sursa === "productie") return true;
  }
  if (nr(m.aprovizionare_id)) {
    const a = await db.prepare("SELECT sursa FROM aprovizionari WHERE id = ?").get(nr(m.aprovizionare_id)).catch(() => null);
    if (a && a.sursa === "productie") return true;
  }
  return false;
}
// Poate intra și fără preț? (cele două excepții de mai sus)
async function intraSiFaraPret(b, opt) {
  return Boolean(opt && opt.faraPret) || (await dinProductiaNoastra(b));
}
// Întrebarea paginilor, înainte să facă paleți: marfa are preț sau are voie fără?
async function pretInRegula(b, opt) {
  return Boolean(await pretDeIntrare(b)) || (await intraSiFaraPret(b, opt));
}

// Moneda în care e scris prețul din formular: lei, sau valută cu cursul ei.
// { ok: false, eroare } când nu se poate trece în lei (curs greșit, BNR mut).
const valutaPretului = (b) => PV.dinFormular(b, require("./curs").laZiua);

// Prețul cu care intră marfa și de unde e luat; null dacă nu-l știe nimeni.
async function pretDeIntrare(b) {
  const scris = CI.cifra(b && b.pret_unitar);
  const stiut = await pretStiut(b);
  if (scris !== null && scris > 0) {
    // Un preț scris în valută, cu un curs care nu se poate folosi, nu e un
    // preț: paginile spun de ce (valutaPretului), iar aici nu trece nimic cu
    // leii ghiciți.
    const ales = await valutaPretului(b);
    if (!ales.ok) return null;
    const lei = PV.inLei(scris, ales);
    return stiut && acelasiPret(lei, stiut.pret) ? stiut : { pret: rotPret(lei), sursa: PV.sursa("scris la intrare", scris, ales) };
  }
  return stiut;
}

async function puneMarfa(ctx, b, grupuri, cantitatePalet, opt) {
  // Paginile verifică înainte; aici e plasa, pentru orice altă cale.
  if (!areNume(b)) throw new Error(MESAJ_FARA_NUME);
  const data = aziStr();
  const cuFurnizor = await areColoana("ct_paleti", "furnizor_id");

  // Costul cu care intră paletul (pretDeIntrare, mai sus). Paginile verifică
  // înainte și îi spun omului ce are de scris; aici e plasa, ca nicio cale
  // ocolită să nu lase un palet fără preț pe raft.
  const valuta = await valutaPretului(b);
  if (!valuta.ok) throw new Error(valuta.eroare);
  const pi = await pretDeIntrare(b);
  if (!pi && !(await intraSiFaraPret(b, opt))) throw new Error(MESAJ_FARA_PRET);
  const pretPalet = pi ? pi.pret : null;
  const pretSursa = pi ? pi.sursa : null;

  // Categoria simplă a paletului: ce a ales omul sau, dacă n-a ales nimic, cea
  // a produsului (lib/stoc-categorii.js). Fără asta, paleții intrau fără
  // categorie de câte ori câmpul rămânea necompletat.
  const categoriePalet = CATEGORII.includes(String(b.categorie || ""))
    ? String(b.categorie)
    : await require("../lib/stoc-categorii").tipPentruPaletNou(nr(b.produs_id)).catch(() => null);

  const idPaleti = [];
  for (const locuri of grupuri) {
    // Verificăm din nou că locurile sunt libere: între propunere și
    // confirmare poate să fi pus altcineva ceva acolo.
    let libere = true;
    for (const locId of locuri) {
      const ocupat = await db
        .prepare(`SELECT 1 AS x FROM ct_ocupari o JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL WHERE o.loc_id = ?`)
        .get(locId);
      if (ocupat) libere = false;
    }
    if (!libere) continue;

    const r = await db
      .prepare(
        `INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, lot, categorie, data_intrare, observatii, creat_de, pret_unitar, pret_sursa${cuFurnizor ? ", furnizor_id, furnizor_text" : ""})
         VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${cuFurnizor ? ", ?, ?" : ""}) RETURNING id`
      )
      .run(
        nr(b.produs_id) || null,
        String(b.produs_text || "").trim() || null,
        nr(cantitatePalet) || null,
        // Cu cât a intrat: nu se mai schimbă, orice ar pleca apoi din palet
        // (lib/gata-productie.js, cantPusa).
        nr(cantitatePalet) || null,
        String(b.um || "").trim() || null,
        String(b.lot || "").trim() || null,
        categoriePalet,
        data,
        String(b.observatii || "").trim() || null,
        ctx.user ? ctx.user.nume : null,
        pretPalet,
        pretSursa,
        ...(cuFurnizor ? [nr(b.furnizor_id) || null, String(b.furnizor_text || "").trim() || null] : [])
      );
    const id = r.lastInsertRowid;
    if (!id) continue;
    await db.prepare("UPDATE ct_paleti SET cod = ? WHERE id = ?").run(codPalet(id, data), id);
    // Paletul venit dintr-o recepție o ține minte (vezi modules/receptie.js):
    // recepția știe astfel cât mai e de pus pe raft.
    if (nr(b.receptie_linie_id)) {
      await db
        .prepare("UPDATE ct_paleti SET receptie_id = ?, receptie_linie_id = ? WHERE id = ?")
        .run(nr(b.receptie_id) || null, nr(b.receptie_linie_id), id)
        .catch(() => null);
    }
    // La fel paletul pus dintr-o cerere a depozitului (lib/gata-productie.js):
    // lista „Gata din producție" știe astfel cât mai e de alocat din ea.
    if (nr(b.aprovizionare_id)) {
      await db.prepare("UPDATE ct_paleti SET aprovizionare_id = ? WHERE id = ?").run(nr(b.aprovizionare_id), id).catch(() => null);
    }
    // Paletul făcut pentru o ieșire directă (fără raft): unde pleacă. Până
    // pleacă, stă în „Pregătite pentru ieșire" (modules/gata-productie.js).
    if (["comanda", "fulfillment", "productie"].includes(String(b.iesire_plan || ""))) {
      await db
        .prepare("UPDATE ct_paleti SET iesire_plan = ?, iesire_comanda_id = ? WHERE id = ?")
        .run(String(b.iesire_plan), nr(b.iesire_comanda_id) || null, id)
        .catch(() => null);
      // Direct în producție: comanda de producție pentru care pleacă (Vali, 17.12.2026).
      if (String(b.iesire_plan) === "productie" && nr(b.iesire_productie_id)) {
        await db.prepare("UPDATE ct_paleti SET iesire_productie_id = ? WHERE id = ?").run(nr(b.iesire_productie_id), id).catch(() => null);
      }
    }
    for (const locId of locuri) await db.prepare("INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (?, ?)").run(id, locId);
    // Linia paletului (lib/ct-palet-linii.js): conținutul lui, de unde se vor
    // face ieșirile parțiale. Migrarea de la pornire o scrie oricum pentru
    // paleții care n-o au; aici se scrie pe loc, ca paletul să fie întreg din
    // prima clipă, nu de la următorul deploy.
    await db
      .prepare(
        `INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        nr(b.produs_id) || null,
        String(b.produs_text || "").trim() || null,
        nr(cantitatePalet) || 0,
        String(b.um || "").trim() || null,
        String(b.lot || "").trim() || null,
        pretPalet,
        pretSursa
      )
      .catch(() => null);
    // Fiecare intrare are lot (lib/loturi.js): cel scris de om, altfel unul dat de ERP.
    await require("../lib/loturi").asigura(id);
    idPaleti.push(id);
  }
  // Pe paleți e mai mult decât scria recepția că a venit: recepția ia
  // cantitatea de pe paleți (modules/receptie.js, aliniazaLaPaleti).
  if (nr(b.receptie_linie_id) && idPaleti.length) {
    await require("./receptie")
      .aliniazaLaPaleti(nr(b.receptie_linie_id), ctx.user)
      .catch((e) => console.error("[ct-park] recepția, după paleți:", e.message));
  }
  // Cererea care și-a primit paletul e „intrată în stoc", iar comanda
  // clientului merge mai departe (lib/gata-productie.js, dupaPunere).
  if (nr(b.aprovizionare_id) && idPaleti.length) {
    await require("../lib/gata-productie").dupaPunere(nr(b.aprovizionare_id), ctx.user).catch((e) => console.error("[ct-park] cererea:", e.message));
  }
  return idPaleti;
}

// ---- Planul halei, ținut în baza de date -----------------------------------
// Cheia „ct_plan" din setari_app. Dacă lipsește sau e stricată, rămân cifrele
// din planul de montaj de mai sus — depozitul nu trebuie să se strice din
// cauza unui JSON greșit.
const CHEIE_PLAN = "ct_plan";

function curataPlan(o) {
  if (!o || typeof o !== "object") return null;
  const grupuri = (Array.isArray(o.grupuri) ? o.grupuri : [])
    .map((g) => (Array.isArray(g) ? g.map((x) => Math.round(nr(x))).filter((x) => x >= 1 && x <= 99) : []))
    .filter((g) => g.length);
  if (!grupuri.length) return null;
  return {
    grupuri,
    adancime: Math.min(4000, Math.max(200, Math.round(nr(o.adancime)) || PLAN_IMPLICIT.adancime)),
    spate: Math.min(2000, Math.max(0, Math.round(nr(o.spate)))),
    culoar: Math.min(20000, Math.max(500, Math.round(nr(o.culoar)) || PLAN_IMPLICIT.culoar)),
  };
}

function aplicaPlan(p) {
  const c = curataPlan(p) || PLAN_IMPLICIT;
  GRUPURI = c.grupuri;
  ADANCIME = c.adancime;
  SPATE = c.spate;
  CULOAR = c.culoar;
  return c;
}

function planCurent() {
  return { grupuri: GRUPURI, adancime: ADANCIME, spate: SPATE, culoar: CULOAR };
}

async function incarcaPlan() {
  try {
    const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(CHEIE_PLAN);
    if (r && r.valoare) return aplicaPlan(JSON.parse(r.valoare));
  } catch (e) {
    /* o bază fără setari_app sau un JSON stricat: rămân cifrele din cod */
  }
  return aplicaPlan(PLAN_IMPLICIT);
}

async function salveazaPlan(p) {
  const c = aplicaPlan(p);
  const acum = new Date().toISOString();
  const j = JSON.stringify(c);
  const exista = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(CHEIE_PLAN).catch(() => null);
  if (exista) await db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(j, acum, CHEIE_PLAN);
  else await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(CHEIE_PLAN, j, acum);
  return c;
}

// Grupurile scrise ca text: un grup pe linie, numerele rândurilor despărțite
// prin spațiu sau virgulă. „7 6" pe o linie = două rânduri spate în spate.
// E cea mai simplă unealtă de proiectare care nu cere JavaScript: adaugi o
// linie, ai un grup nou; scoți un număr, ai un rând în minus.
function grupuriCaText(grupuri) {
  return grupuri.map((g) => g.join(" ")).join("\n");
}
function grupuriDinText(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((linie) => linie.split(/[\s,;]+/).map((x) => Math.round(nr(x))).filter((x) => x >= 1 && x <= 99))
    .filter((g) => g.length);
}

// ---- Nivelurile unui rând --------------------------------------------------
// Tabelul ct_niveluri ține doar abaterile de la cifrele rândului: un nivel
// care nu are rând acolo moștenește înălțimea și numărul de paleți ale
// rândului. Funcția asta le pune la un loc, ca restul codului să nu mai știe
// că sunt două surse. De-aia un depozit configurat înainte merge mai departe
// fără nicio migrare.
async function niveluriRand(r, pana) {
  let salvate = [];
  try {
    salvate = await db.prepare("SELECT * FROM ct_niveluri WHERE rand_id = ? ORDER BY nivel").all(r.id);
  } catch (e) {
    salvate = [];
  }
  const h = new Map((salvate || []).map((x) => [nr(x.nivel), x]));
  const out = [];
  // `pana` e înălțimea celui mai înalt sector, când rândul are sectoare. Fără
  // ea, un sector de 5 niveluri pe un rând declarat de 3 n-ar avea niciodată
  // nivelurile 4 și 5 în listă, deci nici locuri generate acolo.
  const varf = Math.max(1, Math.round(nr(pana) || nr(r.niveluri)));
  for (let i = 1; i <= varf; i++) {
    const s = h.get(i) || {};
    out.push({
      nivel: i,
      inaltime: nr(s.inaltime) || nr(r.inaltime_nivel) || 1800,
      eticheta: s.eticheta || null,
      locuri: Math.max(1, nr(s.locuri_pe_camp) || nr(r.locuri_pe_camp) || 1),
      propriu: Boolean(nr(s.inaltime) || s.eticheta || nr(s.locuri_pe_camp)),
    });
  }
  return out;
}

// Înălțimea totală a rândului: nivelurile plus grinda de sub fiecare.
function inaltimeRand(niveluri) {
  return niveluri.reduce((s, n) => s + n.inaltime + GRINDA, 0);
}

// ---- Sectoare: porțiuni de rând cu alt număr de niveluri -------------------
// „Trebuie sa pot configura pe acelasi rand si 3 si 2 si 5 si 1 nivel pe
// orice interval adica nu sunt toate de 3." Un sector e un interval de
// câmpuri cu numărul lui de niveluri; un câmp care nu cade în niciun sector
// are câte niveluri are rândul.
const NIVEL_MAX = 12;
const PALETI_MAX = 6;

async function sectoareRand(randId) {
  let brut = [];
  try {
    brut = await db.prepare("SELECT * FROM ct_sectoare WHERE rand_id = ? ORDER BY camp_de_la, id").all(randId);
  } catch (e) {
    // Tabelul lipsește pe o bază veche: rândul e uniform, ca înainte.
    brut = [];
  }
  return (brut || [])
    .map((x) => ({
      id: Number(x.id),
      de_la: Math.max(1, Math.round(nr(x.camp_de_la))),
      pana_la: Math.max(1, Math.round(nr(x.camp_pana_la))),
      // Amândouă sunt opționale: un sector poate schimba doar înălțimea,
      // doar lățimea, sau pe amândouă. `null` înseamnă „lasă cum e rândul",
      // și e altceva decât 0 — de-aia nu se trece prin nr(), care face 0.
      niveluri: x.niveluri == null || x.niveluri === "" ? null : Math.max(1, Math.min(NIVEL_MAX, Math.round(nr(x.niveluri)))),
      locuri: x.locuri_pe_camp == null || x.locuri_pe_camp === "" ? null : Math.max(1, Math.min(PALETI_MAX, Math.round(nr(x.locuri_pe_camp)))),
    }))
    .filter((x) => x.pana_la >= x.de_la && (x.niveluri !== null || x.locuri !== null));
}

// Câte niveluri are fiecare câmp. Sectoarele se aplică în ordine, deci dacă
// două se suprapun câștigă ultimul — e singura regulă care se poate explica
// în hală fără diagramă, iar formularul le salvează oricum sortate.
function nivelurilePeCamp(r, sectoare, campuri) {
  const cate = Math.max(1, Math.round(nr(campuri) || nr(r.campuri)));
  const implicit = Math.max(1, Math.round(nr(r.niveluri)));
  const h = new Map();
  for (let c = 1; c <= cate; c++) h.set(c, implicit);
  for (const s of sectoare || []) {
    if (s.niveluri === null || s.niveluri === undefined) continue;
    for (let c = Math.max(1, s.de_la); c <= Math.min(cate, s.pana_la); c++) h.set(c, s.niveluri);
  }
  return h;
}

// Câți paleți intră în fiecare câmp. Deschiderea raftului nu e la fel peste
// tot: „acum ia 3 paleti peste tot trebuie sa pot pune si 2 si 1".
//
// Trei surse, în ordinea asta — de la cea mai precisă la cea mai generală:
//   1. sectorul câmpului, dacă are lățimea scrisă (bucata aia de raft);
//   2. nivelul, din ct_niveluri (jos paleți lați, sus cutii înguste);
//   3. cifra rândului.
// Sectorul bate nivelul fiindcă e despre un anumit raft montat într-un
// anumit loc, pe când nivelul e o regulă pentru tot rândul.
function paletiPeCamp(r, sectoare, campuri) {
  const cate = Math.max(1, Math.round(nr(campuri) || nr(r.campuri)));
  const h = new Map();
  for (const s of sectoare || []) {
    if (s.locuri === null || s.locuri === undefined) continue;
    for (let c = Math.max(1, s.de_la); c <= Math.min(cate, s.pana_la); c++) h.set(c, s.locuri);
  }
  return h;
}

// Aceeași regulă de precedență, pentru rutele care verifică o configurație
// VIITOARE și n-au de unde s-o ia din planRand. Stă aici ca să nu existe
// două socoteli care se pot despărți pe drum.
function locuriLaViitor(r, sectoare, campuri, locuriPeNivel) {
  const paleti = paletiPeCamp(r, sectoare, campuri);
  return (camp, nivel) => (paleti.has(camp) ? paleti.get(camp) : locuriPeNivel(nivel));
}

// Tot ce trebuie știut despre forma unui rând, într-un singur loc, ca să nu
// se citească sectoarele de trei ori pe pagină și să nu rămână vreun apelant
// cu socoteala veche (toate câmpurile la fel de înalte).
async function planRand(r, campuri) {
  const sectoare = await sectoareRand(r.id);
  const varf = Math.max(nr(r.niveluri), ...sectoare.map((s) => s.niveluri || 0), 1);
  const niveluri = await niveluriRand(r, varf);
  const peCamp = nivelurilePeCamp(r, sectoare, campuri);
  const paleti = paletiPeCamp(r, sectoare, campuri);

  // Câți paleți intră în căsuța (câmp, nivel). Singurul loc din cod care
  // răspunde la întrebarea asta — generarea locurilor, desenul și
  // verificarea „nu tăia raftul de sub marfă" o cheamă pe ea, ca să nu
  // ajungă vreodată să numere altfel una decât alta.
  const locuriLa = (camp, nivel) => {
    if (paleti.has(camp)) return paleti.get(camp);
    const n = niveluri[nivel - 1];
    return n ? n.locuri : Math.max(1, nr(r.locuri_pe_camp) || 1);
  };

  // Câte locuri ies din configurația asta: căsuță cu căsuță, pe nivelurile
  // care chiar există în câmpul ăla.
  let locuri = 0;
  for (const [camp, n] of peCamp) for (let i = 1; i <= n; i++) locuri += locuriLa(camp, i);
  return { sectoare, varf, niveluri, peCamp, paleti, locuriLa, locuri, uniform: sectoare.length === 0 };
}

// Bucățile de rând, citite din forma lui reală, nu din ce s-a scris în
// formular: câmpurile vecine cu același număr de niveluri se strâng la un
// loc. Așa se vede „1–4 cu 3 niveluri, 5–8 cu 5" chiar dacă sectoarele au
// fost scrise bucată cu bucată sau se suprapun.
function bucatiRand(peCamp, campuri, locuriLa) {
  const out = [];
  for (let c = 1; c <= campuri; c++) {
    const n = peCamp.get(c) || 0;
    // Lățimea bucății se citește de la nivelul 1, care există peste tot.
    const p = locuriLa ? locuriLa(c, 1) : null;
    const ultim = out[out.length - 1];
    if (ultim && ultim.niveluri === n && ultim.paleti === p) ultim.pana_la = c;
    else out.push({ de_la: c, pana_la: c, niveluri: n, paleti: p });
  }
  return out;
}

// Etichetele câmpurilor pe desen. Vali, 30.10.2026, la rândul 1: „1 și 12 pui
// F și L — first și last — și apoi suprapui frumos număr peste număr". Un câmp
// de capăt care are doar nivelul de jos, lângă unul mai înalt, e intervalul în
// plus de la bază: F la început, L la sfârșit. Celelalte se numără de la 1, așa
// că pe toate nivelurile stă număr peste număr. Doar pe desen: adresele
// locurilor (R1-02-1-1) rămân pe numărul câmpului.
function eticheteCampuri(peCamp, campuri) {
  const n = Math.max(0, Math.round(nr(campuri)));
  const niv = (c) => nr(peCamp && peCamp.get(c));
  const f = n >= 3 && niv(1) === 1 && niv(2) > 1;
  const l = n >= 3 && niv(n) === 1 && niv(n - 1) > 1;
  const et = new Map();
  let k = 0;
  for (let c = 1; c <= n; c++) {
    if (c === 1 && f) et.set(c, "F");
    else if (c === n && l) et.set(c, "L");
    else et.set(c, String(++k));
  }
  return et;
}

function rezumatSectoare(plan, campuri, et) {
  const e = (c) => (et && et.get(c)) || String(c);
  return bucatiRand(plan.peCamp, campuri, plan.locuriLa)
    .map((b) => {
      const cat = `<strong>${b.de_la === b.pana_la ? e(b.de_la) : `${e(b.de_la)}–${e(b.pana_la)}`}</strong>`;
      const niv = `${b.niveluri} ${b.niveluri === 1 ? "nivel" : "niveluri"}`;
      const pal = b.paleti == null ? "" : ` × ${b.paleti} ${b.paleti === 1 ? "palet" : "paleți"}`;
      return `${cat} cu ${niv}${pal}`;
    })
    .join(", ");
}

// Locurile pe care stă marfă și care ar rămâne pe dinafară la o configurație
// nouă. Aceeași verificare se face și când se salvează rândul, și când se
// scoate un nivel — de-aia stă într-un singur loc.
// Locurile pe care stă marfă și care ar rămâne pe dinafară la o configurație
// nouă. Aceeași verificare se face peste tot unde se schimbă forma rândului.
//
// Amândouă limitele sunt FUNCȚII, nu numere, fiindcă rândul nu mai e uniform
// nici pe înălțime, nici pe lățime: „nivelul e prea sus" se judecă pe câmpul
// lui, iar „poziția e prea la dreapta" pe căsuța (câmp, nivel). Se acceptă
// și numere, pentru apelanții care chiar lucrează cu un rând uniform.
async function locuriInAfara(randId, campuri, niveluriLaCamp, locuriLa) {
  const cateNiveluri = typeof niveluriLaCamp === "function" ? niveluriLaCamp : () => nr(niveluriLaCamp);
  const catiPaleti = typeof locuriLa === "function" ? locuriLa : () => nr(locuriLa);
  const ocupate = await db
    .prepare(
      `SELECT l.adresa, l.nivel, l.camp, l.pozitie FROM ct_locuri l
         JOIN ct_ocupari o ON o.loc_id = l.id JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL
        WHERE l.rand_id = ? ORDER BY l.nivel DESC, l.camp`
    )
    .all(randId);
  return ocupate.filter(
    (l) =>
      nr(l.camp) > campuri ||
      nr(l.nivel) > (cateNiveluri(nr(l.camp)) || 0) ||
      nr(l.pozitie) > (catiPaleti(nr(l.camp), nr(l.nivel)) || 0)
  );
}

async function sumarRanduri() {
  const randuri = await db.prepare("SELECT * FROM ct_randuri WHERE activ = 1 ORDER BY numar").all();
  if (!randuri.length) return [];
  // Câte locuri are rândul și câte sunt sub un palet care încă e în depozit.
  // Două interogări separate fiindcă una singură ar trebui să numere și
  // rândurile fără nicio ocupare, iar un LEFT JOIN cu condiție pe tabelul din
  // dreapta se citește mai greu decât două numărători scurte.
  const numarLocuri = await db.prepare("SELECT rand_id, COUNT(*) AS n FROM ct_locuri GROUP BY rand_id").all();
  const hl = new Map(numarLocuri.map((o) => [Number(o.rand_id), nr(o.n)]));
  const ocupate = await db
    .prepare(
      `SELECT l.rand_id, COUNT(DISTINCT l.id) AS n
         FROM ct_locuri l
         JOIN ct_ocupari o ON o.loc_id = l.id
         JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL
        GROUP BY l.rand_id`
    )
    .all();
  const ho = new Map(ocupate.map((o) => [Number(o.rand_id), nr(o.n)]));
  return randuri.map((r) => ({
    ...r,
    locuri: hl.get(Number(r.id)) || 0,
    ocupate: ho.get(Number(r.id)) || 0,
  }));
}

// ---- Ieșirea de marfă ---------------------------------------------------
//
// Simetric cu intrarea, cu o singură diferență care contează: la ieșire
// trebuie spus OBLIGATORIU unde se duce paletul. Marfa care „a plecat" fără
// să se știe unde e marfă pierdută pe hârtie, chiar dacă în realitate a
// ajuns unde trebuia.
//
// Trei drumuri: producție, fulfillment, sau o comandă anume. La comandă se
// alege exact comanda, iar clientul și numărul ei ajung pe etichetă.
const DESTINATII = [
  ["productie", "Producție", "Materie primă care intră în fabricație."],
  ["fulfillment", "Fulfillment", "Marfă care pleacă spre pregătirea comenzilor."],
  ["comanda", "Comandă", "Livrare pe o comandă anume — se alege mai jos."],
  // Vali, 10.11.2026: „trebuie pusă și varianta când scoți pentru depozit,
  // pentru consum intern, caz în care spui un motiv pentru ce ai scos și
  // persoana care a solicitat."
  ["consum", "Consum intern", "Marfă luată pentru depozit sau pentru firmă — scrii pentru ce și cine a cerut-o."],
];
const eDestinatie = (v) => DESTINATII.some(([c]) => c === String(v || ""));
const etichetaDestinatie = (v) => (DESTINATII.find(([c]) => c === String(v || "")) || [, String(v || "")])[1];
const ALEGE_DESTINATIA = "Alege unde se duce marfa: producție, fulfillment, comandă sau consum intern.";

// CONSUMUL INTERN: marfa nu pleacă la un client și nu intră în fabricație, deci
// nu rămâne nicio comandă și nicio rețetă care să spună unde s-a dus. De-aia se
// cer două lucruri, amândouă obligatorii: pentru ce s-a scos și cine a cerut-o.
// Rămân scrise pe ieșire (ct_iesiri.consum_motiv, consum_solicitant) și se văd
// în lista „Consum intern". La celelalte destinații câmpurile nu se scriu,
// orice ar veni în formular.
const CONSUM_MOTIV_MAX = 300;
const CONSUM_SOLICITANT_MAX = 120;
function consumIntern(b, destinatie) {
  if (String(destinatie) !== "consum") return { motiv: null, solicitant: null };
  const curat = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
  const motiv = curat((b || {}).consum_motiv, CONSUM_MOTIV_MAX);
  const solicitant = curat((b || {}).consum_solicitant, CONSUM_SOLICITANT_MAX);
  if (motiv.length < 3) return { eroare: "La consum intern scrie pentru ce s-a scos marfa." };
  if (solicitant.length < 2) return { eroare: "La consum intern scrie cine a cerut marfa." };
  return { motiv, solicitant };
}

// Comenzile pe care se poate scoate marfă: doar cele care nu sunt închise
// (Vali, 02.12.2026: „când aleg să iasă pe comandă, să apară în listă doar
// comenzi noi sau doar cele livrate parțial, practic ce nu e închis complet").
// Cele livrate, anulate și ciornele nu mai apar.
//
// O excepție, din 04.12.2026 (Vali: „nu mai lăsa să se factureze marfa
// nescoasă din depozit"): comanda livrată care încă nu e facturată toată
// rămâne în listă. Fără scutirea comenzilor vechi (lib/iesit-comanda.js), ea
// nu se mai poate factura până nu i se scrie ieșirea — deci trebuie să poată
// fi aleasă aici. Odată facturată toată, dispare ca orice comandă închisă.
async function comenziDeschise() {
  return db
    .prepare(
      `SELECT c.id, c.numar, c.data, c.status, p.nume AS client
         FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
        WHERE c.status NOT IN ('anulata', 'ciorna', 'pe_stoc') AND COALESCE(c.pentru_stoc, 0) = 0 AND c.rest_anulat_la IS NULL
          AND (c.status <> 'livrata'
               OR (c.factura_id IS NULL
                   AND EXISTS (SELECT 1 FROM comenzi_linii cl
                                WHERE cl.comanda_id = c.id AND COALESCE(cl.cantitate_livrata, 0) < cl.cantitate - 0.0001)))
        ORDER BY c.id DESC LIMIT 300`
    )
    .all()
    .catch(() => []);
}

// Ce a plecat pe paleții scoși întregi, pentru aviz: liniile fiecărui palet
// (ieșirea întreagă nu le atinge), cu denumirea din nomenclator; paletul vechi,
// fără linii, intră cu rezumatul lui. Codul paletului rămâne lângă linie.
async function liniiPentruAviz(ids) {
  if (!ids.length) return [];
  const semne = ids.map(() => "?").join(",");
  const paleti = await db
    .prepare(
      `SELECT p.id, p.cod, p.produs_id, p.cantitate, p.um, COALESCE(pr.denumire, NULLIF(p.produs_text, '')) AS produs,
              COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod
         FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id WHERE p.id IN (${semne}) ORDER BY p.id`
    )
    .all(...ids);
  const linii = await db
    .prepare(
      `SELECT pl.palet_id, pl.produs_id, pl.cantitate, pl.um, COALESCE(pr.denumire, NULLIF(pl.produs_text, '')) AS produs,
              COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod
         FROM ct_palet_linii pl LEFT JOIN produse pr ON pr.id = pl.produs_id
        WHERE pl.palet_id IN (${semne}) AND pl.cantitate > 0 ORDER BY pl.palet_id, pl.id`
    )
    .all(...ids)
    .catch(() => []);
  const out = [];
  for (const p of paleti) {
    const ale = (linii || []).filter((l) => Number(l.palet_id) === Number(p.id));
    const surse = ale.length ? ale : [{ produs_id: p.produs_id, cantitate: p.cantitate, um: p.um, produs: p.produs, produs_cod: p.produs_cod }];
    for (const l of surse)
      out.push({ produs_id: l.produs_id, denumire: l.produs, cod: l.produs_cod, um: l.um, cantitate: l.cantitate, palet: p.cod });
  }
  return out;
}

// Ieșirea întreagă a unor paleți: fiecare iese din depozit cu destinația
// lui, locurile se eliberează, iar pe o comandă de client se emite avizul.
// Întoarce { eroare } sau { scoase, comanda, aviz | avizEroare } — ruta de
// ieșire și scanerul (modules/ct-scaner.js) hotărăsc fiecare unde trimit omul.
async function iesireIntreaga(user, b) {
  b = b || {};
  const ids = [].concat(b.paleti || []).map((x) => nr(x)).filter(Boolean);
  const destinatie = String(b.destinatie || "");
  const inapoi = (mesaj) => ({ eroare: mesaj });

  if (!ids.length) return inapoi("N-ai bifat niciun palet.");
  // Marfa neconformă nu iese pe comandă, în producție, în fulfillment sau pe consum (lib/neconform.js).
  const neconformi = await db.prepare(`SELECT cod FROM ct_paleti WHERE neconform = 1 AND id IN (${ids.map(() => "?").join(",")})`).all(...ids).catch(() => []);
  if (neconformi.length) return inapoi(`Paletul ${neconformi.map((x) => x.cod).join(", ")} ${require("../lib/neconform").REFUZ_IESIRE}`);
  if (!eDestinatie(destinatie)) return inapoi(ALEGE_DESTINATIA);
  const consum = consumIntern(b, destinatie);
  if (consum.eroare) return inapoi(consum.eroare);

  let comanda = null;
  if (destinatie === "comanda") {
    const cid = nr(b.comanda_id);
    if (!cid) return inapoi("La destinația „Comandă” trebuie aleasă exact comanda.");
    comanda = await db
      .prepare(
        `SELECT c.id, c.numar, c.data, c.partener_id, p.nume AS client FROM comenzi c
           JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?`
      )
      .get(cid);
    if (!comanda) return inapoi("Comanda aleasă nu mai există.");
  }

  // Adresa de unde pleacă fiecare palet, luată ÎNAINTE de a elibera
  // locurile — după ștergere n-am mai avea de unde s-o scriem pe etichetă.
  const adrese = await db
    .prepare(
      `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id
        WHERE o.palet_id IN (${ids.map(() => "?").join(",")}) ORDER BY l.camp, l.pozitie`
    )
    .all(...ids);
  const ha = new Map();
  for (const a of adrese) {
    const k = Number(a.palet_id);
    if (!ha.has(k)) ha.set(k, []);
    ha.get(k).push(a.adresa);
  }

  const azi = aziStr();
  const cine = user ? user.nume : null;
  const motivPeste = String(b.peste_rand || "").trim() || null;
  const scoase = [];
  const iesiriNoi = [];
  for (const id of ids) {
    const p = await db
      .prepare(
        `SELECT p.id, p.cantitate, p.um, p.produs_id, p.produs_text, p.data_intrare,
                p.pret_unitar, p.pret_sursa, COALESCE(pr.denumire, p.produs_text) AS marfa
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
          WHERE p.id = ? AND p.data_iesire IS NULL`
      )
      .get(id);
    if (!p) continue; // deja ieșit între timp — nu-l scoatem de două ori

    // FIFO, verificat și pe server: câți paleți mai vechi din aceeași marfă
    // rămân în depozit după ieșirea asta. Verificarea din pagină e o
    // comoditate; asta e cea care ajunge în date.
    const maiVechi = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM ct_paleti x LEFT JOIN produse xr ON xr.id = x.produs_id
          WHERE x.data_iesire IS NULL AND COALESCE(x.neconform, 0) = 0 AND x.id <> ?
            AND LOWER(COALESCE(xr.denumire, x.produs_text, '')) = LOWER(COALESCE(?, ''))
            AND (x.data_intrare < ? OR (x.data_intrare = ? AND x.id < ?))
            AND x.id NOT IN (${ids.map(() => "?").join(",")})`
      )
      .get(id, p.marfa, p.data_intrare, p.data_intrare, id, ...ids)
      .catch(() => ({ n: 0 }));
    const sarite = Number((maiVechi && maiVechi.n) || 0);

    // Costul care iese efectiv din depozit, cu prețul paletului ăsta.
    const cost = nr(p.cantitate) * nr(p.pret_unitar);
    const temei = nr(p.pret_unitar) ? p.pret_sursa || "preț pe palet" : "fără preț la intrare";

    await db.prepare("UPDATE ct_paleti SET data_iesire = ? WHERE id = ?").run(azi, id);
    await db.prepare("DELETE FROM ct_ocupari WHERE palet_id = ?").run(id);
    const ies = await db
      .prepare(
        `INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, client, comanda_numar, comanda_data, adresa, data, observatii, creat_de, cost, cost_temei, peste_rand, consum_motiv, consum_solicitant)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      )
      .run(
        id,
        destinatie,
        comanda ? comanda.id : null,
        comanda ? comanda.client : null,
        comanda ? comanda.numar || "#" + comanda.id : null,
        comanda ? String(comanda.data || "").slice(0, 10) : null,
        (ha.get(Number(id)) || []).join(" + ") || null,
        azi,
        String(b.observatii || "").trim() || null,
        cine,
        cost > 0 ? Math.round(cost * 100) / 100 : null,
        temei,
        sarite ? `${sarite} ${sarite === 1 ? "palet mai vechi rămas" : "paleți mai vechi rămași"}${motivPeste ? ": " + motivPeste : " — fără motiv scris"}` : null,
        consum.motiv,
        consum.solicitant
      );
    scoase.push(id);
    if (ies && ies.lastInsertRowid) iesiriNoi.push(Number(ies.lastInsertRowid));
  }

  if (!scoase.length) return inapoi("Paleții bifați ieșiseră deja din depozit.");
  // Ieșirea spre producție ține minte comanda de producție (lib/loturi.js).
  if (destinatie === "productie") await require("../lib/loturi").leagaDeProductie(iesiriNoi, b.comanda_productie_id).catch((e) => console.error("[ct-park] legarea de producție:", e.message));

  // Marfa scoasă pe o comandă e de acum facturabilă și apare „gata de
  // livrare" (Vali, 02.12.2026; lib/iesit-comanda.js).
  if (comanda) await require("../lib/iesit-comanda").dupaIesire(comanda.id, user);

  // Livrarea pe o comandă de client: în loc de etichete, AVIZUL de însoțire
  // a mărfii (Vali, 03.11.2026), fără prețuri, cu tot ce a plecat acum.
  // Ieșirea s-a făcut deja; dacă avizul nu se poate emite, omul primește
  // etichetele și motivul — nu o ieșire pe jumătate.
  if (comanda) {
    try {
      const linii = await liniiPentruAviz(scoase);
      const aviz = await require("./avize").emite({
        partenerId: comanda.partener_id,
        comandaId: comanda.id,
        comandaNumar: comanda.numar || null,
        linii,
        creatDe: cine,
        creatDeId: user ? user.id : null,
        sursa: "depozit",
        observatii: String(b.observatii || "").trim() || null,
        ...optiuniAviz(b),
      });
      if (iesiriNoi.length)
        await db.prepare(`UPDATE ct_iesiri SET aviz_id = ? WHERE id IN (${iesiriNoi.map(() => "?").join(",")})`).run(aviz.id, ...iesiriNoi);
      return { scoase, comanda, aviz };
    } catch (e) {
      console.error("[ct-park] aviz la ieșire:", e.message);
      return { scoase, comanda, avizEroare: e.message };
    }
  }
  return { scoase, comanda: null };
}

// Avizul ieșirii pe comandă (Vali, 16.12.2026): firma care emite (Cash Machine sau Warehouse All) și,
// dacă omul alege, un aviz deja emis aceluiași client pe care se pune marfa scoasă acum — așa o parte
// dintr-o comandă pleacă pe același aviz cu o parte din alta. Fără alegere: aviz nou, de la Cash Machine.
function optiuniAviz(b) {
  const AV = require("../lib/aviz");
  return { firma: AV.firmaEmitenta(b && b.firma).cheie, adaugaLa: nr(b && b.aviz_existent) || null };
}

// Ieșirea unei părți dintr-un palet: pe fiecare linie cât pleacă și cât
// rămâne (se verifică una cu alta). Paletul golit iese și eliberează locul;
// altfel rămâne pe loc, cu cantitățile scăzute. Întoarce { lipsa } pentru un
// palet care nu există, { eroare }, sau { mesaj, paletGol, iesireId, aviz |
// avizEroare } — ca la ieșirea întreagă, o folosesc pagina paletului și scanerul.
async function iesirePartiala(user, id, b) {
  id = nr(id);
  const inapoi = (k, mesaj) => ({ eroare: mesaj });
  const p = await db.prepare("SELECT * FROM ct_paleti WHERE id = ?").get(id);
  if (!p) return { lipsa: true, eroare: "Paletul nu există." };
  if (p.data_iesire) return inapoi("eroare", "Paletul a ieșit deja din depozit.");
  if (Number(p.neconform) === 1) return inapoi("eroare", `Paletul ${p.cod} ${require("../lib/neconform").REFUZ_IESIRE}`);
  b = b || {};
  const destinatie = String(b.destinatie || "");
  if (!eDestinatie(destinatie)) return inapoi("eroare", ALEGE_DESTINATIA);
  const consum = consumIntern(b, destinatie);
  if (consum.eroare) return inapoi("eroare", consum.eroare);
  let comanda = null;
  if (destinatie === "comanda") {
    const cid = nr(b.comanda_id);
    if (!cid) return inapoi("eroare", "La destinația „Comandă” trebuie aleasă exact comanda.");
    comanda = await db
      .prepare("SELECT c.id, c.numar, c.data, c.partener_id, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?")
      .get(cid);
    if (!comanda) return inapoi("eroare", "Comanda aleasă nu mai există.");
  }

  const linii = (await liniiPalet(id)).filter((l) => nr(l.cantitate) > CPL.EPS);
  const scrise = {};
  for (const l of linii) scrise[l.id] = { pleaca: b["pleaca_" + l.id], ramane: b["ramane_" + l.id] };
  const v = CPL.validareIesire(linii, scrise);
  if (v.eroare) return inapoi("eroare", v.eroare);

  const adrese = (
    await db
      .prepare("SELECT l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = ? ORDER BY l.camp, l.pozitie")
      .all(id)
  ).map((a) => a.adresa);
  // FIFO, ca la ieșirea întreagă: câți paleți mai vechi din aceeași marfă rămân.
  const maiVechi = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM ct_paleti x LEFT JOIN produse xr ON xr.id = x.produs_id
        WHERE x.data_iesire IS NULL AND COALESCE(x.neconform, 0) = 0 AND x.id <> ?
          AND LOWER(COALESCE(xr.denumire, x.produs_text, '')) = LOWER(COALESCE(?, ''))
          AND (x.data_intrare < ? OR (x.data_intrare = ? AND x.id < ?))`
    )
    .get(id, linii.length === 1 ? linii[0].produs_text : p.produs_text, p.data_intrare, p.data_intrare, id)
    .catch(() => ({ n: 0 }));
  const sarite = Number((maiVechi && maiVechi.n) || 0);
  const obs = String(b.observatii || "").trim() || null;
  const motivPeste = String(b.peste_rand || "").trim() || obs;
  const azi = aziStr();
  const cine = user ? user.nume : null;
  const cost = Math.round(v.cost * 100) / 100;

  const ies = await db
    .prepare(
      `INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, client, comanda_numar, comanda_data, adresa, data, observatii, creat_de, cost, cost_temei, peste_rand, partiala, consum_motiv, consum_solicitant)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .run(
      id,
      destinatie,
      comanda ? comanda.id : null,
      comanda ? comanda.client : null,
      comanda ? comanda.numar || "#" + comanda.id : null,
      comanda ? String(comanda.data || "").slice(0, 10) : null,
      adrese.join(" + ") || null,
      azi,
      obs,
      cine,
      cost > 0 ? cost : null,
      cost > 0 ? "preț pe palet" : "fără preț la intrare",
      sarite ? `${sarite} ${sarite === 1 ? "palet mai vechi rămas" : "paleți mai vechi rămași"}${motivPeste ? ": " + motivPeste : " — fără motiv scris"}` : null,
      v.paletGol ? 0 : 1,
      consum.motiv,
      consum.solicitant
    );
  const iesireId = ies.lastInsertRowid;
  if (destinatie === "productie") await require("../lib/loturi").leagaDeProductie([iesireId], b.comanda_productie_id).catch((e) => console.error("[ct-park] legarea de producție:", e.message));
  for (const m of v.miscate) {
    await db
      .prepare(
        `INSERT INTO ct_iesiri_linii (iesire_id, palet_linie_id, produs_id, produs_text, cantitate, cantitate_ramasa, um, pret_unitar)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(iesireId, m.linie_id, m.produs_id, m.produs_text, m.pleaca, m.ramane, m.um, m.pret_unitar);
    await db.prepare("UPDATE ct_palet_linii SET cantitate = ? WHERE id = ? AND palet_id = ?").run(m.ramane, m.linie_id, id);
  }
  const plecat = v.miscate.map((m) => `${m.pleaca.toLocaleString("ro-RO")} ${m.um || ""} ${m.produs_text || ""}`.replace(/\s+/g, " ").trim()).join("; ");
  const unde = comanda
    ? `comanda ${comanda.numar || "#" + comanda.id}`
    : etichetaDestinatie(destinatie).toLowerCase() + (consum.solicitant ? `, cerut de ${consum.solicitant}` : "");
  let mesaj;
  if (v.paletGol) {
    // Nu mai rămâne nimic: paletul iese și locul se eliberează, ca la ieșirea
    // întreagă. Rezumatul de pe palet rămâne cel de dinainte — istoricul lui.
    await db.prepare("UPDATE ct_paleti SET data_iesire = ? WHERE id = ?").run(azi, id);
    await db.prepare("DELETE FROM ct_ocupari WHERE palet_id = ?").run(id);
    console.log(`[ct-park] golit ${p.cod} spre ${unde} de ${cine || "?"}`);
    mesaj = `A plecat tot (${plecat}) spre ${unde}. Paletul a ieșit din depozit, iar ${adrese.join(" + ") || "locul"} e liber.`;
  } else {
    const r = await rescrieRezumat(id);
    console.log(`[ct-park] scos din ${p.cod}: ${plecat} spre ${unde} de ${cine || "?"}`);
    mesaj = `A plecat ${plecat} spre ${unde}. Pe palet rămân ${r.cantitate ? r.cantitate.toLocaleString("ro-RO") + " " + (r.um || "") : r.produs_text || "—"}; paletul stă pe loc.`;
  }

  // Recuperarea ieșirilor pentru marfa deja facturată (lib/recuperare-iesiri.js)
  // scrie ieșirea, dar nu emite aviz și nu anunță pe nimeni: marfa a plecat
  // demult. `faraAviz` e `true` doar din cod — un formular nu-l poate trimite.
  const tacut = b.faraAviz === true;
  // Ce a ieșit pe comandă e de acum facturabil și apare „gata de livrare"
  // (Vali, 02.12.2026; lib/iesit-comanda.js).
  if (comanda && !tacut) await require("../lib/iesit-comanda").dupaIesire(comanda.id, user);

  // Pe o comandă de client, ce a plecat acum primește avizul de însoțire
  // (Vali, 03.11.2026) — doar ce a plecat, nu ce rămâne pe palet.
  if (comanda && !tacut) {
    try {
      const ids = [...new Set(v.miscate.map((m) => Number(m.produs_id)).filter(Boolean))];
      const din = ids.length
        ? await db
            .prepare(`SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod FROM produse WHERE id IN (${ids.map(() => "?").join(",")})`)
            .all(...ids)
        : [];
      const catalog = new Map((din || []).map((x) => [Number(x.id), x]));
      const aviz = await require("./avize").emite({
        partenerId: comanda.partener_id,
        comandaId: comanda.id,
        comandaNumar: comanda.numar || null,
        linii: v.miscate.map((m) => {
          const c = catalog.get(Number(m.produs_id));
          return { produs_id: m.produs_id, denumire: c ? c.denumire : m.produs_text, cod: c ? c.cod : null, um: m.um, cantitate: m.pleaca, palet: p.cod };
        }),
        creatDe: cine,
        creatDeId: user ? user.id : null,
        sursa: "depozit",
        observatii: obs,
        ...optiuniAviz(b),
      });
      await db.prepare("UPDATE ct_iesiri SET aviz_id = ? WHERE id = ?").run(aviz.id, iesireId);
      return { mesaj, aviz, comanda, paletGol: v.paletGol, iesireId };
    } catch (e) {
      console.error("[ct-park] aviz la ieșirea parțială:", e.message);
      return { mesaj, avizEroare: e.message, comanda, paletGol: v.paletGol, iesireId };
    }
  }
  return { mesaj, comanda: tacut ? comanda : null, paletGol: v.paletGol, iesireId, miscate: v.miscate, paletCod: p.cod };
}

// ---- Ieșirea pe o comandă, cu cantitatea scrisă pe fiecare palet -----------
//
// Vali, 03.12.2026, cu poza paginii de ieșire: „când selectezi comanda apar
// filtrați doar paleții cu produse din comandă și poate lua parțial din palet
// exact cantitatea din comandă, restul de palet rămâne cu mai puține produse
// unde era".
//
// `ceSeIaPeComanda` face lista: paleții neieșiți care au produsele comenzii,
// cei mai vechi întâi, cu propunerea de luat — cât mai e de scos pe comandă,
// împărțit FIFO. `iesirePeComanda` scoate ce s-a scris, cu ieșirea parțială
// obișnuită (paletul golit iese și eliberează locul; altfel rămâne pe loc cu
// mai puțin), și face UN singur aviz pentru tot ce a plecat acum.
const rot3 = (v) => Math.round(nr(v) * 1000) / 1000;

async function ceSeIaPeComanda(comandaId) {
  const IC = require("../lib/iesit-comanda");
  const st = await IC.stare(nr(comandaId)).catch(() => null);
  if (!st) return null;
  // Toate liniile cu produs, nu doar cele ținute de regula „factura doar după
  // ieșire": și comanda veche, deja „gata de livrare", își vede paleții. Cât
  // mai e de scos = comandat − ieșit deja pe comandă.
  const cerute = st.linii.filter((l) => nr(l.produs_id)).map((l) => ({ ...l, deScos: Math.max(0, rot3(nr(l.comandat) - nr(l.iesit))) }));
  const ids = [...new Set(cerute.map((l) => nr(l.produs_id)).filter(Boolean))];
  const randuri = ids.length
    ? await db
        .prepare(
          `SELECT pl.id AS linie_id, pl.produs_id, pl.cantitate, pl.um, pl.lot, pl.pret_unitar,
                  p.id AS palet_id, p.cod, p.data_intrare,
                  COALESCE(pr.denumire, NULLIF(pl.produs_text, ''), p.produs_text) AS marfa
             FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
             LEFT JOIN produse pr ON pr.id = pl.produs_id
            WHERE p.data_iesire IS NULL AND pl.cantitate > 0 AND pl.produs_id IN (${ids.map(() => "?").join(",")})
            ORDER BY COALESCE(pr.denumire, ''), p.data_intrare ASC, p.id ASC, pl.id ASC`
        )
        .all(...ids)
    : [];
  // Câtă marfă mai e de scos pe fiecare produs (mai multe linii cu același
  // produs se adună), în unitatea de pe comandă.
  const deScos = new Map();
  for (const l of cerute) {
    const k = nr(l.produs_id);
    const x = deScos.get(k) || { rest: 0, um: l.um || "" };
    x.rest = rot3(x.rest + nr(l.deScos));
    deScos.set(k, x);
  }
  for (const r of randuri) {
    const d = deScos.get(nr(r.produs_id));
    const aceeasi = !d || !IC.um(d.um) || !IC.um(r.um) || IC.um(d.um) === IC.um(r.um);
    r.altaUnitate = !aceeasi;
    r.propus = 0;
    if (d && aceeasi && d.rest > CPL.EPS) {
      r.propus = rot3(Math.min(d.rest, nr(r.cantitate)));
      d.rest = rot3(d.rest - r.propus);
    }
  }
  const pePr = new Map();
  for (const r of randuri) pePr.set(nr(r.produs_id), rot3((pePr.get(nr(r.produs_id)) || 0) + (r.altaUnitate ? 0 : nr(r.cantitate))));
  return {
    stare: st,
    // Sus apar doar produsele care stau (sau au stat) în depozit — nu transportul.
    linii: cerute.filter((l) => l.cere || pePr.has(nr(l.produs_id)) || nr(l.iesit) > CPL.EPS).map((l) => ({ ...l, peStoc: pePr.get(nr(l.produs_id)) || 0 })),
    randuri,
  };
}

async function iesirePeComanda(user, b) {
  b = b || {};
  const cid = nr(b.comanda_id);
  if (!cid) return { eroare: "La destinația „Comandă” trebuie aleasă exact comanda." };
  const comanda = await db
    .prepare("SELECT c.id, c.numar, c.data, c.partener_id, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?")
    .get(cid);
  if (!comanda) return { eroare: "Comanda aleasă nu mai există." };
  const ids = [...new Set([].concat(b.paleti || []).map((x) => nr(x)).filter(Boolean))];
  if (!ids.length) return { eroare: "N-ai bifat niciun palet." };

  // Întâi se verifică tot ce s-a scris; abia apoi se scoate — ca o greșeală pe
  // al treilea palet să nu lase primii doi scoși și restul nu.
  const plan = [];
  for (const id of ids) {
    const p = await db.prepare("SELECT id, cod, data_iesire FROM ct_paleti WHERE id = ?").get(id);
    if (!p || p.data_iesire) return { eroare: `${p ? p.cod : "Paletul #" + id} a ieșit deja din depozit. Reîncarcă pagina și bifează din nou.` };
    const linii = (await liniiPalet(id)).filter((l) => nr(l.cantitate) > CPL.EPS);
    const corp = { destinatie: "comanda", comanda_id: cid, observatii: b.observatii, peste_rand: b.peste_rand, faraAviz: true };
    let ceva = false;
    for (const l of linii) {
      const scris = String(b[`ia_${id}_${l.id}`] == null ? "" : b[`ia_${id}_${l.id}`]).trim().replace(",", ".");
      if (!scris) continue;
      const q = Number(scris);
      if (!isFinite(q) || q < 0) return { eroare: `${p.cod}: „${scris}” nu e o cantitate. Scrie un număr.` };
      if (q <= CPL.EPS) continue;
      if (q > nr(l.cantitate) + CPL.EPS)
        return { eroare: `${p.cod}: vrei să iei ${rot3(q).toLocaleString("ro-RO")} ${l.um || ""}, dar pe palet sunt ${nr(l.cantitate).toLocaleString("ro-RO")}. Nu se poate lua mai mult decât există.` };
      corp["pleaca_" + l.id] = String(rot3(q));
      corp["ramane_" + l.id] = String(rot3(nr(l.cantitate) - rot3(q)));
      ceva = true;
    }
    // Bifat fără cantitate (de pildă cu „bifează tot”): paletul nu se atinge.
    if (ceva) plan.push({ id, cod: p.cod, corp });
  }
  if (!plan.length) return { eroare: "Scrie cât iei de pe paleții bifați — fără cantitate nu iese nimic." };

  const scoase = [];
  const iesiriNoi = [];
  const liniiAviz = [];
  const mesaje = [];
  let oprit = null;
  for (const x of plan) {
    const r = await iesirePartiala(user, x.id, x.corp);
    if (r.eroare) { oprit = `${x.cod}: ${r.eroare}`; break; }
    scoase.push(x.id);
    if (r.iesireId) iesiriNoi.push(Number(r.iesireId));
    mesaje.push(`${x.cod}: ${r.mesaj}`);
    for (const m of r.miscate || []) liniiAviz.push({ ...m, palet: x.cod });
  }
  if (!scoase.length) return { eroare: oprit || "Nu s-a scos nimic." };

  await require("../lib/iesit-comanda").dupaIesire(comanda.id, user);
  const cine = user ? user.nume : null;
  const mesaj = mesaje.join(" ") + (oprit ? ` Oprit la ${oprit}` : "");
  try {
    const pids = [...new Set(liniiAviz.map((m) => Number(m.produs_id)).filter(Boolean))];
    const din = pids.length
      ? await db.prepare(`SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod FROM produse WHERE id IN (${pids.map(() => "?").join(",")})`).all(...pids)
      : [];
    const catalog = new Map((din || []).map((x) => [Number(x.id), x]));
    const aviz = await require("./avize").emite({
      partenerId: comanda.partener_id,
      comandaId: comanda.id,
      comandaNumar: comanda.numar || null,
      linii: liniiAviz.map((m) => {
        const c = catalog.get(Number(m.produs_id));
        return { produs_id: m.produs_id, denumire: c ? c.denumire : m.produs_text, cod: c ? c.cod : null, um: m.um, cantitate: m.pleaca, palet: m.palet };
      }),
      creatDe: cine,
      creatDeId: user ? user.id : null,
      sursa: "depozit",
      observatii: String(b.observatii || "").trim() || null,
      ...optiuniAviz(b),
    });
    if (iesiriNoi.length)
      await db.prepare(`UPDATE ct_iesiri SET aviz_id = ? WHERE id IN (${iesiriNoi.map(() => "?").join(",")})`).run(aviz.id, ...iesiriNoi);
    return { scoase, comanda, aviz, mesaj, iesiri: iesiriNoi };
  } catch (e) {
    console.error("[ct-park] aviz la ieșirea pe comandă:", e.message);
    return { scoase, comanda, avizEroare: e.message, mesaj, iesiri: iesiriNoi };
  }
}

// ---- Prețul pus sau schimbat pe un palet din raft --------------------------
//
// Un palet fără preț îl primește de la oricine face intrări în depozit. Un
// preț care există deja îl schimbă doar administratorul: din el iese costul
// cu care pleacă marfa. Fiecare schimbare rămâne scrisă în ct_palet_preturi —
// cine, când, din cât în cât.
//
// Prețul se scrie pe LINIILE paletului (ele sunt adevărul), apoi antetul se
// rescrie din ele. Un palet fără nicio linie cu marfă (cei intrați fără
// cantitate) NU trece prin rescrieRezumat — i-ar șterge produsul din antet;
// la el prețul se scrie direct pe antet și pe linia lui, dacă are una.
//
// `scrise` e { pret } (un preț pentru tot paletul; doar la un singur produs)
// sau { linii: { [id]: pret } } (pe fiecare produs, din fișa paletului).
// `scrise.valuta` = moneda în care sunt scrise prețurile (lib/pret-valuta.js):
// se trec în lei la cursul ei, iar sursa ține minte din ce s-au făcut.
// `scrise.nota` = nota gata făcută, când prețul vine deja în lei de la un alt
// palet cu aceeași marfă (punePretLaFel).
const SURSA_PRET_PUS = "pus după intrare";
const SURSA_PRET_CORECTAT = "corectat după intrare";
const oraRoAcum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);

async function punePret(user, paletId, scrise) {
  const p = await db.prepare("SELECT * FROM ct_paleti WHERE id = ?").get(nr(paletId)).catch(() => null);
  if (!p) return { eroare: "Paletul nu există." };
  if (p.data_iesire) return { eroare: `${p.cod} a ieșit din depozit — prețul lui nu se mai schimbă.` };
  const admin = !!user && user.rol === "admin";
  const toate = await liniiPalet(p.id);
  const cuMarfa = toate.filter((l) => nr(l.cantitate) > CPL.EPS);
  const tinta = cuMarfa.length ? cuMarfa : toate.slice(0, 1);
  const s = scrise || {};
  let cereri;
  if (s.linii && Object.keys(s.linii).length) {
    cereri = tinta
      .filter((l) => String(s.linii[l.id] == null ? "" : s.linii[l.id]).trim() !== "")
      .map((l) => ({ linie: l, text: s.linii[l.id] }));
  } else {
    if (cuMarfa.length > 1) return { eroare: `Pe ${p.cod} sunt mai multe produse: prețul se pune pe fiecare, din fișa paletului.` };
    cereri = String(s.pret == null ? "" : s.pret).trim() === "" ? [] : [{ linie: tinta[0] || null, text: s.pret }];
  }
  const valuta = s.valuta && s.valuta.ok ? s.valuta : PV.LEI;
  const inCe = PV.eLei(valuta) ? "în lei" : "în " + valuta.moneda;
  if (!cereri.length) return { eroare: `Scrie prețul: un număr mai mare ca zero, ${inCe} pe unitatea de măsură.` };

  const schimbari = [];
  for (const c of cereri) {
    const scris = CI.cifra(c.text);
    const pret = scris === null ? null : PV.inLei(scris, valuta);
    const nume = (c.linie ? c.linie.produs_text : p.produs_text) || "marfa";
    if (pret === null || !(rotPret(pret) > 0)) return { eroare: `„${nume}”: scrie prețul ca număr mai mare ca zero, ${inCe} pe unitatea de măsură.` };
    const vechi = c.linie ? nr(c.linie.pret_unitar) : nr(p.pret_unitar);
    if (vechi > 0 && acelasiPret(pret, vechi)) continue;
    if (vechi > 0 && !admin) return { eroare: `„${nume}” are deja preț (${scriePret(vechi)} lei). Un preț pus îl schimbă doar administratorul.` };
    schimbari.push({
      linie: c.linie,
      marfa: nume,
      vechi: vechi > 0 ? vechi : null,
      nou: rotPret(pret),
      nota: s.nota || PV.nota(scris, valuta),
      sursaVeche: (c.linie ? c.linie.pret_sursa : p.pret_sursa) || null,
    });
  }
  if (!schimbari.length) return { ok: true, palet: p, schimbari: [] };

  const cine = user ? user.nume : null;
  const cand = oraRoAcum();
  const sursaLui = (x) => (x.vechi ? SURSA_PRET_CORECTAT : SURSA_PRET_PUS) + (x.nota ? ": " + x.nota : "");
  for (const x of schimbari) {
    const sursa = sursaLui(x);
    if (x.linie) {
      await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE id = ? AND palet_id = ?").run(x.nou, sursa, x.linie.id, p.id);
    }
    await db
      .prepare(
        `INSERT INTO ct_palet_preturi (palet_id, palet_linie_id, pret_vechi, pret_nou, sursa_veche, creat_de, creat_la)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(p.id, x.linie ? x.linie.id : null, x.vechi, x.nou, x.sursaVeche, cine, cand);
  }
  if (cuMarfa.length) await rescrieRezumat(p.id);
  else {
    const x = schimbari[0];
    await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE id = ?").run(x.nou, sursaLui(x), p.id);
  }
  console.log(`[ct-park] pret pe ${p.cod}: ${schimbari.map((x) => `${x.vechi ? scriePret(x.vechi) : "fără"} → ${scriePret(x.nou)}`).join("; ")} de ${cine || "?"}`);
  return { ok: true, palet: p, schimbari };
}

// Valoarea unui palet și dacă îi lipsește prețul se judecă după LINIILE lui —
// ele sunt adevărul. Antetul ține doar un rezumat: un palet cu produse în
// unități diferite n-are pe antet nici cantitate, nici preț, deși fiecare
// linie le are, și până acum apărea „fără preț" cu valoare zero. Paletul fără
// nicio linie cu marfă (cei vechi, fără cantitate) se judecă după antet.
// Aceleași trei bucăți de SQL în toate locurile care arată valoarea stocului.
const sqlAreMarfa = (p) => `EXISTS (SELECT 1 FROM ct_palet_linii plv WHERE plv.palet_id = ${p}.id AND plv.cantitate > 0)`;
const sqlValoarePalet = (p) => `(CASE WHEN ${sqlAreMarfa(p)}
    THEN (SELECT COALESCE(SUM(plv.cantitate * COALESCE(plv.pret_unitar, 0)), 0) FROM ct_palet_linii plv WHERE plv.palet_id = ${p}.id AND plv.cantitate > 0)
    ELSE COALESCE(${p}.cantitate, 0) * COALESCE(${p}.pret_unitar, 0) END)`;
const sqlFaraPret = (p) => `(CASE WHEN ${sqlAreMarfa(p)}
    THEN EXISTS (SELECT 1 FROM ct_palet_linii plv WHERE plv.palet_id = ${p}.id AND plv.cantitate > 0 AND COALESCE(plv.pret_unitar, 0) = 0)
    ELSE COALESCE(${p}.pret_unitar, 0) = 0 END)`;

// Paletul fără denumire: o linie cu marfă care n-are nici produs, nici text
// scris; la paletul fără nicio linie cu marfă, antetul.
const sqlFaraNume = (p) => `(CASE WHEN ${sqlAreMarfa(p)}
    THEN EXISTS (SELECT 1 FROM ct_palet_linii plv WHERE plv.palet_id = ${p}.id AND plv.cantitate > 0 AND plv.produs_id IS NULL AND TRIM(COALESCE(plv.produs_text, '')) = '')
    ELSE ${p}.produs_id IS NULL AND TRIM(COALESCE(${p}.produs_text, '')) = '' END)`;

// Aceeași marfă pe alt palet: același produs din nomenclator sau, la marfa
// scrisă liber, aceeași denumire. Paleții cu mai multe produse nu intră.
const UN_SINGUR_PRODUS = "(SELECT COUNT(*) FROM ct_palet_linii plx WHERE plx.palet_id = p.id AND plx.cantitate > 0) <= 1";
const cheieLaFel = (produsId, text, pret) => {
  const marfa = nr(produsId) ? "p" + nr(produsId) : String(text || "").trim() ? "t" + String(text).trim().toLowerCase() : "";
  return marfa ? marfa + "|" + (nr(pret) > 0 ? String(rotPret(pret)) : "0") : "";
};

// Același preț și pe ceilalți paleți din depozit cu aceeași marfă: pe cei fără
// preț (dacă nici ăsta n-avea) sau pe cei cu exact prețul vechi (un preț
// greșit, corectat de administrator). Fiecare trece prin punePret, cu regulile
// și cu istoricul lui.
async function punePretLaFel(user, palet, vechi, nou, nota) {
  const unde = [];
  const arg = [nr(palet.id)];
  if (nr(palet.produs_id)) {
    unde.push("p.produs_id = ?");
    arg.push(nr(palet.produs_id));
  } else if (String(palet.produs_text || "").trim()) {
    unde.push("p.produs_id IS NULL AND LOWER(TRIM(COALESCE(p.produs_text, ''))) = ?");
    arg.push(String(palet.produs_text).trim().toLowerCase());
  } else return 0;
  if (nr(vechi) > 0) {
    unde.push("p.pret_unitar = CAST(? AS real)");
    arg.push(nr(vechi));
  } else unde.push("(p.pret_unitar IS NULL OR p.pret_unitar = 0)");
  const altii = await db
    .prepare(`SELECT p.id FROM ct_paleti p WHERE p.data_iesire IS NULL AND p.id <> ? AND ${UN_SINGUR_PRODUS} AND ${unde.join(" AND ")} ORDER BY p.id`)
    .all(...arg)
    .catch(() => []);
  let n = 0;
  for (const a of altii) {
    const r = await punePret(user, a.id, { pret: nou, nota: nota || "" });
    if (r.ok && r.schimbari.length) n++;
  }
  return n;
}

// ---- Corectarea mărfii de pe un palet --------------------------------------
//
// CE A CERUT VALI, 11.11.2026:
//   „În depozit, dacă se greșește cantitatea să se poată edita ulterior, se
//    păstrează data și cine a modificat."
//   „Administratorii să poată edita și denumire produs, să aleagă practic
//    altul, dar tot așa se salvează cine și ce a modificat."
//
// E pentru o cifră sau o denumire SCRISĂ greșit, nu pentru marfă care a venit
// sau a plecat — pentru aia sunt „Adaugă" și „Scoate", care lasă urma lor.
//
// CINE CE POATE:
//   • cantitatea — oricine face intrări în depozit;
//   • unitatea de măsură și denumirea — oricine, acolo unde LIPSESC; odată
//     scrise, le schimbă doar administratorul (aceeași regulă ca la preț).
//
// CE SE ÎNTÂMPLĂ CU RESTUL:
//   • prețul pe unitate rămâne; valoarea paletului se schimbă odată cu
//     cantitatea;
//   • „cu cât a intrat paletul" (cantitate_intrare) se mută cu aceeași
//     diferență — greșeala a fost la intrare. Din ea știe recepția cât s-a pus
//     pe raft: dacă acum e mai mult decât scria recepția, recepția ia
//     cantitatea de pe paleți (ca la intrare); dacă e mai puțin, rândul
//     recepției are din nou marfă nepusă și omul e anunțat;
//   • la schimbarea produsului cantitatea și unitatea rămân cum erau scrise —
//     dacă produsul nou se ține în altă unitate, omul e anunțat;
//   • pe palet trebuie să rămână ceva: un palet gol se scoate, nu se „corectează
//     la zero" (o linie greșită de pe un palet cu mai multe produse poate fi
//     pusă pe zero).
//
// Fiecare lucru schimbat lasă un rând în ct_palet_corectii.
const SUS_CANTITATE = 1e9;
const textUm = (l) => String((l && (l.um || l.produs_um)) || "").trim();
const scrieCant = (x) => nr(x).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const cuCod = (nume, cod) => `${nume}${String(cod || "").trim() ? " (" + String(cod).trim() + ")" : ""}`;

async function corecteazaMarfa(user, paletId, cerere) {
  const p = await db.prepare("SELECT * FROM ct_paleti WHERE id = ?").get(nr(paletId)).catch(() => null);
  if (!p) return { eroare: "Paletul nu există." };
  if (p.data_iesire) return { eroare: `${p.cod} a ieșit din depozit — marfa de pe el nu se mai corectează.` };
  const admin = !!user && user.rol === "admin";
  const toate = await liniiPalet(p.id);
  if (!toate.length) return { eroare: `${p.cod} n-are nicio linie de marfă.` };
  const cuMarfa = toate.filter((l) => nr(l.cantitate) > CPL.EPS);
  const tinta = cuMarfa.length ? cuMarfa : toate.slice(0, 1);
  // Rândurile cum sunt în bază: denumirea SCRISĂ, nu cea adusă din catalog.
  const brute = new Map();
  for (const r of await db.prepare("SELECT id, produs_id, produs_text, um FROM ct_palet_linii WHERE palet_id = ?").all(p.id)) brute.set(Number(r.id), r);
  const areNumeLinie = (l) => areNume(brute.get(Number(l.id)));
  const numeDe = (l) => (areNumeLinie(l) ? l.produs_text : "marfa fără denumire");

  const c = cerere || {};
  const scrise = c.linii || {};
  const schimbari = [];
  const cantFinala = new Map(tinta.map((l) => [Number(l.id), nr(l.cantitate)]));
  const umFinala = new Map(tinta.map((l) => [Number(l.id), textUm(l)]));

  // 1. Cantitatea și unitatea de măsură, pe fiecare linie.
  for (const l of tinta) {
    const s = scrise[l.id] || {};
    const textCant = String(s.cantitate == null ? "" : s.cantitate).trim();
    if (textCant !== "") {
      const q = CPL.cifra(textCant);
      if (q === null || q < 0) return { eroare: `„${numeDe(l)}”: scrie cantitatea ca număr, de exemplu 1151 sau 12,5.` };
      if (q > SUS_CANTITATE) return { eroare: `„${numeDe(l)}”: ${textCant} e prea mult pentru un palet.` };
      const noua = Math.round(q * 1000) / 1000;
      if (Math.abs(noua - nr(l.cantitate)) > CPL.EPS) {
        schimbari.push({ camp: "cantitate", linie: l, veche: nr(l.cantitate), noua });
        cantFinala.set(Number(l.id), noua);
      }
    }
    const umNou = String(s.um == null ? "" : s.um).trim();
    if (umNou !== "" && umNou.toLowerCase() !== textUm(l).toLowerCase()) {
      // Marfa cu produs din nomenclator are unitatea produsului: de aici se poate doar aduce la ea.
      const umProdus = String(l.produs_um || "").trim();
      if (umProdus && umNou.toLowerCase() !== umProdus.toLowerCase()) {
        return { eroare: `„${numeDe(l)}” e în ${umProdus}, cum scrie în fișa produsului. Unitatea de măsură se schimbă doar din Produse.` };
      }
      if (textUm(l) && !admin) {
        return { eroare: `„${numeDe(l)}” e în ${textUm(l)}. Unitatea de măsură o schimbă doar administratorul; unde lipsește, o completează oricine face intrări.` };
      }
      if (umNou.length > 12) return { eroare: `„${numeDe(l)}”: unitatea de măsură e prea lungă. Scrie kg, buc, role…` };
      schimbari.push({ camp: "um", linie: l, veche: textUm(l) || null, noua: umNou });
      umFinala.set(Number(l.id), umNou);
    }
  }
  if (schimbari.some((x) => x.camp === "cantitate") && ![...cantFinala.values()].some((q) => q > CPL.EPS)) {
    return { eroare: `Pe ${p.cod} trebuie să rămână ceva. Dacă paletul e gol, scoate-l din depozit, cu „Scoate paletul din depozit”.` };
  }

  // 2. Marfa: alt produs din catalog sau altă denumire.
  const pr = c.produs || {};
  const textMarfa = String(pr.text == null ? "" : pr.text).trim().slice(0, 200);
  if (nr(pr.produs_id) > 0 || textMarfa) {
    const l = tinta.length === 1 ? tinta[0] : tinta.find((x) => Number(x.id) === nr(pr.linie));
    if (!l) return { eroare: "Pe palet sunt mai multe produse: alege la care dintre ele schimbi marfa." };
    const brut = brute.get(Number(l.id)) || {};
    let produs = null;
    if (nr(pr.produs_id) > 0) {
      produs = await db
        .prepare("SELECT id, cod, denumire, unitate_masura FROM produse WHERE id = ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL")
        .get(nr(pr.produs_id));
      if (!produs) return { eroare: "Produsul ales nu mai e în catalog. Caută-l din nou." };
    } else produs = await produsDupaCodSauNume(textMarfa);
    const aceeasi = produs
      ? nr(brut.produs_id) === Number(produs.id)
      : !(nr(brut.produs_id) > 0) && String(brut.produs_text || "").trim().toLowerCase() === textMarfa.toLowerCase();
    if (!aceeasi) {
      if (areNumeLinie(l) && !admin) {
        return { eroare: `Marfa de pe palet („${l.produs_text}”) o schimbă doar administratorul. Unde denumirea lipsește, o completează oricine face intrări.` };
      }
      schimbari.push({ camp: "marfa", linie: l, produs, text: produs ? null : textMarfa });
    }
  }
  if (!schimbari.length) return { ok: true, palet: p, schimbari: [], avertismente: [] };

  const cine = user ? user.nume : null;
  const cand = oraRoAcum();
  const motiv = String(c.motiv == null ? "" : c.motiv).trim().slice(0, 300) || null;
  const tineMinte = (x) =>
    db
      .prepare(
        `INSERT INTO ct_palet_corectii (palet_id, palet_linie_id, camp, vechi, nou, cantitate_veche, cantitate_noua, produs_vechi_id, produs_nou_id, motiv, creat_de, creat_la)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(p.id, x.linie, x.camp, x.vechi, x.nou, x.cantVeche == null ? null : x.cantVeche, x.cantNoua == null ? null : x.cantNoua, x.produsVechi || null, x.produsNou || null, motiv, cine, cand);

  const avertismente = [];
  const facute = [];
  let diferenta = 0;
  for (const x of schimbari) {
    const l = x.linie;
    const lid = Number(l.id);
    if (x.camp === "cantitate") {
      await db.prepare("UPDATE ct_palet_linii SET cantitate = ? WHERE id = ? AND palet_id = ?").run(x.noua, lid, p.id);
      diferenta += x.noua - x.veche;
      const um = umFinala.get(lid);
      const cu = (v) => `${scrieCant(v)}${um ? " " + um : ""}`;
      const vechi = x.veche > CPL.EPS ? cu(x.veche) : "fără cantitate";
      await tineMinte({ linie: lid, camp: "cantitate", vechi, nou: cu(x.noua), cantVeche: x.veche, cantNoua: x.noua });
      facute.push(`${tinta.length > 1 ? numeDe(l) + ": " : ""}cantitatea ${vechi} → ${cu(x.noua)}`);
    } else if (x.camp === "um") {
      await db.prepare("UPDATE ct_palet_linii SET um = ? WHERE id = ? AND palet_id = ?").run(x.noua, lid, p.id);
      await tineMinte({ linie: lid, camp: "um", vechi: x.veche, nou: x.noua });
      facute.push(`${tinta.length > 1 ? numeDe(l) + ": " : ""}unitatea de măsură ${x.veche || "nescrisă"} → ${x.noua}`);
    } else {
      const brut = brute.get(lid) || {};
      const numeVechi = areNumeLinie(l) ? cuCod(l.produs_text, l.produs_cod) : null;
      const numeNou = x.produs ? cuCod(x.produs.denumire, x.produs.cod) : x.text;
      // Cantitatea a fost numărată în unitatea de pe palet: rămâne aceea. Doar
      // unde paletul n-avea niciuna vine cea a produsului.
      const umPalet = umFinala.get(lid);
      const umProdus = x.produs ? String(x.produs.unitate_masura || "").trim() : "";
      const umDupa = umPalet || umProdus || null;
      await db
        .prepare("UPDATE ct_palet_linii SET produs_id = ?, produs_text = ?, um = ? WHERE id = ? AND palet_id = ?")
        .run(x.produs ? x.produs.id : null, x.produs ? null : x.text, umDupa, lid, p.id);
      await tineMinte({ linie: lid, camp: "marfa", vechi: numeVechi, nou: numeNou, produsVechi: nr(brut.produs_id) || null, produsNou: x.produs ? x.produs.id : null });
      facute.push(`marfa ${numeVechi ? "„" + numeVechi + "”" : "fără denumire"} → „${numeNou}”`);
      if (umPalet && umProdus && umPalet.toLowerCase() !== umProdus.toLowerCase()) {
        avertismente.push(`Pe palet cantitatea e în ${umPalet}, iar „${x.produs.denumire}” se ține în ${umProdus} — verifică unitatea și cantitatea.`);
      }
      // Paletul fără categorie o ia pe a produsului, ca la intrare.
      if (x.produs && !String(p.categorie || "").trim()) {
        const cat = await require("../lib/stoc-categorii").tipPentruPaletNou(Number(x.produs.id)).catch(() => null);
        if (cat) await db.prepare("UPDATE ct_paleti SET categorie = ? WHERE id = ? AND COALESCE(categorie, '') = ''").run(cat, p.id);
      }
    }
  }

  // Antetul paletului. Cu marfă pe linii îl rescrie rezumatul; paletul fără
  // cantitate își ține denumirea doar pe antet, iar rezumatul i-ar șterge-o.
  const dupa = await liniiPalet(p.id);
  if (dupa.some((l) => nr(l.cantitate) > CPL.EPS)) await rescrieRezumat(p.id);
  else if (dupa[0]) {
    await db.prepare("UPDATE ct_paleti SET produs_id = ?, produs_text = ?, um = ? WHERE id = ?").run(dupa[0].produs_id || null, dupa[0].produs_text || null, dupa[0].um || null, p.id);
  }

  // Cu cât a intrat paletul — și, prin el, cât s-a pus pe raft din recepție.
  if (Math.abs(diferenta) > CPL.EPS) {
    if (p.cantitate_intrare != null) {
      await db.prepare("UPDATE ct_paleti SET cantitate_intrare = GREATEST(0, cantitate_intrare + ?) WHERE id = ?").run(Math.round(diferenta * 1000) / 1000, p.id);
    }
    if (nr(p.receptie_linie_id)) {
      if (diferenta > 0) {
        const a = await require("./receptie").aliniazaLaPaleti(nr(p.receptie_linie_id), user).catch((e) => {
          console.error("[ct-park] recepția, după corectare:", e.message);
          return null;
        });
        if (a && a.surplus > 0) avertismente.push(`Recepția a luat și ea cantitatea de pe paleți: ${scrieCant(a.inainte)} → ${scrieCant(a.primit)}${a.um ? " " + a.um : ""}.`);
      } else {
        const r = await db
          .prepare(
            `SELECT rl.cantitate_primita, rl.um, rl.ct_inchis_la, r.numar, r.id AS rid, r.stare,
                    COALESCE((SELECT SUM(${require("../lib/gata-productie").cantPusa("x")}) FROM ct_paleti x WHERE x.receptie_linie_id = rl.id), 0) AS pus
               FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id WHERE rl.id = ?`
          )
          .get(nr(p.receptie_linie_id))
          .catch(() => null);
        const ramas = r ? Math.round((nr(r.cantitate_primita) - nr(r.pus)) * 1000) / 1000 : 0;
        if (r && r.stare === "finalizata" && !r.ct_inchis_la && ramas > CPL.EPS) {
          avertismente.push(
            `În recepția ${r.numar || "#" + r.rid} au rămas ${scrieCant(ramas)}${r.um ? " " + r.um : ""} nepuse pe raft și apar din nou la Intrare marfă. Dacă marfa aceea nu există, scoate rândul din listă acolo.`
          );
        }
      }
    }
  }
  console.log(`[ct-park] corectare pe ${p.cod}: ${facute.join("; ")} de ${cine || "?"}${motiv ? " — " + motiv : ""}`);
  return { ok: true, palet: p, schimbari, facute, avertismente };
}

// Intrarea refuzată pentru că marfa n-are denumire. „Înapoi" păstrează formularul.
function paginaFaraNume(ctx) {
  const body = `
    ${subtabs("/stocuri/ct-park/intrare", ctx.user)}
    <div class="flash flash-rosu" role="alert"><strong>Marfa n-a intrat în depozit.</strong> ${esc(MESAJ_FARA_NUME)}</div>
    <p><button class="btn" type="button" onclick="history.back()">← Înapoi la formular, cu tot ce ai scris</button></p>
    <p class="explic" style="max-width:720px">Caută produsul în catalog și alege-l din listă; dacă nu e acolo, scrie denumirea la „denumirea scrisă liber”.
      Fără denumire, paletul nu se mai găsește în stoc și nu se știe ce e pe raft.</p>`;
  return send(ctx.res, 422, layout({ user: ctx.user, title: "Lipsește denumirea mărfii", active: "/stocuri/ct-park", body }));
}

// Intrarea refuzată pentru că marfa n-are preț — sau are unul în valută, cu un
// curs care nu se poate folosi (`mesaj`). „Înapoi" păstrează formularul.
function paginaFaraPret(ctx, numeMarfa, mesaj) {
  const body = `
    ${subtabs("/stocuri/ct-park/intrare", ctx.user)}
    <div class="flash flash-rosu" role="alert"><strong>${esc(numeMarfa)} n-a intrat în depozit.</strong> ${esc(mesaj || MESAJ_FARA_PRET)}</div>
    <p><button class="btn" type="button" onclick="history.back()">← Înapoi la formular, cu tot ce ai scris</button></p>
    <p class="explic" style="max-width:720px">Prețul rămâne lipit de palet: din el iese valoarea stocului și costul cu care pleacă marfa.
      Îl găsești pe factura sau pe avizul furnizorului. La marfa făcută de noi, costul vine din rețeta produsului.</p>`;
  return send(ctx.res, 422, layout({ user: ctx.user, title: "Lipsește prețul de intrare", active: "/stocuri/ct-park", body }));
}

function register(router) {
  // Planul halei se citește o dată, la pornire. Dacă baza nu răspunde încă,
  // rămân cifrele din planul de montaj și se reîncarcă la prima salvare.
  incarcaPlan().catch(() => {});

  router.get("/stocuri/ct-park/sectiune", paginaSectiune);

  // ---- Harta: rândurile, cu gradul de umplere ----------------------------
  router.get("/stocuri/ct-park", async (ctx) => {
    const randuri = await sumarRanduri();
    const totalLocuri = randuri.reduce((s, r) => s + r.locuri, 0);
    const totalOcupate = randuri.reduce((s, r) => s + r.ocupate, 0);
    const paleti = nr((await db.prepare("SELECT COUNT(*) AS n FROM ct_paleti WHERE data_iesire IS NULL").get()).n);
    const libere = Math.max(0, totalLocuri - totalOcupate);
    const gradOcupare = totalLocuri ? (totalOcupate / totalLocuri) * 100 : 0;

    // Valoarea mărfii, la prețul cu care a intrat. Paleții fără preț se
    // numără separat: e mai cinstit să spui „lipsesc N paleți din sumă" decât
    // să dai o cifră care pare întreagă și nu e.
    const v = await db
      .prepare(
        `SELECT COALESCE(SUM(${sqlValoarePalet("p")}), 0) AS valoare,
                COUNT(*) FILTER (WHERE ${sqlFaraPret("p")}) AS fara_pret
           FROM ct_paleti p WHERE p.data_iesire IS NULL`
      )
      .get()
      .catch(() => null);
    const valoare = nr(v && v.valoare);
    const faraPret = nr(v && v.fara_pret);

    // Marfa terminată de producție și nepreluată încă (05.11.2026). Butonul
    // „Depozit" din bară duce aici, deci aici trebuie să se vadă — altfel
    // depozitul află abia când întreabă agentul.
    let dePreluat = [];
    if (poateAccesa(ctx.user, "/depozit")) {
      dePreluat = await require("./warehouse").marfaDePreluat().catch(() => []);
    }
    const bandaPreluat = dePreluat.length
      ? `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:880px;margin-bottom:12px">
           <strong>De preluat din producție: ${dePreluat.length}</strong> —
           ${dePreluat.slice(0, 3).map((x) => esc(x.ce)).join(" · ")}${dePreluat.length > 3 ? " …" : ""}
           <a class="btn small" style="margin-left:8px" href="/depozit#de-preluat">Preia</a>
         </div>`
      : "";

    if (!randuri.length) {
      const body = `
        ${subtabs("/stocuri/ct-park", ctx.user)}
        <div class="detail-box" style="border-left:4px solid var(--danger);max-width:760px">
          <h2 style="margin-top:0">Depozitul nu e încă împărțit pe locuri de palet</h2>
          <p>Ca să poți pune marfă pe adrese, ERP-ul trebuie să știe câte câmpuri și câte niveluri are fiecare rând.
             Se face o singură dată, din <a href="/stocuri/ct-park/configurare">Configurare rânduri</a> —
             sunt deja pregătite cele ${GRUPURI.flat().length} rânduri din planul de montaj, trebuie doar spus
             câte niveluri și câte câmpuri au.</p>
          <a class="btn" href="/stocuri/ct-park/configurare">Configurează rândurile</a>
          ${ARATA_SECTIUNEA_TEHNICA ? `<a class="btn secondary" href="/stocuri/ct-park/sectiune">Vezi secțiunea tehnică</a>` : ""}
        </div>`;
      return send(ctx.res, 200, layout({ user: ctx.user, title: "Depozit CT-Park", active: "/stocuri/ct-park", body }));
    }

    const body = `
      ${subtabs("/stocuri/ct-park", ctx.user)}
      ${bandaPreluat}
      <div class="toolbar">
        <a class="btn" href="/stocuri/ct-park/intrare">+ Intrare marfă</a>
        <a class="btn secondary" href="/stocuri/ct-park/paleti">Paleți în depozit</a>
      </div>
      <div class="cards">
        <div class="card"><div class="label">Paleți reali în stoc</div><div class="value">${paleti}</div>
          <div class="ct-sub">ocupă ${plural(totalOcupate, "loc", "locuri")}${paleti ? ` · ${(totalOcupate / paleti).toFixed(2)} locuri/palet` : ""}</div></div>
        <div class="card"><div class="label">Grad de ocupare</div><div class="value">${procent(gradOcupare)}</div>
          <div class="ct-sub">${totalOcupate} din ${totalLocuri} locuri — se numără locurile, nu paleții</div></div>
        <div class="card"><div class="label">Spații libere</div><div class="value">${libere}</div>
          <div class="ct-sub">locuri de palet, în ${plural(randuri.length, "rând", "rânduri")}</div></div>
        <div class="card"><div class="label">Valoarea mărfii</div><div class="value">${lei(valoare)}</div>
          <div class="ct-sub">la preț de intrare${faraPret ? ` · <a href="/stocuri/ct-park/paleti?fara_pret=1"><strong>${plural(faraPret, "palet fără preț", "paleți fără preț")}</strong></a>, nu intră în sumă` : ""}</div></div>
      </div>
      ${
        faraPret
          ? `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:820px;margin-bottom:12px">
              <strong>${plural(faraPret, "palet a intrat", "paleți au intrat")} fără preț</strong>, deci valoarea de mai sus e incompletă.
              Prețul se scrie la recepție, pe formularul de intrare — iar pentru cei deja intrați se poate completa
              din <a href="/stocuri/ct-park/paleti">lista de paleți</a>, pe fiecare palet.
            </div>`
          : ""
      }

      <p style="font-size:13px;color:var(--text-muted);max-width:820px">
        Click pe un rând ca să-i vezi fața: câmpurile pe orizontală, nivelurile pe verticală, câte trei locuri de palet
        în fiecare câmp. Cifra din bară e cât e ocupat din rând.
      </p>

      <div class="ct-randuri">
        ${randuri
          .map((r) => {
            const p = r.locuri ? Math.round((r.ocupate / r.locuri) * 100) : 0;
            const culoare = p > 90 ? "#c0392b" : p > 70 ? "#c07018" : "#2f7d4f";
            return `<a class="ct-rand-card" href="/stocuri/ct-park/rand/${r.id}">
              <div class="ct-rand-nr">Rândul ${r.numar}</div>
              <div style="margin:4px 0 8px">${pastila(r.eticheta) || '<span style="font-size:11px;color:var(--text-muted)">fără categorie</span>'}</div>
              <div class="ct-bara"><span style="width:${p}%;background:${culoare}"></span></div>
              <div class="ct-rand-cifre">${r.ocupate} / ${r.locuri} locuri · ${p}%</div>
              <div style="font-size:11px;color:var(--text-muted)">${r.campuri} câmpuri × ${plural(r.niveluri, "nivel", "niveluri")}</div>
            </a>`;
          })
          .join("")}
      </div>

      <style>
        .ct-randuri { display:grid; grid-template-columns:repeat(auto-fill,minmax(200px,1fr)); gap:12px; margin-top:8px; }
        .ct-rand-card { display:block; border:1px solid var(--border); border-radius:8px; padding:12px 14px; text-decoration:none; color:inherit; background:#fff; }
        .ct-rand-card:hover { border-color:var(--primary); box-shadow:0 1px 6px rgba(0,0,0,.06); }
        .ct-rand-nr { font-weight:700; font-size:15px; }
        .ct-bara { height:8px; border-radius:4px; background:#eceff3; overflow:hidden; }
        .ct-bara span { display:block; height:100%; }
        .ct-rand-cifre { font-size:12px; margin-top:5px; }
      </style>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Depozit CT-Park", active: "/stocuri/ct-park", body }));
  });

  // ---- Planul halei ------------------------------------------------------
  // Câte rânduri are hala, care stau spate în spate, cât de late sunt
  // culoarele. De aici se nasc și rândurile create „din planul de montaj",
  // și desenul secțiunii. Nu atinge locurile deja configurate: un rând scos
  // din plan rămâne în depozit până îl scoți tu din „Configurare rânduri".
  router.get("/stocuri/ct-park/plan", async (ctx) => {
    await incarcaPlan();
    const p = planCurent();
    const poz = pozitii();
    const latime = poz.length ? poz[poz.length - 1].x + ADANCIME : 0;
    const configurate = new Set(
      (await db.prepare("SELECT numar FROM ct_randuri").all().catch(() => [])).map((r) => nr(r.numar))
    );
    const inPlan = p.grupuri.flat();
    const lipsa = inPlan.filter((n) => !configurate.has(n));
    const inPlus = [...configurate].filter((n) => !inPlan.includes(n)).sort((a, b) => a - b);

    const body = `
      ${subtabs("/stocuri/ct-park/plan", ctx.user)}
      ${mesaje(ctx.query)}
      <h1 style="margin:6px 0 2px">Planul halei</h1>
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:880px">
        Aici se desenează hala, nu raftul: câte rânduri sunt, care stau lipite spate în spate și cât de late
        sunt culoarele dintre ele. Până acum cifrele astea erau scrise în cod — acum se schimbă de aici.
        <strong>Un grup pe linie</strong>, numerele rândurilor despărțite prin spațiu. O linie cu două numere
        înseamnă două rânduri spate în spate, iar între linii rămâne un culoar.
      </p>

      <div class="cards">
        <div class="card"><div class="label">Rânduri în plan</div><div class="value">${inPlan.length}</div>
          <div class="ct-sub">în ${plural(p.grupuri.length, "grup", "grupuri")}</div></div>
        <div class="card"><div class="label">Culoare de lucru</div><div class="value">${Math.max(0, p.grupuri.length - 1)}</div>
          <div class="ct-sub">câte ${(p.culoar / 1000).toFixed(2)} m</div></div>
        <div class="card"><div class="label">Lățime ocupată</div><div class="value">${(latime / 1000).toFixed(2)} m</div>
          <div class="ct-sub">de la primul la ultimul raft</div></div>
        <div class="card"><div class="label">Adâncime raft</div><div class="value">${(p.adancime / 1000).toFixed(2)} m</div>
          <div class="ct-sub">un rând, văzut în secțiune</div></div>
      </div>

      <form class="form" method="post" action="/stocuri/ct-park/plan" style="max-width:900px">
        <label class="field">Grupurile de rânduri, de la stânga la dreapta
          <textarea name="grupuri" rows="${Math.max(5, p.grupuri.length + 1)}" style="font-family:ui-monospace,monospace;font-size:14px;line-height:1.7">${esc(grupuriCaText(p.grupuri))}</textarea>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;max-width:640px">
          <label class="field">Adâncime raft (mm)<input type="number" name="adancime" min="200" max="4000" value="${p.adancime}" required></label>
          <label class="field">Joc spate în spate (mm)<input type="number" name="spate" min="0" max="2000" value="${p.spate}" required></label>
          <label class="field">Culoar de lucru (mm)<input type="number" name="culoar" min="500" max="20000" value="${p.culoar}" required></label>
        </div>
        <div class="form-actions">
          <button class="btn" type="submit">Salvează planul</button>
          <button class="btn secondary" type="submit" name="implicit" value="1">Înapoi la planul de montaj</button>
        </div>
      </form>

      <h2 style="margin-top:22px">Așezarea rezultată</h2>
      <div class="tabel-scroll">${table(
        ["Grup", "Rânduri", "Fel", "De la (m)", "Până la (m)"],
        p.grupuri.map((g, i) => {
          const ale = poz.filter((r) => r.grup === i);
          return [
            String(i + 1),
            g.join(" · "),
            g.length > 1 ? "spate în spate" : "rând simplu",
            ale.length ? (ale[0].x / 1000).toFixed(2) : "—",
            ale.length ? ((ale[ale.length - 1].x + ADANCIME) / 1000).toFixed(2) : "—",
          ];
        })
      )}</div>

      ${
        lipsa.length || inPlus.length
          ? `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:880px;margin-top:14px">
              ${lipsa.length ? `<div><strong>În plan, dar neconfigurate:</strong> rândurile ${lipsa.join(", ")}. Le creezi din <a href="/stocuri/ct-park/configurare">Configurare rânduri</a>.</div>` : ""}
              ${inPlus.length ? `<div style="margin-top:6px"><strong>Configurate, dar nu mai sunt în plan:</strong> rândurile ${inPlus.join(", ")}. Rămân în depozit cu marfa pe ele — planul nu le șterge, tu decizi.</div>` : ""}
            </div>`
          : ""
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Planul halei · CT-Park", active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/plan", async (ctx) => {
    const b = ctx.body || {};
    if (String(b.implicit || "") === "1") {
      await salveazaPlan(PLAN_IMPLICIT);
      return redirect(ctx.res, `/stocuri/ct-park/plan?ok=${encodeURIComponent("S-a revenit la planul de montaj.")}`);
    }
    const grupuri = grupuriDinText(b.grupuri);
    if (!grupuri.length) {
      return redirect(
        ctx.res,
        `/stocuri/ct-park/plan?eroare=${encodeURIComponent("Planul n-are niciun rând. Scrie măcar o linie cu un număr de rând.")}`
      );
    }
    const toate = grupuri.flat();
    const duplicate = toate.filter((n, i) => toate.indexOf(n) !== i);
    if (duplicate.length) {
      return redirect(
        ctx.res,
        `/stocuri/ct-park/plan?eroare=${encodeURIComponent("Rândul " + [...new Set(duplicate)].join(", ") + " apare de două ori în plan. Un rând stă într-un singur loc în hală.")}`
      );
    }
    await salveazaPlan({ grupuri, adancime: b.adancime, spate: b.spate, culoar: b.culoar });
    redirect(
      ctx.res,
      `/stocuri/ct-park/plan?ok=${encodeURIComponent(toate.length + " rânduri în " + grupuri.length + " grupuri. Planul a fost salvat.")}`
    );
  });

  // ---- Stoc la zi --------------------------------------------------------
  // Ce e ACUM în depozit, grupat pe categorii, cu de unde a venit, când a
  // intrat și pe ce raft stă. E lista pe care o ceri când sună cineva și
  // întreabă „mai avem din aia?" — de-aia are căutare, și de-aia caută în tot
  // (produs, cod, lot, furnizor, adresă), nu doar în denumire.
  // Ce e acum în depozit, cu filtrul de căutare. O citesc două rute: pagina și
  // exportul în Excel. Scrisă de două ori, exportul ar fi ajuns să scoată alte
  // rânduri decât cele de pe ecran — și n-ar fi observat nimeni până nu s-ar fi
  // certat două persoane pe același număr.
  async function stocLaZi(query, user) {
    const cauta = String((query && query.q) || "").trim();

    // Cine are din Depozit doar pagina asta — agentul de vânzări — vede marfa,
    // cantitatea și locul, nu și furnizorul sau prețul de intrare: aceeași
    // regulă ca la Cereri de preț (modules/rfq.js). Nici căutarea nu merge pe
    // furnizor, altfel l-ar afla căutând. Cine are tot Depozitul vede tot.
    const vedeTot = poateAccesa(user, "/stocuri/ct-park");
    // Butonul „Intrare marfă" rămâne la vedere, ca să știe că operația există,
    // dar e inactiv pentru cine nu poate face intrarea.
    const poateIntra = poateAccesa(user, "/stocuri/ct-park/intrare");

    // Paleții din depozit. Locurile se aduc separat și se lipesc în JS: un
    // palet lat stă pe două-trei locuri, iar un JOIN ar multiplica rândul
    // și ar strica totalurile de cantitate și valoare.
    // Furnizorul scris pe palet există doar după ce a rulat migrarea. Până
    // atunci pagina merge oricum, cu furnizorul dedus din facturi.
    const cuFurnizor = await areColoana("ct_paleti", "furnizor_id");
    const paleti = await db
      .prepare(
        `SELECT p.id, p.cod, p.produs_id, p.produs_text, p.cantitate, p.um, p.lot, p.categorie,
                p.data_intrare, p.pret_unitar, p.pret_sursa,
                ${sqlValoarePalet("p")} AS valoare_palet, CASE WHEN ${sqlFaraPret("p")} THEN 1 ELSE 0 END AS fara_pret,
                ${cuFurnizor ? "p.furnizor_id, p.furnizor_text, f.nume AS furnizor_nume" : "NULL AS furnizor_id, NULL AS furnizor_text, NULL AS furnizor_nume"},
                pr.denumire AS produs, pr.cod AS produs_cod, pr.unitate_masura
           FROM ct_paleti p
           LEFT JOIN produse pr ON pr.id = p.produs_id
           ${cuFurnizor ? "LEFT JOIN parteneri f ON f.id = p.furnizor_id" : ""}
          WHERE p.data_iesire IS NULL
          ORDER BY p.data_intrare DESC, p.id DESC`
      )
      .all();

    const locuri = await db
      .prepare(
        `SELECT o.palet_id, l.adresa, l.nivel, l.camp, l.pozitie, r.numar AS rand
           FROM ct_ocupari o
           JOIN ct_locuri l ON l.id = o.loc_id
           JOIN ct_randuri r ON r.id = l.rand_id
          ORDER BY r.numar, l.nivel, l.camp, l.pozitie`
      )
      .all();
    const peP = new Map();
    for (const l of locuri) {
      const k = Number(l.palet_id);
      if (!peP.has(k)) peP.set(k, []);
      peP.get(k).push(l);
    }

    // Furnizorul, când nu e scris pe palet. Se ia din ultima factură de
    // ACHIZIȚIE în care apare produsul — e o deducție, nu un fapt, de-aia se
    // arată cu gri și cu „(dedus)". Ce se scrie la recepție bate deducția.
    const idProduse = [...new Set(paleti.map((p) => nr(p.produs_id)).filter(Boolean))];
    const dedus = new Map();
    if (idProduse.length && vedeTot) {
      const semne = idProduse.map(() => "?").join(", ");
      const randuri = await db
        .prepare(
          `SELECT fl.produs_id, pa.nume, f.data_emiterii
             FROM facturi_linii fl
             JOIN facturi f ON f.id = fl.factura_id AND f.directie = 'achizitie'
             JOIN parteneri pa ON pa.id = f.partener_id
            WHERE fl.produs_id IN (${semne})
            ORDER BY f.data_emiterii`
        )
        .all(...idProduse)
        .catch(() => []);
      // Ordonate crescător, deci ultima scriere câștigă: rămâne cea mai recentă.
      for (const r of randuri || []) dedus.set(nr(r.produs_id), r.nume);
    }

    const randuriStoc = paleti.map((p) => {
      const ls = peP.get(Number(p.id)) || [];
      const furnizor = vedeTot ? p.furnizor_nume || p.furnizor_text || null : null;
      const furnizorDedus = furnizor ? null : dedus.get(nr(p.produs_id)) || null;
      return {
        ...p,
        marfa: p.produs || p.produs_text || "(fără denumire)",
        cod: p.produs_cod || p.cod || "",
        cod_palet: p.cod || "",
        um: p.um || p.unitate_masura || "",
        adrese: ls.map((l) => l.adresa),
        rand: ls.length ? ls[0].rand : null,
        nivel: ls.length ? ls[0].nivel : null,
        camp: ls.length ? ls[0].camp : null,
        furnizor,
        furnizorDedus,
        valoare: nr(p.valoare_palet),
        faraPret: nr(p.fara_pret) === 1,
      };
    });

    const potrivit = (r) => {
      if (!cauta) return true;
      const t = cauta.toLowerCase();
      return [r.marfa, r.cod, r.lot, r.categorie, r.furnizor, r.furnizorDedus, r.um, r.data_intrare]
        .concat(r.adrese)
        .some((x) => String(x || "").toLowerCase().includes(t));
    };
    const vizibile = randuriStoc.filter(potrivit);

    // Grupate pe categorie, în ordinea din nomenclator, cu „fără categorie" la
    // final — nu în mijloc, unde s-ar pierde.
    const ordine = CATEGORII.concat(["(fără categorie)"]);
    const grupe = new Map(ordine.map((c) => [c, []]));
    for (const r of vizibile) {
      const c = CATEGORII.includes(String(r.categorie)) ? String(r.categorie) : "(fără categorie)";
      grupe.get(c).push(r);
    }

    const valoareTotala = vizibile.reduce((s, r) => s + r.valoare, 0);
    const faraPret = vizibile.filter((r) => r.faraPret).length;
    const locuriOcupate = vizibile.reduce((s, r) => s + r.adrese.length, 0);
    return { cauta, vedeTot, poateIntra, cuFurnizor, randuriStoc, vizibile, ordine, grupe, valoareTotala, faraPret, locuriOcupate };
  }

  // De pe 09.11.2026 „Stoc la zi" se deschide pe PRODUSE, cu rezervările
  // agenților (modules/stoc-la-zi.js). Vederea de aici, pe paleți — lot, loc,
  // furnizor, preț —, rămâne la ?vedere=paleti, un clic mai încolo.
  router.get("/stocuri/ct-park/stoc", async (ctx) => {
    if (String((ctx.query && ctx.query.vedere) || "") !== "paleti") {
      return require("./stoc-la-zi").pagina(ctx, { subtabs: subtabs("/stocuri/ct-park/stoc", ctx.user) });
    }
    const { cauta, vedeTot, poateIntra, cuFurnizor, randuriStoc, vizibile, ordine, grupe, valoareTotala, faraPret, locuriOcupate } =
      await stocLaZi(ctx.query, ctx.user);

    const cap = ["Marfă", "Cod", "Lot", "Cantitate", "Furnizor", "Intrat în stoc", "Unde stă", "Valoare"];
    const randCatre = (r) => [
      // Denumirea lungă pe 2–3 rânduri, ca în vederea pe produse.
      numeLung(esc(r.marfa)),
      esc(r.cod || "—"),
      esc(r.lot || "—"),
      `${nr(r.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${esc(r.um)}`,
      r.furnizor
        ? esc(r.furnizor)
        : r.furnizorDedus
          ? `<span style="color:var(--text-muted)">${esc(r.furnizorDedus)} <span style="font-size:11px">(dedus)</span></span>`
          : '<span style="color:var(--text-muted)">—</span>',
      esc(String(r.data_intrare || "").slice(0, 10)),
      r.adrese.length
        ? `<span title="${esc(r.adrese.join(", "))}">${esc(r.adrese[0])}${r.adrese.length > 1 ? ` <span style="font-size:11px;color:var(--text-muted)">+${r.adrese.length - 1}</span>` : ""}</span>
           <div style="font-size:11px;color:var(--text-muted)">rând ${esc(String(r.rand))} · câmp ${esc(String(r.camp))} · nivel ${esc(String(r.nivel))}</div>`
        : '<span style="color:var(--danger,#b91c1c)">nicăieri — palet fără loc</span>',
      !r.faraPret || r.valoare > 0
        ? `${r.valoare.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei${
            nr(r.pret_unitar) ? `<div style="font-size:11px;color:var(--text-muted)">${nr(r.pret_unitar).toLocaleString("ro-RO", { maximumFractionDigits: 6 })} / ${esc(r.um || "UM")}</div>` : ""
          }${r.faraPret ? '<div style="font-size:11px;color:var(--warn,#b5760b)">o parte fără preț</div>' : ""}`
        : '<span style="color:var(--text-muted)">fără preț</span>',
    ];
    // Coloanele pe care nu le vede cine are doar pagina asta: Furnizor și Valoare.
    const ascunse = vedeTot ? [] : [4, 7];
    const fara = (v) => v.filter((_, i) => !ascunse.includes(i));

    const sectiuni = ordine
      .filter((c) => grupe.get(c).length)
      .map((c) => {
        const lista = grupe.get(c);
        const val = lista.reduce((s, r) => s + r.valoare, 0);
        const total = [
          `<strong>${plural(lista.length, "palet", "paleți")}</strong>`,
          "",
          "",
          "",
          "",
          "",
          `<strong>${plural(lista.reduce((s, r) => s + r.adrese.length, 0), "loc", "locuri")}</strong>`,
          `<strong>${val.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei</strong>`,
        ];
        return `<h2 style="margin:22px 0 6px">${esc(c)} <span style="font-size:13px;font-weight:400;color:var(--text-muted)">— ${plural(lista.length, "palet", "paleți")}</span></h2>
          <div class="tabel-scroll">${table(fara(cap), lista.map((r) => fara(randCatre(r))), { total: fara(total) })}</div>`;
      })
      .join("");

    const body = `
      ${subtabs("/stocuri/ct-park/stoc", ctx.user)}
      <h1 style="margin:6px 0 2px">Stoc la zi</h1>
      <p style="margin:0 0 12px;color:var(--text-muted);font-size:13px;max-width:900px">
        ${
          vedeTot
            ? `Tot ce e acum în depozit, grupat pe categorii. Pentru fiecare palet: de la cine a venit, când a intrat
        și pe ce raft stă. Căutarea merge în denumire, cod, lot, furnizor, categorie și adresă — deci poți căuta
        și „R3-05" ca să vezi ce e pe un anume loc.`
            : `Tot ce e acum în depozit, grupat pe categorii: ce marfă e, câtă e, când a intrat și pe ce raft stă.
        Căutarea merge în denumire, cod, lot, categorie și adresă.`
        }
      </p>

      ${
        cuFurnizor || !vedeTot
          ? ""
          : `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:880px">
              Baza de date n-a primit încă migrarea pentru furnizorul scris pe palet, deci toți furnizorii de mai jos
              sunt <strong>deduși din facturile de achiziție</strong>. Se rezolvă singur la următoarea pornire a aplicației,
              după ce ajunge pe server versiunea nouă a fișierului <code>lib/db.js</code>.
            </div>`
      }

      <form method="get" action="/stocuri/ct-park/stoc" class="toolbar">
        <span style="font-size:13px"><a href="/stocuri/ct-park/stoc${cauta ? "?q=" + encodeURIComponent(cauta) : ""}">Pe produse</a> · <strong>Pe paleți</strong></span>
        <input type="hidden" name="vedere" value="paleti">
        <input type="search" name="q" value="${esc(cauta)}" placeholder="${vedeTot ? "caută marfă, lot, furnizor, adresă…" : "caută marfă, cod, lot, adresă…"}" style="min-width:320px">
        <button class="btn" type="submit">Caută</button>
        ${cauta ? `<a class="btn secondary" href="/stocuri/ct-park/stoc?vedere=paleti">Vezi tot</a>` : ""}
        ${
          ctx.user && ctx.user.rol === "admin"
            ? `<a class="btn secondary" href="/stocuri/ct-park/stoc/export.xlsx${cauta ? "?q=" + encodeURIComponent(cauta) : ""}"
                  title="${cauta ? "Doar paleții găsiți la căutare" : "Tot stocul"}, cu furnizor, preț și valoare">Export Excel</a>`
            : ""
        }
        ${
          poateIntra
            ? `<a class="btn secondary" href="/stocuri/ct-park/intrare">+ Intrare marfă</a>`
            : `<button type="button" class="btn secondary" disabled title="Intrarea de marfă o face depozitul" style="opacity:.45;cursor:not-allowed">+ Intrare marfă</button>`
        }
      </form>

      <div class="cards">
        <div class="card"><div class="label">Paleți${cauta ? " găsiți" : " în depozit"}</div><div class="value">${vizibile.length}</div>
          <div class="ct-sub">${cauta ? `din ${randuriStoc.length} în total` : "paleți reali, nu locuri"}</div></div>
        <div class="card"><div class="label">Locuri ocupate</div><div class="value">${locuriOcupate}</div>
          <div class="ct-sub">${vizibile.length ? (locuriOcupate / vizibile.length).toFixed(2) : "0"} locuri/palet · un palet lat stă pe 2–3</div></div>
        ${
          vedeTot
            ? `<div class="card"><div class="label">Valoare la preț de intrare</div><div class="value">${lei(valoareTotala)}</div>
          <div class="ct-sub">${faraPret ? `<strong>${plural(faraPret, "palet fără preț", "paleți fără preț")}</strong>, nu intră în sumă${poateIntra ? ` — <a href="/stocuri/ct-park/paleti?fara_pret=1">pune prețurile</a>` : ""}` : "toți paleții au preț"}</div></div>`
            : ""
        }
      </div>

      ${vizibile.length ? sectiuni : `<p style="margin-top:18px">${cauta ? "Nimic nu se potrivește cu „" + esc(cauta) + "”." : "Depozitul e gol."}</p>`}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Stoc la zi · CT-Park", active: "/stocuri/ct-park", body }));
  });

  // Stocul la zi, în Excel. Cererea lui Vali, 05.11.2026: „să se poată exporta
  // și în xls asta de către admini".
  //
  // Doar administratorii: fișierul are furnizorii și prețurile de intrare ale
  // întregului depozit. Pe ecran se văd; descărcate, pleacă mai departe.
  // Aceeași regulă ca la exportul de parteneri.
  //
  // Scoate exact rândurile paginii (aceeași funcție, același filtru de
  // căutare), dar cu toate coloanele: codul paletului separat de codul
  // produsului, locurile toate, prețul pe unitate. Un .xlsx adevărat, nu .xls:
  // se deschide fără avertisment în Excel (vezi lib/export-xlsx.js).
  router.get("/stocuri/ct-park/stoc/export.xlsx", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (ctx.user.rol !== "admin") {
      // Nu redirectăm spre pagină: un „export" care descarcă pagina de stoc în
      // loc de Excel l-ar face pe om să creadă că s-a stricat butonul.
      return send(ctx.res, 403, layout({
        user: ctx.user,
        title: "Export stoc la zi",
        active: "/stocuri/ct-park",
        body: `<p>Exportul stocului în Excel e rezervat administratorilor.</p>
               <p style="color:var(--text-muted);max-width:620px">Fișierul are furnizorii și prețurile de intrare ale
               întregului depozit. Pe ecran le vezi; descărcate, pleacă mai departe. Dacă ai nevoie de el, cere-i-l unui
               administrator.</p>
               <p><a class="btn secondary" href="/stocuri/ct-park/stoc">Înapoi la stoc</a></p>`,
      }));
    }

    const d = await stocLaZi(ctx.query, ctx.user);
    const randuri = [];
    for (const c of d.ordine) {
      for (const r of d.grupe.get(c)) {
        const pret = nr(r.pret_unitar);
        randuri.push({
          categorie: c,
          marfa: r.marfa,
          cod_produs: r.produs_cod || "",
          cod_palet: r.cod_palet || "",
          lot: r.lot || "",
          cantitate: nr(r.cantitate),
          um: r.um || "",
          furnizor: r.furnizor || (r.furnizorDedus ? r.furnizorDedus + " (dedus din facturi)" : ""),
          intrat: String(r.data_intrare || "").slice(0, 10),
          adrese: r.adrese.join(", "),
          rand: r.rand,
          camp: r.camp,
          nivel: r.nivel,
          // Fără preț, celula rămâne goală, nu zero: un zero s-ar aduna în
          // sumă ca o valoare adevărată, iar cine filtrează în Excel n-ar mai
          // vedea care paleți n-au preț.
          pret: pret || "",
          valoare: r.valoare > 0 ? r.valoare : "",
          sursa_pret: pret ? r.pret_sursa || "" : "",
        });
      }
    }
    const foaie = {
      nume: "Stoc la zi",
      coloane: [
        { titlu: "Categorie", cheie: "categorie", tip: "text", latime: 20 },
        { titlu: "Marfă", cheie: "marfa", tip: "text", latime: 46 },
        { titlu: "Cod produs", cheie: "cod_produs", tip: "text", latime: 24 },
        { titlu: "Cod palet", cheie: "cod_palet", tip: "text", latime: 16 },
        { titlu: "Lot", cheie: "lot", tip: "text", latime: 14 },
        { titlu: "Cantitate", cheie: "cantitate", tip: "zecimal", latime: 12 },
        { titlu: "UM", cheie: "um", tip: "text", latime: 8 },
        { titlu: "Furnizor", cheie: "furnizor", tip: "text", latime: 32 },
        { titlu: "Intrat în stoc", cheie: "intrat", tip: "data", latime: 14 },
        { titlu: "Unde stă", cheie: "adrese", tip: "text", latime: 24 },
        { titlu: "Rând", cheie: "rand", tip: "zecimal", latime: 8 },
        { titlu: "Câmp", cheie: "camp", tip: "zecimal", latime: 8 },
        { titlu: "Nivel", cheie: "nivel", tip: "zecimal", latime: 8 },
        { titlu: "Preț de intrare / UM (lei)", cheie: "pret", tip: "zecimal", latime: 16 },
        { titlu: "Valoare (lei)", cheie: "valoare", tip: "bani", latime: 16 },
        { titlu: "De unde e prețul", cheie: "sursa_pret", tip: "text", latime: 18 },
      ],
      randuri,
    };

    // Totalurile pe categorii, ca pe pagină. Stau pe foaia lor: un rând de
    // total între rânduri ar fi stricat sortarea și filtrul din Excel.
    const peCategorii = {
      nume: "Pe categorii",
      coloane: [
        { titlu: "Categorie", cheie: "c", tip: "text", latime: 24 },
        { titlu: "Paleți", cheie: "paleti", tip: "numar", latime: 10 },
        { titlu: "Locuri ocupate", cheie: "locuri", tip: "numar", latime: 14 },
        { titlu: "Valoare (lei)", cheie: "valoare", tip: "bani", latime: 18 },
        { titlu: "Paleți fără preț", cheie: "fara", tip: "numar", latime: 16 },
      ],
      randuri: d.ordine
        .filter((c) => d.grupe.get(c).length)
        .map((c) => {
          const l = d.grupe.get(c);
          return {
            c,
            paleti: l.length,
            locuri: l.reduce((s, r) => s + r.adrese.length, 0),
            valoare: l.reduce((s, r) => s + r.valoare, 0),
            fara: l.filter((r) => r.faraPret).length,
          };
        })
        .concat([{ c: "TOTAL", paleti: d.vizibile.length, locuri: d.locuriOcupate, valoare: d.valoareTotala, fara: d.faraPret }]),
    };

    // Ce filtru era pus și când. Peste o lună nimeni nu mai știe dacă
    // fișierul de pe disc e tot depozitul sau doar ce s-a găsit la „R3".
    const ora = new Date().toLocaleString("ro-RO", { timeZone: "Europe/Bucharest" });
    const cum = {
      nume: "Cum a fost scos",
      coloane: [
        { titlu: "Ce", cheie: "ce", tip: "text", latime: 30 },
        { titlu: "Valoare", cheie: "val", tip: "text", latime: 70 },
      ],
      randuri: [
        { ce: "Scos din", val: "ERP Cash Machine, Depozit · CT-Park · Stoc la zi" },
        { ce: "Data și ora (România)", val: ora },
        { ce: "Scos de", val: ctx.user.nume || ctx.user.email || "administrator" },
        { ce: "Căutare", val: d.cauta || "(fără — tot stocul)" },
        { ce: "Paleți în fișier", val: String(d.vizibile.length) + (d.cauta ? " din " + d.randuriStoc.length + " în depozit" : "") },
        { ce: "Valoare la preț de intrare", val: lei(d.valoareTotala) },
        { ce: "Paleți fără preț", val: String(d.faraPret) + " (valoarea lor nu intră în sumă)" },
        { ce: "Furnizor „(dedus din facturi)\"", val: "nu e scris pe palet; e luat din ultima factură de achiziție a produsului" },
      ],
    };

    const buf = XLS.carte([foaie, peCategorii, cum]);
    const zi = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
    send(ctx.res, 200, buf, XLS.antete(`stoc-la-zi-ct-park-${zi}`, buf.length));
  });

  // ---- Fața unui rând ----------------------------------------------------
  router.get("/stocuri/ct-park/rand/:id", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/stocuri/ct-park", body: "<p>Rândul nu există.</p>" }));
    const locuri = await locuriRand(r.id);
    const plan = await planRand(r);
    const niveluri = plan.niveluri;
    const peCamp = plan.peCamp;
    const etCamp = eticheteCampuri(peCamp, nr(r.campuri));
    const culoriMarfa = await culoriDepozit();
    const cuFL = [...etCamp.values()].some((v) => v === "F" || v === "L");

    // Cheia „nivel|camp|pozitie" ca să pot desena grila fără să caut în listă.
    const h = new Map();
    for (const l of locuri) h.set(`${l.nivel}|${l.camp}|${l.pozitie}`, l);

    const paletiRand = new Map();
    for (const l of locuri) if (l.palet_id) paletiRand.set(Number(l.palet_id), l);

    const ocupate = locuri.filter((l) => l.palet_id).length;
    const latimeCamp = nr(r.latime_loc) * nr(r.locuri_pe_camp);
    const infoPaleti = await infoPaletiPentruHarta([...paletiRand.keys()]);

    const grila = desenRand(r, plan, locuri, etCamp, culoriMarfa, { alegere: true });

    const body = `
      ${subtabs("/stocuri/ct-park", ctx.user)}
      <div class="toolbar">
        <a class="btn secondary" href="/stocuri/ct-park">← Harta depozitului</a>
        <a class="btn" href="/stocuri/ct-park/intrare?rand=${r.id}">+ Intrare marfă în rândul ăsta</a>
      </div>
      ${mesaje(ctx.query)}
      <h1 style="margin:6px 0 2px">Rândul ${r.numar} ${pastila(r.eticheta)}</h1>
      <p style="margin:0 0 6px;color:var(--text-muted);font-size:13px">
        ${
          plan.uniform
            ? `${r.campuri} câmpuri × ${niveluri.length} niveluri = <strong>${locuri.length} locuri</strong>`
            : `${r.campuri} câmpuri, <strong>${locuri.length} locuri</strong> — rândul nu e la fel peste tot:
               ${rezumatSectoare(plan, nr(r.campuri), etCamp)}`
        }, din care
        <strong>${ocupate} ocupate</strong>. Înălțimea rândului: <strong>${(inaltimeRand(niveluri) / 1000).toFixed(2)} m</strong>
        la cel mai înalt punct.
        Un loc de palet: ${nr(r.latime_loc)} × ${nr(r.adancime_loc)} mm, un câmp are ${(latimeCamp / 1000).toFixed(2)} m deschidere.
        ${niveluri.some((n) => n.propriu) ? "Nivelurile nu sunt toate la fel — vezi cotele din stânga desenului." : ""}
      </p>
      <div class="ct-niv-butoane" style="margin-bottom:10px">
        ${butoaneNivel(r, "rand")}
        <span style="font-size:12px;color:var(--text-muted)">niveluri — adaugă unul deasupra sau scoate-l pe cel de sus</span>
        <a class="btn small secondary" href="/stocuri/ct-park/configurare/${r.id}">Înălțimi și paleți pe nivel</a>
        <button class="btn small" type="button" id="buton-editez">Editez raftul</button>
        <button class="btn small secondary" type="button" id="buton-mut">Mut marfă</button>
      </div>
      <div id="panou-mutare" hidden style="margin:0 0 10px;padding:10px 12px;border:1px solid #c07018;border-radius:8px;background:rgba(192,112,24,.06)">
        <div style="font-size:13px"><strong>Muți marfă.</strong>
          <span id="mut-pas">Click pe paletul pe care vrei să-l muți.</span></div>
      </div>
      <div id="panou-editare" hidden style="margin:0 0 10px;padding:10px 12px;border:1px solid var(--accent,#2f6fde);border-radius:8px;background:rgba(47,111,222,.05)">
        <div style="font-size:13px;margin-bottom:6px">
          <strong>Editezi raftul.</strong> Sub fiecare câmp ai câte niveluri și câți paleți are —
          apeși − sau + și <strong>se salvează pe loc</strong>. Click pe un loc îl scoate din uz
          (sau îl repune). Bifează numerele câmpurilor ca să schimbi mai multe deodată.
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px">
          <button class="btn small secondary" type="button" data-rand-camp="adauga">+ încă un câmp</button>
          <button class="btn small secondary" type="button" data-rand-camp="scoate">− ultimul câmp</button>
          <span id="editare-stare" style="color:var(--text-muted)"></span>
        </div>
        <div id="editare-interval" hidden style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:13px">
          <span id="editare-interval-text"></span>
          <label style="margin-left:10px">niveluri <input class="ct-in" style="width:64px" type="number" min="1" max="${NIVEL_MAX}" id="interval-niveluri" placeholder="—"></label>
          <label style="margin-left:6px">paleți <input class="ct-in" style="width:64px" type="number" min="1" max="${PALETI_MAX}" id="interval-paleti" placeholder="—"></label>
          <button class="btn small" type="button" id="interval-aplica" style="margin-left:6px">Aplică</button>
          <a href="#" id="interval-renunt" style="margin-left:8px;font-size:12px">renunț</a>
        </div>
      </div>

      <form method="get" action="/stocuri/ct-park/intrare" id="forma-locuri">
        <input type="hidden" name="rand" value="${r.id}">
        ${/* Casutele se cheama „loc" si sunt mai multe. Adresa iese
             „loc=1&loc=2&loc=3", iar parserul de query al aplicatiei face
             Object.fromEntries(searchParams.entries()) — care pastreaza
             DOAR ULTIMA valoare. Adica din trei locuri alese ajungea unul,
             si ala citit sub alt nume. De-aia exista campul ascuns de mai
             jos: JS-ul lipeste id-urile cu virgula intr-o singura valoare,
             care trece intreaga prin parser. */ ""}
        <input type="hidden" name="locuri" id="locuri-lipite" value="">
        <div class="ct-fata">
          <div class="ct-grila">${grila}</div>
          ${/* Banda de comenzi pe câmp. Are aceeași structură ca un nivel —
               etichetă în stânga, câmpurile în dreapta — ca să se alinieze
               exact sub coloanele desenului, fără calcule de pixeli. */ ""}
          <div class="ct-nivel ct-banda-editare" hidden>
            <div class="ct-nivel-eticheta"><span style="font-size:11px">pe câmp</span></div>
            <div class="ct-nivel-campuri">
              ${Array.from({ length: nr(r.campuri) }, (_, i) => i + 1)
                .map(
                  (camp) => `<div class="ct-camp ct-camp-editare">
                    <label class="ct-camp-bifa"><input type="checkbox" class="bifa-camp" value="${camp}"> ${etCamp.get(camp) || camp}</label>
                    <div class="ct-camp-rand"><button type="button" class="ct-mic" data-camp="${camp}" data-ce="niveluri" data-pas="-1">−</button>
                      <span class="ct-camp-cifra" data-camp="${camp}" data-ce="niveluri">${peCamp.get(camp) || 0}</span>
                      <button type="button" class="ct-mic" data-camp="${camp}" data-ce="niveluri" data-pas="1">+</button>
                      <span class="ct-camp-um">niv</span></div>
                    <div class="ct-camp-rand"><button type="button" class="ct-mic" data-camp="${camp}" data-ce="paleti" data-pas="-1">−</button>
                      <span class="ct-camp-cifra" data-camp="${camp}" data-ce="paleti">${plan.locuriLa(camp, 1)}</span>
                      <button type="button" class="ct-mic" data-camp="${camp}" data-ce="paleti" data-pas="1">+</button>
                      <span class="ct-camp-um">pal</span></div>
                  </div>`
                )
                .join("")}
            </div>
          </div>
          <div class="ct-podea">pardoseală</div>
        </div>
        <div class="bara-selectie" id="bara-locuri" hidden>
          <span id="bara-locuri-text"></span>
          <button class="btn small" type="submit" style="margin-left:8px">Pune marfă pe locurile astea</button>
          <a href="#" id="bara-locuri-renunt" style="margin-left:10px;font-size:12px">renunț</a>
        </div>
      </form>
      ${/* Bara mutării. Stă în afara formularului de intrare fiindcă duce în
           altă parte — altfel ar fi două butoane de trimis în aceeași formă,
           iar Enter ar apăsa pe cel greșit. */ ""}
      <form method="post" action="/stocuri/ct-park/muta" id="forma-mutare">
        <input type="hidden" name="palet" id="mut-palet" value="">
        <input type="hidden" name="locuri" id="mut-locuri" value="">
        <div class="bara-selectie" id="bara-mutare" hidden>
          <span id="bara-mutare-text"></span>
          <button class="btn small" type="submit" style="margin-left:8px">Mută aici</button>
          <a href="#" id="bara-mutare-renunt" style="margin-left:10px;font-size:12px">renunț</a>
        </div>
      </form>
      <script>
        (function () {
          var f = document.getElementById("forma-locuri");
          var bara = document.getElementById("bara-locuri");
          var txt = document.getElementById("bara-locuri-text");
          function alese() {
            return Array.prototype.filter.call(f.querySelectorAll('input[name="loc"]'), function (b) { return b.checked; });
          }
          var lipite_camp = document.getElementById("locuri-lipite");
          f.addEventListener("change", function () {
            // Cand se muta marfa, aceleasi casute inseamna altceva: tinta
            // mutarii, nu locul unei marfi noi. Bara de aici trebuie sa taca,
            // altfel ar aparea doua bare care spun lucruri diferite.
            if (document.body.classList.contains("ct-mut")) return;
            var a = alese();
            // Valoarea care chiar ajunge la server.
            lipite_camp.value = a.map(function (b) { return b.value; }).join(",");
            bara.hidden = a.length === 0;
            if (!a.length) return;
            var adrese = a.map(function (b) { return b.dataset.adresa; });
            // Spune pe loc daca sunt lipite sau nu: un palet lat are nevoie
            // de pozitii vecine in acelasi camp si nivel, iar omul trebuie sa
            // afle asta cand da click, nu la pasul urmator.
            var lipite = true;
            if (a.length > 1) {
              var n = a[0].dataset.nivel, c = a[0].dataset.camp;
              var poz = a.map(function (b) { return Number(b.dataset.pozitie); }).sort(function (x, y) { return x - y; });
              lipite = a.every(function (b) { return b.dataset.nivel === n && b.dataset.camp === c; });
              for (var i = 1; lipite && i < poz.length; i++) if (poz[i] !== poz[i - 1] + 1) lipite = false;
            }
            txt.innerHTML = a.length === 1
              ? "Locul <strong>" + adrese[0] + "</strong>"
              : a.length + " locuri: <strong>" + adrese.join(", ") + "</strong>" +
                (lipite
                  ? ' <span class="badge verde" style="font-size:10px">lipite — un palet lat</span>'
                  : ' <span class="badge galben" style="font-size:10px">nu sunt lipite — ies paleți separați</span>');
          });
          document.getElementById("bara-locuri-renunt").addEventListener("click", function (ev) {
            ev.preventDefault();
            alese().forEach(function (b) { b.checked = false; });
            lipite_camp.value = "";
            bara.hidden = true;
          });
        })();

        // ---- Modul de editare: schimbi raftul cu degetul, se salveaza singur
        //
        // Doua moduri pe aceeasi pagina. In mod normal un click pe un loc il
        // ALEGE pentru marfa; in mod editare, acelasi click il SCOATE DIN
        // USO sau il repune. De-aia, cand se intra in editare, selectia de
        // marfa se goleste si bara ei se ascunde: daca ar ramane amandoua
        // active, un click ar face doua lucruri deodata si n-ai sti care.
        (function () {
          var RAND = ${r.id};
          var buton = document.getElementById("buton-editez");
          var panou = document.getElementById("panou-editare");
          var banda = document.querySelector(".ct-banda-editare");
          var stare = document.getElementById("editare-stare");
          var barăMarfa = document.getElementById("bara-locuri");
          var intervalPanou = document.getElementById("editare-interval");
          var intervalText = document.getElementById("editare-interval-text");
          var editez = false;
          var ocupat = false;

          function spune(text, rau) {
            stare.textContent = text || "";
            stare.style.color = rau ? "var(--danger)" : "var(--text-muted)";
          }

          // Orice schimbare rescrie locurile in baza, deci pagina trebuie sa
          // se reciteasca — altfel desenul ar ramane cel vechi si urmatorul
          // click ar porni de la cifre gresite. Mesajul se duce mai departe
          // prin adresa, ca sa se vada dupa reincarcare.
          async function trimite(date, text) {
            if (ocupat) return;
            ocupat = true;
            spune(text || "salvez…");
            try {
              var r = await fetch("/stocuri/ct-park/rand/" + RAND + "/editeaza", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams(date).toString(),
              });
              var j = await r.json();
              if (!j.ok) { spune(j.mesaj || "N-a mers.", true); ocupat = false; return; }
              var u = new URL(location.href);
              u.searchParams.set("ok", j.mesaj);
              u.hash = "editez";
              location.href = u.toString();
            } catch (e) {
              spune("N-am putut salva: " + e.message, true);
              ocupat = false;
            }
          }

          function porneste(pornit) {
            editez = pornit;
            panou.hidden = !pornit;
            if (banda) banda.hidden = !pornit;
            document.body.classList.toggle("ct-editez", pornit);
            buton.textContent = pornit ? "Gata, am terminat" : "Editez raftul";
            if (pornit) {
              // Golim selectia de marfa, ca sa nu se amestece cele doua moduri.
              Array.prototype.forEach.call(document.querySelectorAll('input[name="loc"]'), function (b) { b.checked = false; });
              document.getElementById("locuri-lipite").value = "";
              if (barăMarfa) barăMarfa.hidden = true;
            }
          }
          buton.addEventListener("click", function () { porneste(!editez); });
          // Dupa o salvare pagina se reincarca; o aducem inapoi in editare.
          if (location.hash === "#editez") porneste(true);

          // − si + pe un camp.
          document.addEventListener("click", function (ev) {
            var b = ev.target.closest && ev.target.closest(".ct-mic");
            if (!b || !editez) return;
            ev.preventDefault();
            var camp = b.dataset.camp, ce = b.dataset.ce, pas = Number(b.dataset.pas);
            var cifra = document.querySelector('.ct-camp-cifra[data-camp="' + camp + '"][data-ce="' + ce + '"]');
            var acum = Number(cifra.textContent) || 1;
            var nou = acum + pas;
            if (nou < 1) return spune(ce === "paleti" ? "Un câmp are cel puțin un palet." : "Un câmp are cel puțin un nivel.", true);
            var date = { ce: "camp", camp: camp };
            date[ce] = nou;
            trimite(date, "câmpul " + camp + ": " + nou + " " + (ce === "paleti" ? "paleți" : "niveluri") + "…");
          });

          // Click pe un loc, in editare: scoate din uz / repune in uz.
          document.addEventListener("click", function (ev) {
            if (!editez) return;
            var l = ev.target.closest && ev.target.closest(".ct-loc[data-loc]");
            if (!l) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (l.dataset.ocupat) return spune("Pe " + (l.dataset.adresa || "locul ăsta") + " stă marfă. Scoate-o întâi.", true);
            trimite({ ce: "loc", loc: l.dataset.loc }, (l.dataset.blocat ? "repun " : "scot ") + (l.dataset.adresa || "") + "…");
          }, true);

          // + / − un camp la capatul randului.
          Array.prototype.forEach.call(document.querySelectorAll("[data-rand-camp]"), function (b) {
            b.addEventListener("click", function () { trimite({ ce: b.dataset.randCamp }); });
          });

          // Mai multe campuri deodata: bifezi numerele, scrii o cifra, aplici.
          function bifate() {
            return Array.prototype.filter.call(document.querySelectorAll(".bifa-camp"), function (b) { return b.checked; })
              .map(function (b) { return Number(b.value); }).sort(function (x, y) { return x - y; });
          }
          document.addEventListener("change", function (ev) {
            if (!ev.target.classList || !ev.target.classList.contains("bifa-camp")) return;
            var a = bifate();
            intervalPanou.hidden = a.length === 0;
            if (!a.length) return;
            // Daca sunt vecine le spunem ca interval, altfel le insiram: tot
            // la fel se trimit, dar omul vede ce a bifat.
            var vecine = a.every(function (v, i) { return i === 0 || v === a[i - 1] + 1; });
            intervalText.innerHTML = vecine && a.length > 1
              ? "Câmpurile <strong>" + a[0] + "–" + a[a.length - 1] + "</strong>:"
              : "Câmpurile <strong>" + a.join(", ") + "</strong>:";
          });
          document.getElementById("interval-aplica").addEventListener("click", function () {
            var a = bifate();
            if (!a.length) return;
            var niv = document.getElementById("interval-niveluri").value;
            var pal = document.getElementById("interval-paleti").value;
            if (!niv && !pal) return spune("Scrie câte niveluri, câți paleți, sau amândouă.", true);
            var vecine = a.every(function (v, i) { return i === 0 || v === a[i - 1] + 1; });
            if (!vecine) return spune("Deocamdată doar câmpuri lipite. Ai bifat " + a.join(", ") + ".", true);
            var date = { ce: "interval", de_la: a[0], pana_la: a[a.length - 1] };
            if (niv) date.niveluri = niv;
            if (pal) date.paleti = pal;
            trimite(date, "câmpurile " + a[0] + "–" + a[a.length - 1] + "…");
          });
          document.getElementById("interval-renunt").addEventListener("click", function (ev) {
            ev.preventDefault();
            Array.prototype.forEach.call(document.querySelectorAll(".bifa-camp"), function (b) { b.checked = false; });
            intervalPanou.hidden = true;
          });
        })();

        // ---- Al treilea mod: mut marfa de pe un loc pe altul ---------------
        //
        // Doi pasi, exact cum i-a cerut Vali: „alegi pe harta marfa si apoi
        // alegi unde sa o muti si validezi".
        //
        // Pasul 1 e un click pe un palet. Casuta ocupata e un LINK catre
        // pagina paletului, deci clickul trebuie oprit — altfel pleaca pagina
        // de sub tine fix cand voiai s-o muti.
        //
        // Pasul 2 foloseste aceleasi casute de locuri libere ca intrarea de
        // marfa, dar bara de jos e alta si duce in alta parte. Numaratoarea
        // se face aici, ca sa spuna „mai alege doua" cat timp alegi, nu dupa
        // ce apesi. Verificarea adevarata e tot pe server (lib/ct-mutare.js)
        // — asta de aici e doar ca sa nu te lase sa gresesti degeaba.
        (function () {
          var buton = document.getElementById("buton-mut");
          var panou = document.getElementById("panou-mutare");
          var pas = document.getElementById("mut-pas");
          var bara = document.getElementById("bara-mutare");
          var txt = document.getElementById("bara-mutare-text");
          var campPalet = document.getElementById("mut-palet");
          var campLocuri = document.getElementById("mut-locuri");
          var baraMarfa = document.getElementById("bara-locuri");
          var butonEdit = document.getElementById("buton-editez");
          var mut = false;
          var sursa = null; // { palet, locuri, marfa, adresa }

          function goleste() {
            Array.prototype.forEach.call(document.querySelectorAll('input[name="loc"]'), function (b) { b.checked = false; });
            document.getElementById("locuri-lipite").value = "";
            if (baraMarfa) baraMarfa.hidden = true;
          }
          function arata() {
            if (!sursa) {
              pas.textContent = "Click pe paletul pe care vrei să-l muți.";
              bara.hidden = true;
              return;
            }
            var alese = Array.prototype.filter.call(document.querySelectorAll('input[name="loc"]'), function (b) { return b.checked; });
            pas.innerHTML = "Muți <strong>" + sursa.marfa + "</strong> de pe <code>" + sursa.adresa + "</code>" +
              " — ține <strong>" + sursa.locuri + "</strong> " + (sursa.locuri === 1 ? "loc" : "locuri") +
              ". Acum click pe locurile libere unde s-o duci.";
            campPalet.value = sursa.palet;
            campLocuri.value = alese.map(function (b) { return b.value; }).join(",");
            if (!alese.length) { bara.hidden = true; return; }
            bara.hidden = false;
            var adrese = alese.map(function (b) { return b.dataset.adresa; });
            if (alese.length !== sursa.locuri) {
              // Mesajul spune cat mai trebuie, nu doar ca nu merge.
              var dif = sursa.locuri - alese.length;
              txt.innerHTML = adrese.join(", ") + " — <strong>" +
                (dif > 0 ? "mai alege " + dif : "lasă " + (-dif) + " deoparte") + "</strong>";
              return;
            }
            // Lipite? Aceeasi regula ca la server: acelasi camp, acelasi
            // nivel, pozitii una dupa alta.
            var n = alese[0].dataset.nivel, c = alese[0].dataset.camp;
            var poz = alese.map(function (b) { return Number(b.dataset.pozitie); }).sort(function (x, y) { return x - y; });
            var lipite = alese.every(function (b) { return b.dataset.nivel === n && b.dataset.camp === c; });
            for (var i = 1; lipite && i < poz.length; i++) if (poz[i] !== poz[i - 1] + 1) lipite = false;
            txt.innerHTML = adrese.join(", ") + (lipite || alese.length === 1
              ? ' <span class="badge verde" style="font-size:10px">încape</span>'
              : ' <span class="badge galben" style="font-size:10px">nu sunt lipite — nu încape un palet lat</span>');
          }

          function porneste(pornit) {
            mut = pornit;
            panou.hidden = !pornit;
            document.body.classList.toggle("ct-mut", pornit);
            buton.textContent = pornit ? "Gata, nu mai mut" : "Mut marfă";
            sursa = null;
            goleste();
            arata();
            // Editarea si mutarea nu pot fi pornite deodata: ambele schimba
            // ce face un click pe un loc.
            if (pornit && butonEdit && document.body.classList.contains("ct-editez")) butonEdit.click();
          }
          buton.addEventListener("click", function () { porneste(!mut); });

          // Pasul 1: paletul.
          document.addEventListener("click", function (ev) {
            if (!mut) return;
            var o = ev.target.closest && ev.target.closest(".ct-loc[data-palet]");
            if (!o) return;
            ev.preventDefault();
            ev.stopPropagation();
            sursa = {
              palet: o.dataset.palet,
              locuri: Number(o.dataset.paletLocuri) || 1,
              marfa: o.dataset.marfa || "marfa",
              adresa: o.dataset.adresa || "",
            };
            goleste();
            arata();
          }, true);

          // Pasul 2: locurile libere, prin aceleasi casute.
          document.addEventListener("change", function (ev) {
            if (!mut || !sursa) return;
            if (ev.target.name !== "loc") return;
            arata();
          });

          document.getElementById("bara-mutare-renunt").addEventListener("click", function (ev) {
            ev.preventDefault();
            sursa = null;
            goleste();
            arata();
          });
        })();
      </script>

      <p class="ct-legenda2">
        <span style="color:var(--text-muted)">Click pe un loc <strong>liber</strong> ca să pui marfă acolo (poți alege mai multe) · click pe unul <strong>ocupat</strong> ca să vezi ce e pe el, să adaugi sau să scoți marfă.</span>
        ${
          cuFL
            ? `<span style="color:var(--text-muted)"><strong>F</strong> și <strong>L</strong> sunt intervalele în plus de la bază, primul și ultimul;
                celelalte sunt numerotate de la 1, la fel pe toate nivelurile. Adresele locurilor rămân cele de până acum (ex. ${esc(adresaLoc(r.numar, 2, 1, 1))}).</span>`
            : ""
        }
      </p>

      <h2>Zone pe categorii</h2>
      <p style="font-size:12px;color:var(--text-muted);margin-top:-6px;max-width:760px">
        Categoria se pune pe zona de trei paleți dintr-un câmp, nu pe locul singur — aia e unitatea pe care o
        rezervi unei categorii de marfă. Lasă gol ca să eliberezi zona.
      </p>
      <form class="form" method="post" action="/stocuri/ct-park/rand/${r.id}/zone" style="max-width:900px">
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px">
          ${niveluri
            .map((n) => n.nivel)
            .reverse()
            .flatMap((nivel) =>
              Array.from({ length: nr(r.campuri) }, (_, j) => {
                const camp = j + 1;
                const z = h.get(`${nivel}|${camp}|1`);
                const val = z ? z.categorie || "" : "";
                return `<label class="field" style="margin:0"><span style="font-size:12px">N${nivel} · câmp ${camp}</span>
                  <select name="z_${nivel}_${camp}">
                    <option value=""${val ? "" : " selected"}>—</option>
                    ${CATEGORII.map((c) => `<option value="${esc(c)}"${val === c ? " selected" : ""}>${esc(c)}</option>`).join("")}
                  </select></label>`;
              })
            )
            .join("")}
        </div>
        <div class="form-actions"><button class="btn" type="submit">Salvează zonele</button></div>
      </form>

      <style>
        ${STIL_HARTA}
        .ct-legenda2 { display:flex; gap:16px; flex-wrap:wrap; align-items:center; font-size:12px; margin:10px 0 18px; }
        .ct-legenda2 i { display:inline-block; width:12px; height:12px; border-radius:2px; margin-right:6px; vertical-align:-1px; }

        /* Banda de comenzi pe câmp. Are aceeași structură ca un nivel, deci
           se aliniază singură sub coloanele desenului. */
        .ct-banda-editare { margin-top:8px; padding-top:8px; border-top:1px dashed var(--border); }
        .ct-camp-editare { display:flex; flex-direction:column; align-items:center; gap:2px; font-size:11px; }
        .ct-camp-bifa { display:flex; align-items:center; gap:3px; font-weight:600; cursor:pointer; }
        .ct-camp-rand { display:flex; align-items:center; gap:2px; }
        .ct-camp-cifra { min-width:14px; text-align:center; font-weight:600; }
        .ct-camp-um { color:var(--text-muted); font-size:10px; }
        .ct-mic { width:18px; height:18px; line-height:1; padding:0; border:1px solid var(--border);
                  background:#fff; border-radius:3px; cursor:pointer; font-size:12px; }
        .ct-mic:hover { border-color:var(--accent,#2f6fde); color:var(--accent,#2f6fde); }

        /* În editare, un click pe un loc nu-l mai alege pentru marfă: îl
           scoate din uz. Cursorul trebuie să spună asta înainte de click. */
        body.ct-editez .ct-loc.alegibil { cursor:not-allowed; }
        body.ct-editez .ct-loc[data-loc]:hover { outline:2px solid var(--danger,#c0392b); }
        body.ct-editez .ct-loc.blocat[data-loc]:hover { outline-color:var(--accent,#2f6fde); }

        /* În mutare, paletul se alege cu un click, deci casetele ocupate
           trebuie să arate că sunt de apăsat, nu de citit. */
        body.ct-mut .ct-loc[data-palet] { cursor:grab; }
        body.ct-mut .ct-loc[data-palet]:hover { outline:2px solid #c07018; }


      </style>
      ${fisaPaletilor(infoPaleti)}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `CT-Park · rândul ${r.numar}`, active: "/stocuri/ct-park", body }));
  });

  // ---- Tot depozitul: toate rândurile, desenate unul sub altul ---------------
  // Vali, 30.10.2026: „fă un alt submeniu, tot depozitul cu totul detaliat, așa
  // cum vezi fiecare rând — fără zone pe categorii sub —, dar toate rândurile
  // vizuale una sub alta". Același desen ca pe pagina rândului (desenRand),
  // aceleași culori și aceeași fișă la mouseover. Click pe palet → pagina lui
  // (adaugi, scoți, extinzi); click pe un loc liber → intrare de marfă acolo.
  router.get("/stocuri/ct-park/tot", async (ctx) => {
    const randuri = await db.prepare("SELECT * FROM ct_randuri WHERE activ = 1 ORDER BY numar").all();
    const culoriMarfa = await culoriDepozit();
    const paleti = new Set();
    let totalLocuri = 0;
    let totalOcupate = 0;
    const sectiuni = [];
    for (const r of randuri) {
      const locuri = await locuriRand(r.id);
      const plan = await planRand(r);
      const etCamp = eticheteCampuri(plan.peCamp, nr(r.campuri));
      const ocupate = locuri.filter((l) => l.palet_id).length;
      totalLocuri += locuri.length;
      totalOcupate += ocupate;
      for (const l of locuri) if (l.palet_id) paleti.add(Number(l.palet_id));
      sectiuni.push(`<section class="ct-tot-rand" id="rand-${r.id}">
          <h2><a href="/stocuri/ct-park/rand/${r.id}">Rândul ${esc(String(r.numar))}</a> ${pastila(r.eticheta)}
            <span class="mic">${locuri.length} locuri · ${ocupate} ocupate</span></h2>
          <div class="ct-fata">
            <div class="ct-grila">${desenRand(r, plan, locuri, etCamp, culoriMarfa, { alegere: false })}</div>
            <div class="ct-podea">pardoseală</div>
          </div>
        </section>`);
    }
    const infoPaleti = await infoPaletiPentruHarta([...paleti]);
    const body = `
      ${subtabs("/stocuri/ct-park/tot", ctx.user)}
      <h1 style="margin:6px 0 2px">Tot depozitul</h1>
      <p style="margin:0 0 12px;color:var(--text-muted);font-size:13px">
        ${randuri.length} ${randuri.length === 1 ? "rând" : "rânduri"} · ${totalLocuri} locuri, din care <strong>${totalOcupate} ocupate</strong> ·
        ${culoriMarfa.size} mărfuri. Click pe un palet ca să-l vezi, să adaugi sau să scoți marfă; click pe un loc liber ca să pui marfă acolo.
      </p>
      ${sectiuni.join("") || '<p style="color:var(--text-muted)">Niciun rând configurat încă.</p>'}
      <style>
        ${STIL_HARTA}
        .ct-tot-rand { margin:0 0 18px; }
        .ct-tot-rand h2 { font-size:16px; margin:0 0 6px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
        .ct-tot-rand h2 .mic { font-weight:400; color:var(--text-muted); font-size:12px; }
        .ct-tot-rand h2 a { color:inherit; text-decoration:none; }
        .ct-tot-rand h2 a:hover { text-decoration:underline; }
        .ct-loc.liber { text-decoration:none; }
        a.ct-loc.liber:hover { outline:2px solid var(--primary); }
      </style>
      ${fisaPaletilor(infoPaleti)}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "CT-Park · tot depozitul", active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/rand/:id/zone", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park");
    // Până la VÂRFUL rândului, nu până la cifra lui. De când un sector poate
    // fi mai înalt decât rândul, bucla asta se oprea prea devreme: pe un
    // sector de 5 niveluri, zonele de pe 4 și 5 se desenau în formular dar
    // nu se salvau niciodată, fiindcă nu ajungea bucla la ele.
    const plan = await planRand(r);
    for (let nivel = 1; nivel <= plan.varf; nivel++) {
      for (let camp = 1; camp <= nr(r.campuri); camp++) {
        // Câmpurile mai scunde n-au raft aici; le sărim ca să nu scriem
        // peste nimic și să nu ștergem din greșeală ce e mai jos.
        if (nivel > (plan.peCamp.get(camp) || 0)) continue;
        const v = String(ctx.body[`z_${nivel}_${camp}`] || "").trim();
        await db
          .prepare("UPDATE ct_locuri SET categorie = ? WHERE rand_id = ? AND nivel = ? AND camp = ?")
          .run(CATEGORII.includes(v) ? v : null, r.id, nivel, camp);
      }
    }
    redirect(ctx.res, `/stocuri/ct-park/rand/${r.id}`);
  });

  // ---- Un palet ----------------------------------------------------------
  router.get("/stocuri/ct-park/palet/:id", async (ctx) => {
    const p = await db
      .prepare("SELECT p.*, pr.denumire AS produs, pr.cod AS produs_cod, pr.unitate_masura FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id WHERE p.id = ?")
      .get(ctx.params.id);
    if (!p) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/stocuri/ct-park", body: "<p>Paletul nu există.</p>" }));
    const locuri = await db
      .prepare(
        `SELECT l.*, r.numar AS rand_numar, r.id AS rand_id FROM ct_ocupari o
           JOIN ct_locuri l ON l.id = o.loc_id JOIN ct_randuri r ON r.id = l.rand_id
          WHERE o.palet_id = ? ORDER BY l.camp, l.pozitie`
      )
      .all(p.id);
    const iesire = await db
      .prepare("SELECT * FROM ct_iesiri WHERE palet_id = ? ORDER BY id DESC LIMIT 1")
      .get(p.id)
      .catch(() => null);

    // Adaugă / Scoate, sus, pentru că de-aia se dă click pe palet pe hartă
    // (Vali, 30.10.2026). Doar pe un palet din depozit.
    const linii = p.data_iesire ? [] : (await liniiPalet(p.id).catch(() => [])).filter((l) => nr(l.cantitate) > CPL.EPS);
    const comenzi = linii.length ? await comenziDeschise() : [];
    const campProductie = linii.length ? await require("../lib/loturi").campProductie(0, "field") : "";
    const q = ctx.query || {};
    const umLinie = (l) => esc(l.um || l.produs_um || "");
    const numeLinie = (l) =>
      `${esc(l.produs_text || "marfă")}${l.produs_cod ? `<br><span class="mic" style="color:var(--text-muted)">${esc(l.produs_cod)}</span>` : ""}`;
    const cantLinie = (l) => `${nr(l.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${umLinie(l)}`;
    const camp = (name, ph, extra) =>
      `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" placeholder="${esc(ph || "")}" ${extra || ""}>`;
    const formulare = !linii.length
      ? ""
      : `
      <div class="ct-pa-doua">
        <form method="post" action="/stocuri/ct-park/palet/${p.id}/adauga" class="ct-pa-card">
          <h2>+ Adaugă marfă pe palet</h2>
          <table class="ct-pa">
            <tr><th>Produs</th><th>Acum</th><th>Adaug</th><th>Preț (<span data-pv-um>lei</span>) / UM</th></tr>
            ${linii
              .map(
                (l) => `<tr><td>${numeLinie(l)}</td><td class="ct-pa-acum">${cantLinie(l)}</td>
                  <td>${camp("adauga_" + l.id, "0")}</td>
                  <td>${camp("pret_" + l.id, nr(l.pret_unitar) ? "același: " + nr(l.pret_unitar).toLocaleString("ro-RO", { maximumFractionDigits: 6 }) + " lei" : "scrie prețul", "data-pv-pret")}</td></tr>`
              )
              .join("")}
            <tr><td colspan="4" class="ct-pa-sub">Alt produs pe palet</td></tr>
            <tr><td><input name="nou_produs" type="text" autocomplete="off" placeholder="cod sau denumire"></td>
                <td><input name="nou_um" type="text" autocomplete="off" placeholder="UM" style="max-width:70px"></td>
                <td>${camp("nou_cantitate", "cât")}</td><td>${camp("nou_pret", "preț", "data-pv-pret")}</td></tr>
          </table>
          <div style="margin-top:8px">${PV.camp({}, { eticheta: "Prețurile scrise sunt în", compact: true })}</div>
          <label class="field" style="margin-top:8px">Observații<input name="observatii" type="text" autocomplete="off"></label>
          <button class="btn" type="submit">Adaugă pe palet</button>
          <p class="explic">Fără preț scris, marfa adăugată intră cu prețul de pe palet. Cu alt preț, paletul ia media ponderată.
            Unde paletul n-are preț, sau la „alt produs", prețul îl ia ERP-ul de pe produs; dacă nu-l știe, trebuie scris.
            „Alt produs" se caută după codul vostru, apoi după denumirea exactă; altfel rămâne scris liber.
            Prețul scris în euro sau dolari se trece în lei la cursul ales.</p>
        </form>

        <form method="post" action="/stocuri/ct-park/palet/${p.id}/scoate-partial" class="ct-pa-card">
          <h2>− Scoate marfă de pe palet</h2>
          <table class="ct-pa">
            <tr><th>Produs</th><th>Acum</th><th>Pleacă</th><th>Rămâne pe palet</th></tr>
            ${linii
              .map(
                (l) => `<tr><td>${numeLinie(l)}</td><td class="ct-pa-acum">${cantLinie(l)}</td>
                  <td>${camp("pleaca_" + l.id, "0", `data-are="${nr(l.cantitate)}" data-linie="${l.id}"`)}</td>
                  <td>${camp("ramane_" + l.id, "numărat", `data-ramane="${l.id}"`)}</td></tr>`
              )
              .join("")}
          </table>
          <div class="ct-pa-dest">
            <span>Unde se duce:</span>
            ${DESTINATII.map(([c, et]) => `<label><input type="radio" name="destinatie" value="${c}" required> ${esc(et)}</label>`).join("")}
          </div>
          <label class="field ct-pa-comanda" hidden>Comanda
            <select name="comanda_id"><option value="">— alege comanda —</option>
              ${comenzi.map((c) => `<option value="${c.id}">${esc(c.numar || "#" + c.id)} · ${esc(c.client || "")}</option>`).join("")}
            </select></label>
          ${campProductie}
          <div class="ct-pa-consum" hidden>
            <label class="field">Pentru ce s-a scos<input name="consum_motiv" type="text" maxlength="${CONSUM_MOTIV_MAX}" autocomplete="off" placeholder="ex. folie pentru înfoliat paleții din depozit"></label>
            <label class="field">Cine a cerut<input name="consum_solicitant" type="text" maxlength="${CONSUM_SOLICITANT_MAX}" autocomplete="off" placeholder="numele persoanei"></label>
          </div>
          <label class="field" style="margin-top:8px">Observații<input name="observatii" type="text" autocomplete="off"></label>
          <button class="btn" type="submit">Scoate de pe palet</button>
          <p class="explic">Scrii cât pleacă și cât rămâne pe palet, numărat: cele două trebuie să dea cât e în sistem.
            Dacă nu mai rămâne nimic, paletul iese din depozit și locul se eliberează; altfel stă pe loc.</p>
        </form>
      </div>
      ${PV.script(await PV.bnrAzi(require("./curs").laZiua))}
      <style>
        [hidden] { display:none !important; }
        .ct-pa-doua { display:grid; grid-template-columns:repeat(auto-fit, minmax(340px, 1fr)); gap:14px; margin:12px 0 16px; }
        .ct-pa-card { background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px 14px; }
        .ct-pa-card h2 { margin:0 0 8px; font-size:16px; }
        .ct-pa { width:100%; border-collapse:collapse; font-size:13px; }
        .ct-pa th { text-align:left; font-weight:600; color:var(--text-muted); font-size:12px; padding:3px 4px; }
        .ct-pa td { padding:3px 4px; vertical-align:middle; }
        .ct-pa input { width:100%; min-width:60px; box-sizing:border-box; }
        .ct-pa-acum { white-space:nowrap; }
        .ct-pa-sub { padding-top:10px !important; font-weight:600; font-size:12px; color:var(--text-muted); }
        .ct-pa-dest { display:flex; flex-wrap:wrap; gap:12px; align-items:center; margin:10px 0 4px; font-size:13px; }
        .ct-pa-dest label { display:flex; gap:4px; align-items:center; margin:0; }
      </style>
      <script>
      (function () {
        // „Rămâne" nu se completează singur — se numără. Doar arată, gri, cât
        // ar trebui să rămână după sistem, ca să se vadă repede o diferență.
        document.querySelectorAll("input[data-are]").forEach(function (el) {
          el.addEventListener("input", function () {
            var r = document.querySelector('input[data-ramane="' + el.dataset.linie + '"]');
            var v = parseFloat(String(el.value).replace(",", "."));
            if (!r) return;
            r.placeholder = isFinite(v) ? "în sistem: " + (Math.round((Number(el.dataset.are) - v) * 1000) / 1000).toLocaleString("ro-RO") : "numărat";
          });
        });
        var com = document.querySelector(".ct-pa-comanda");
        // La „Consum intern" apar, obligatorii, pentru ce s-a scos și cine a
        // cerut. Ascunse nu sunt obligatorii — altfel n-ar mai pleca formularul
        // la celelalte destinații.
        var cons = document.querySelector(".ct-pa-consum");
        function consum(e) {
          if (!cons) return;
          cons.hidden = !e;
          cons.querySelectorAll("input").forEach(function (i) { i.required = e; });
        }
        document.querySelectorAll('input[name="destinatie"]').forEach(function (el) {
          el.addEventListener("change", function () {
            if (com) com.hidden = el.value !== "comanda" || !el.checked;
            consum(el.value === "consum" && el.checked);
          });
        });
      })();
      </script>`;

    // Prețul de intrare: pus pe paletul care n-are, schimbat de administrator
    // pe cel care are (punePret). Pe fiecare produs de pe palet.
    const poatePret = !p.data_iesire && poateAccesa(ctx.user, "/stocuri/ct-park/intrare");
    const eAdmin = !!ctx.user && ctx.user.rol === "admin";
    const toateLiniile = p.data_iesire ? [] : await liniiPalet(p.id).catch(() => []);
    const liniiPret = linii.length ? linii : toateLiniile.slice(0, 1);
    const randPret = (nume, cat, pretAcum, sursa, camp, um) => `<tr><td>${nume}</td><td class="ct-pa-acum">${cat}</td>
        <td>${nr(pretAcum) > 0 ? `${nr(pretAcum).toLocaleString("ro-RO", { maximumFractionDigits: 6 })} lei / ${um || "UM"}<br><span class="mic" style="color:var(--text-muted)">${esc(sursa || "")}</span>` : '<span class="badge galben">fără preț</span>'}</td>
        <td>${nr(pretAcum) > 0 && !eAdmin ? "—" : `<input name="${camp}" type="text" inputmode="decimal" autocomplete="off" data-pv-pret placeholder="${nr(pretAcum) > 0 ? "preț nou" : "scrie prețul"}">`}</td></tr>`;
    const lipsaPret = liniiPret.length ? liniiPret.some((l) => !(nr(l.pret_unitar) > 0)) : !(nr(p.pret_unitar) > 0);
    const formularPret =
      poatePret && (lipsaPret || eAdmin)
        ? `<form method="post" action="/stocuri/ct-park/palet/${p.id}/pret" class="ct-pa-card" id="pret" style="margin:0 0 14px;max-width:760px">
             <h2>Prețul de intrare</h2>
             <table class="ct-pa">
               <tr><th>Produs</th><th>Pe palet</th><th>Preț acum</th><th>${lipsaPret ? "Preț" : "Preț nou"} (<span data-pv-um>lei</span> / UM)</th></tr>
               ${
                 liniiPret.length
                   ? liniiPret.map((l) => randPret(numeLinie(l), nr(l.cantitate) > CPL.EPS ? cantLinie(l) : "fără cantitate", l.pret_unitar, l.pret_sursa, "pret_" + l.id, umLinie(l))).join("")
                   : randPret(esc(p.produs || p.produs_text || "marfă"), "fără cantitate", p.pret_unitar, p.pret_sursa, "pret", esc(p.um || p.unitate_masura || ""))
               }
             </table>
             <div style="margin-top:8px;max-width:520px">${PV.camp({}, { eticheta: "Prețul e scris în" })}</div>
             <button class="btn" type="submit" style="margin-top:8px">Salvează prețul</button>
             <p class="explic">Din preț iese valoarea stocului și costul cu care pleacă marfa; un palet fără preț nu intră în niciuna.
               Un preț deja pus îl schimbă doar administratorul. Fiecare schimbare rămâne scrisă mai jos, cu cine a făcut-o.
               Prețul scris în euro sau dolari se trece în lei la cursul ales și rămâne așa.</p>
           </form>
           ${PV.script(await PV.bnrAzi(require("./curs").laZiua))}
           <style>
             .ct-pa-card { background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px 14px; }
             .ct-pa-card h2 { margin:0 0 8px; font-size:16px; }
             .ct-pa { width:100%; border-collapse:collapse; font-size:13px; }
             .ct-pa th { text-align:left; font-weight:600; color:var(--text-muted); font-size:12px; padding:3px 4px; }
             .ct-pa td { padding:3px 4px; vertical-align:middle; }
             .ct-pa input { width:100%; min-width:60px; box-sizing:border-box; }
             .ct-pa-acum { white-space:nowrap; }
           </style>`
        : "";
    // Corectarea mărfii: cantitatea scrisă greșit, unitatea ori denumirea
    // lipsă, alt produs (corecteazaMarfa). Pe fiecare produs de pe palet.
    const poateCorecta = !p.data_iesire && poateAccesa(ctx.user, "/stocuri/ct-park/intrare");
    const liniiCorect = linii.length ? linii : toateLiniile.slice(0, 1);
    const scriseInBaza = new Map();
    if (poateCorecta) {
      for (const r of await db.prepare("SELECT id, produs_id, produs_text FROM ct_palet_linii WHERE palet_id = ?").all(p.id).catch(() => [])) scriseInBaza.set(Number(r.id), r);
    }
    const faraNumeLinie = (l) => !areNume(scriseInBaza.get(Number(l.id)));
    // Marfa o schimbă administratorul; unde lipsește, o completează oricine.
    const liniiMarfa = liniiCorect.filter((l) => eAdmin || faraNumeLinie(l));
    const cautaProdus = String(q.produs_q || "").trim().slice(0, 80);
    const gasiteProdus =
      poateCorecta && liniiMarfa.length && cautaProdus
        ? await db
            .prepare(
              `SELECT id, cod, denumire, unitate_masura FROM produse
                WHERE COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL AND (denumire ILIKE ? OR cod ILIKE ?) ORDER BY denumire LIMIT 40`
            )
            .all(`%${cautaProdus}%`, `%${cautaProdus}%`)
            .catch(() => [])
        : [];
    const formularCorect =
      poateCorecta && liniiCorect.length
        ? `<div class="ct-pa-card" id="corecteaza" style="margin:0 0 14px;max-width:860px">
             <h2>Corectează marfa de pe palet</h2>
             ${
               // Căutarea în catalog e alt formular (reîncarcă fișa cu produsele
               // găsite). Căsuța ei stă jos, lângă marfă, legată de el prin
               // atributul form — un formular nu poate sta în alt formular.
               liniiMarfa.length ? `<form method="get" action="/stocuri/ct-park/palet/${p.id}#corecteaza" id="cauta-produs-palet"></form>` : ""
             }
             <form method="post" action="/stocuri/ct-park/palet/${p.id}/corecteaza">
               <table class="ct-pa">
                 <tr><th>Marfă</th><th>Cantitate acum</th><th>Cantitate corectă</th><th>UM</th></tr>
                 ${liniiCorect
                   .map(
                     (l) => `<tr><td>${faraNumeLinie(l) ? '<span class="badge galben">fără denumire</span>' : numeLinie(l)}</td>
                       <td class="ct-pa-acum">${nr(l.cantitate) > CPL.EPS ? cantLinie(l) : "fără cantitate"}</td>
                       <td>${camp("cant_" + l.id, "doar dacă e greșită")}</td>
                       <td>${
                         !String(l.produs_um || "").trim() && (eAdmin || !textUm(l))
                           ? `<input name="um_${l.id}" type="text" autocomplete="off" maxlength="12" placeholder="${esc(textUm(l) || "kg, buc…")}" style="max-width:96px">`
                           : umLinie(l)
                       }</td></tr>`
                   )
                   .join("")}
               </table>
               ${
                 liniiMarfa.length
                   ? `<div class="ct-pa-sub" style="margin-top:10px">${liniiMarfa.some(faraNumeLinie) ? "Ce marfă e pe palet" : "Altă marfă, dacă denumirea e greșită"}</div>
                      ${
                        liniiMarfa.length > 1
                          ? `<label class="field">La care produs de pe palet
                               <select name="produs_linie"><option value="">— alege —</option>${liniiMarfa
                                 .map((l) => `<option value="${l.id}">${faraNumeLinie(l) ? "marfa fără denumire" : esc(l.produs_text || "marfă")} · ${nr(l.cantitate) > CPL.EPS ? cantLinie(l) : "fără cantitate"}</option>`)
                                 .join("")}</select></label>`
                          : `<input type="hidden" name="produs_linie" value="${liniiMarfa[0].id}">`
                      }
                      <div class="ct-co-cauta">
                        <input type="search" name="produs_q" form="cauta-produs-palet" value="${esc(cautaProdus)}" placeholder="Caută produsul în catalog, după denumire sau cod…" autocomplete="off">
                        <button class="btn small secondary" type="submit" form="cauta-produs-palet">Caută în catalog</button>
                      </div>
                      ${
                        gasiteProdus.length
                          ? `<div class="ct-co-gasite">${gasiteProdus
                              .map(
                                (g) => `<label><input type="radio" name="produs_nou" value="${g.id}">
                                  <span>${esc(g.denumire)}<br><span class="mic" style="color:var(--text-muted)">${esc(g.cod || "fără cod")} · ${esc(g.unitate_masura || "")}</span></span></label>`
                              )
                              .join("")}</div>`
                          : cautaProdus
                            ? `<p class="explic">Niciun produs care să semene cu „${esc(cautaProdus)}”. Scrie denumirea mai jos.</p>`
                            : ""
                      }
                      <label class="field">${gasiteProdus.length ? "…sau scrisă de mână" : "Codul produsului, denumirea lui exactă din catalog sau o denumire scrisă liber"}
                        <input name="produs_text_nou" type="text" autocomplete="off" maxlength="200" placeholder="${gasiteProdus.length ? "" : "ex. Rigid1,9"}"></label>`
                   : ""
               }
               <label class="field" style="margin-top:8px">De ce (dacă vrei să rămână scris)<input name="motiv" type="text" autocomplete="off" maxlength="300" placeholder="ex. numărat din nou"></label>
               <button class="btn" type="submit">Salvează corectarea</button>
               <p class="explic">Pentru o cifră sau o denumire scrisă greșit. Marfa care a venit sau a plecat se trece cu „Adaugă” și „Scoate”, de mai sus.
                 Cantitatea o corectează oricine face intrări. Denumirea și unitatea de măsură le completează oricine acolo unde lipsesc;
                 odată scrise, le schimbă doar administratorul. Fiecare corectare rămâne scrisă mai jos, cu cine a făcut-o și când.</p>
             </form>
           </div>
           <style>
             .ct-pa-card { background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px 14px; }
             .ct-pa-card h2 { margin:0 0 8px; font-size:16px; }
             .ct-pa { width:100%; border-collapse:collapse; font-size:13px; }
             .ct-pa th { text-align:left; font-weight:600; color:var(--text-muted); font-size:12px; padding:3px 4px; }
             .ct-pa td { padding:3px 4px; vertical-align:middle; }
             .ct-pa input { width:100%; min-width:60px; box-sizing:border-box; }
             .ct-pa-acum { white-space:nowrap; }
             .ct-pa-sub { font-weight:600; font-size:12px; color:var(--text-muted); }
             .ct-co-cauta { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:6px 0; }
             .ct-co-cauta input { flex:1 1 260px; min-width:0; }
             .ct-co-gasite { display:grid; grid-template-columns:repeat(auto-fill, minmax(250px, 1fr)); gap:6px; max-height:240px; overflow:auto;
               border:1px solid var(--border); border-radius:6px; padding:8px; margin:6px 0; }
             .ct-co-gasite label { display:flex; gap:8px; align-items:flex-start; margin:0; font-size:13px; }
           </style>`
        : "";
    const istoricCorect = await db
      .prepare(
        `SELECT h.camp, h.vechi, h.nou, h.motiv, h.creat_de, h.creat_la, COALESCE(NULLIF(pl.produs_text, ''), pr.denumire) AS marfa
           FROM ct_palet_corectii h
           LEFT JOIN ct_palet_linii pl ON pl.id = h.palet_linie_id
           LEFT JOIN produse pr ON pr.id = pl.produs_id
          WHERE h.palet_id = ? ORDER BY h.id DESC LIMIT 60`
      )
      .all(p.id)
      .catch(() => []);
    const ceCorectare = (h) =>
      h.camp === "cantitate"
        ? `cantitatea ${esc(h.vechi || "—")} → <strong>${esc(h.nou || "—")}</strong>`
        : h.camp === "um"
          ? `unitatea de măsură ${esc(h.vechi || "nescrisă")} → <strong>${esc(h.nou || "—")}</strong>`
          : `marfa ${h.vechi ? "„" + esc(h.vechi) + "”" : "fără denumire"} → <strong>„${esc(h.nou || "—")}”</strong>`;
    const istoricPret = await db
      .prepare(
        `SELECT h.pret_vechi, h.pret_nou, h.sursa_veche, h.creat_de, h.creat_la, COALESCE(NULLIF(pl.produs_text, ''), pr.denumire) AS marfa
           FROM ct_palet_preturi h
           LEFT JOIN ct_palet_linii pl ON pl.id = h.palet_linie_id
           LEFT JOIN produse pr ON pr.id = pl.produs_id
          WHERE h.palet_id = ? ORDER BY h.id DESC LIMIT 40`
      )
      .all(p.id)
      .catch(() => []);

    const body = `
      ${subtabs("/stocuri/ct-park", ctx.user)}
      ${q.ok ? `<div class="flash">${esc(String(q.ok))}</div>` : ""}
      ${q.eroare ? `<div class="flash flash-rosu">${esc(String(q.eroare))}</div>` : ""}
      <div class="toolbar">
        <a class="btn secondary" href="${locuri.length ? `/stocuri/ct-park/rand/${locuri[0].rand_id}` : "/stocuri/ct-park"}">← Înapoi la rând</a>
        ${!p.data_iesire && locuri.length ? `<a class="btn" href="/stocuri/ct-park/muta?palet=${p.id}">Mut-l în alt loc</a>` : ""}
        <a class="btn secondary" href="/stocuri/ct-park/etichete?paleti=${p.id}" target="_blank">Tipărește eticheta</a>
      </div>
      ${
        // Câte locuri ține, schimbat pe loc: extinde la locul de lângă sau
        // eliberează-l, fără să scoți și să repui paletul (Vali, 30.10.2026).
        !p.data_iesire && locuri.length
          ? `<form method="post" action="/stocuri/ct-park/palet/${p.id}/latime" class="ct-pa-latime">
              <span>Ocupă</span>
              ${[1, 2, 3]
                .map(
                  (k) => `<button type="submit" name="cate" value="${k}" class="btn small${k === locuri.length ? "" : " secondary"}"${
                    k === locuri.length ? " disabled" : ""
                  }>${k} ${k === 1 ? "loc" : "locuri"}</button>`
                )
                .join("")}
              <select name="parte" aria-label="În ce parte">
                <option value="">unde e loc lângă</option>
                <option value="dreapta">partea din dreapta</option>
                <option value="stanga">partea din stânga</option>
              </select>
              <span class="mic" style="color:var(--text-muted)">acum: ${esc(locuri.map((l) => l.adresa).join(" + "))}</span>
            </form>
            <style>
              .ct-pa-latime { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:4px 0 6px; font-size:13px; }
              .ct-pa-latime select { width:auto; }
            </style>`
          : ""
      }
      ${
        // Marfa neconformă (lib/neconform.js): banda roșie, ori formularul de marcat.
        Number(p.neconform) === 1
          ? `<div class="flash" data-palet-neconform style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger);margin:10px 0"><strong>MARFĂ NECONFORMĂ.</strong> ${esc(p.neconform_motiv || "")}${p.neconform_poza ? ` · <a href="${esc(p.neconform_poza)}" target="_blank" rel="noopener">poza</a>` : ""}
               <div style="font-size:13px;margin-top:4px">Marcat de ${esc(p.neconform_de || "?")} pe ${esc(String(p.neconform_la || "").slice(0, 16))}. Nu poate ieși pe comandă sau în producție; se scoate ca retur din <a href="/depozit/neconforma">Depozit → Marfă neconformă</a>.</div></div>`
          : p.data_iesire
            ? ""
            : `<details class="ct-pa-card" data-palet-marcheaza-neconform style="margin:10px 0"><summary style="cursor:pointer">Marfa e neconformă?</summary>
                 <form method="post" action="/depozit/neconforma/marcheaza" enctype="multipart/form-data" style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;margin-top:8px">
                   <input type="hidden" name="palet_id" value="${p.id}"><input type="hidden" name="inapoi" value="palet">
                   <label class="field" style="flex:1;min-width:240px;margin:0">Ce are marfa (obligatoriu)<input name="motiv" type="text" required minlength="3" maxlength="400" autocomplete="off"></label>
                   <label class="field" style="margin:0">Poză (opțional)<input type="file" name="poza" accept="image/*" capture="environment"></label>
                   <button class="btn" type="submit" onclick="return confirm('Marchezi tot paletul ca neconform? Nu va mai putea ieși pe comandă sau în producție.')">Marchează neconform</button>
                 </form></details>`
      }
      ${formulare}
      ${formularPret}
      ${formularCorect}
      <div class="detail-box">
        <h1 style="margin-top:0">${esc(p.cod)} ${Number(p.contopit_in) ? '<span class="badge gri">pus pe alt palet</span>' : p.data_iesire ? '<span class="badge gri">scoasă</span>' : '<span class="badge verde">în depozit</span>'}</h1>
        ${
          Number(p.contopit_in)
            ? `<div class="flash" data-palet-contopit style="margin:8px 0">Marfa de pe acest palet a fost pusă pe <a href="/stocuri/ct-park/palet/${Number(p.contopit_in)}">paletul #${Number(p.contopit_in)}</a>${p.contopit_la ? " pe " + esc(String(p.contopit_la)) : ""}${p.contopit_de ? " de " + esc(p.contopit_de) : ""}. Nu e o ieșire din depozit: marfa e acolo.</div>`
            : ""
        }
        <div class="detail-grid">
          <div><div class="k">Marfă</div>${
            p.produs_id
              ? `<a href="/produse/${p.produs_id}">${esc(p.produs)}</a>`
              : String(p.produs_text || "").trim()
                ? esc(p.produs_text)
                : p.data_iesire
                  ? "—"
                  : `<span class="badge galben">fără denumire</span>${poateCorecta ? ' <a class="mic" href="#corecteaza">scrie-o</a>' : ""}`
          }</div>
          <div><div class="k">Cod produs</div>${esc(p.produs_cod || "—")}</div>
          <div><div class="k">Cantitate</div>${nr(p.cantitate) ? nr(p.cantitate).toLocaleString("ro-RO") + " " + esc(p.um || p.unitate_masura || "") : "—"}${
            poateCorecta ? ' <a class="mic" href="#corecteaza">corectează</a>' : ""
          }</div>
          <div><div class="k">Lot</div>${esc(p.lot || "—")}</div>
          <div><div class="k">Categorie</div>${pastila(p.categorie) || "—"}</div>
          <div><div class="k">Intrată la</div>${esc(p.data_intrare)}</div>
          <div><div class="k">Scoasă la</div>${esc(p.data_iesire || "—")}</div>
          <div><div class="k">Pusă de</div>${esc(p.creat_de || "—")}</div>
          <div><div class="k">Preț la intrare</div>${
            nr(p.pret_unitar)
              ? `${nr(p.pret_unitar).toLocaleString("ro-RO", { maximumFractionDigits: 6 })} lei / ${esc(p.um || p.unitate_masura || "UM")}<br><span style="color:var(--text-muted);font-size:11px">${esc(p.pret_sursa || "")}</span>`
              : p.data_iesire
                ? "—"
                : '<span class="badge galben">fără preț</span>'
          }</div>
          <div><div class="k">Valoarea paletului</div>${
            nr(p.pret_unitar) && nr(p.cantitate)
              ? `${(nr(p.cantitate) * nr(p.pret_unitar)).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei`
              : "—"
          }</div>
        </div>
        <p style="margin-top:12px"><strong>Adresa:</strong>
          ${locuri.map((l) => `<a href="/stocuri/ct-park/rand/${l.rand_id}" class="badge gri" style="text-decoration:none">${esc(l.adresa)}</a>`).join(" ")}
          ${locuri.length > 1 ? `<span style="color:var(--text-muted);font-size:12px"> — marfă lată, ține ${locuri.length} locuri</span>` : ""}
        </p>
        ${p.observatii ? `<p style="white-space:pre-wrap"><strong>Observații:</strong> ${esc(p.observatii)}</p>` : ""}
        ${
          istoricCorect.length
            ? `<div style="margin-top:10px" id="istoric-corectari"><strong>Corectări făcute pe palet</strong>
                 <ul style="margin:4px 0 0;padding-left:18px;font-size:13px">
                   ${istoricCorect
                     .map(
                       (h) => `<li>${esc(String(h.creat_la || "").slice(0, 16))} · ${esc(h.creat_de || "?")}${toateLiniile.length > 1 && h.marfa && h.camp !== "marfa" ? " · " + esc(h.marfa) : ""}:
                         ${ceCorectare(h)}${h.motiv ? ` <span style="color:var(--text-muted)">— ${esc(h.motiv)}</span>` : ""}</li>`
                     )
                     .join("")}
                 </ul></div>`
            : ""
        }
        ${
          istoricPret.length
            ? `<div style="margin-top:10px" id="istoric-pret"><strong>Istoricul prețului</strong>
                 <ul style="margin:4px 0 0;padding-left:18px;font-size:13px">
                   ${istoricPret
                     .map(
                       (h) => `<li>${esc(String(h.creat_la || "").slice(0, 16))} · ${esc(h.creat_de || "?")}${toateLiniile.length > 1 && h.marfa ? " · " + esc(h.marfa) : ""}:
                         ${nr(h.pret_vechi) > 0 ? `${esc(scriePret(h.pret_vechi))} → ` : "fără preț → "}<strong>${esc(scriePret(h.pret_nou))} lei</strong>${
                           nr(h.pret_vechi) > 0 && h.sursa_veche ? ` <span style="color:var(--text-muted)">(era: ${esc(h.sursa_veche)})</span>` : ""
                         }</li>`
                     )
                     .join("")}
                 </ul></div>`
            : ""
        }
        ${
          iesire
            ? `<p style="margin-top:10px"><strong>Ieșire:</strong> ${esc(String(iesire.data || "").slice(0, 10))} → ${esc(etichetaDestinatie(iesire.destinatie))}${
                iesire.comanda_numar ? " · " + esc(iesire.comanda_numar) + (iesire.client ? " · " + esc(iesire.client) : "") : ""
              }${
                nr(iesire.cost)
                  ? ` · cost ieșit <strong>${nr(iesire.cost).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei</strong> <span style="color:var(--text-muted);font-size:12px">(${esc(iesire.cost_temei || "")})</span>`
                  : ""
              }${
                iesire.consum_motiv || iesire.consum_solicitant
                  ? `<br><span style="font-size:13px">Pentru: ${esc(iesire.consum_motiv || "—")} · cerut de <strong>${esc(iesire.consum_solicitant || "—")}</strong>${iesire.creat_de ? ` · scos de ${esc(iesire.creat_de)}` : ""}</span>`
                  : ""
              }${iesire.peste_rand ? `<br><span style="color:var(--warn);font-size:12px">Peste rând: ${esc(iesire.peste_rand)}</span>` : ""}</p>`
            : ""
        }
      </div>
      ${
        p.data_iesire
          ? ""
          : // Scoaterea trece prin ecranul de ieșire, ca să se aleagă destinația.
            // Un buton care doar „scoate" ar lăsa marfa fără drum scris nicăieri.
            `<a class="btn secondary" href="/stocuri/ct-park/iesire?palet=${p.id}">Scoate paletul din depozit →</a>`
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: esc(p.cod), active: "/stocuri/ct-park", body }));
  });

  // ---- Adaugă marfă pe un palet din raft ----------------------------------
  // Vali, 30.10.2026: „să pot adăuga sau lua din ea când dau click pe ea".
  // Regula (cât, ce preț, media) e în CPL.validareAdaugare; aici doar se scrie.
  router.post("/stocuri/ct-park/palet/:id/adauga", async (ctx) => {
    const id = nr(ctx.params.id);
    const inapoi = (k, mesaj) => redirect(ctx.res, `/stocuri/ct-park/palet/${id}?${k}=${encodeURIComponent(mesaj)}`);
    const p = await db.prepare("SELECT * FROM ct_paleti WHERE id = ?").get(id);
    if (!p) return redirect(ctx.res, "/stocuri/ct-park");
    if (p.data_iesire) return inapoi("eroare", "Paletul a ieșit din depozit — pe el nu se mai adaugă.");
    const b = ctx.body || {};
    const linii = (await liniiPalet(id)).filter((l) => nr(l.cantitate) > CPL.EPS);
    // Prețurile scrise în valută (lib/pret-valuta.js) se trec în lei înainte de
    // socoteală: media ponderată și valoarea paletului sunt în lei. Ce nu e
    // număr rămâne cum e scris, ca regula de mai jos să-l refuze cu mesajul ei.
    const valuta = await valutaPretului(b);
    if (!valuta.ok) return inapoi("eroare", valuta.eroare);
    const noteValuta = [];
    const inLei = (text, nume) => {
      const n = CI.cifra(text);
      if (n === null || PV.eLei(valuta)) return text;
      if (n > 0) noteValuta.push(`${nume}: ${PV.nota(n, valuta)}`);
      return String(PV.inLei(n, valuta));
    };
    const scrise = {};
    for (const l of linii) scrise[l.id] = { cantitate: b["adauga_" + l.id], pret: inLei(b["pret_" + l.id], l.produs_text || "marfa") };
    const v = CPL.validareAdaugare(linii, scrise, { produs: b.nou_produs, cantitate: b.nou_cantitate, um: b.nou_um, pret: inLei(b.nou_pret, String(b.nou_produs || "").trim() || "alt produs") });
    if (v.eroare) return inapoi("eroare", v.eroare);
    // Și marfa adăugată intră cu preț (Vali, 11.11.2026). O linie fără preț
    // îl ia de pe produs, dacă ERP-ul îl știe; altfel se scrie acum.
    for (const a of v.actualizate) {
      if (nr(a.pret_unitar) > 0) continue;
      const c = await costProdus(a.produs_id);
      if (!c) return inapoi("eroare", `„${a.produs_text || "marfa"}” n-are preț pe palet: scrie-l în dreptul ei, lângă cantitate.`);
      a.pret_unitar = c.pret;
      a.pret_sursa = c.sursa;
      a.pret_adaugat = c.pret;
    }
    const prodNou = v.nou ? await produsDupaCodSauNume(v.nou.produs) : null;
    let pretLinieNoua = null;
    if (v.nou) {
      pretLinieNoua =
        nr(v.nou.pret_unitar) > 0
          ? { pret: rotPret(v.nou.pret_unitar), sursa: PV.sursa("scris la adăugare", CI.cifra(b.nou_pret), valuta) }
          : prodNou
            ? await costProdus(prodNou.id)
            : null;
      if (!pretLinieNoua) return inapoi("eroare", `La „${v.nou.produs}” scrie și prețul: ERP-ul nu-l știe.`);
    }

    const azi = aziStr();
    const cine = ctx.user ? ctx.user.nume : null;
    // Din ce s-au făcut leii rămâne scris lângă adăugare, cu observațiile omului.
    const obs = [String(b.observatii || "").trim(), noteValuta.length ? "preț scris în valută — " + noteValuta.join("; ") : ""].filter(Boolean).join(" · ").slice(0, 500) || null;
    const audit = (linieId, produsId, text, cant, um, pret) =>
      db
        .prepare(
          `INSERT INTO ct_palet_adaugari (palet_id, palet_linie_id, produs_id, produs_text, cantitate, um, pret_unitar, data, creat_de, observatii)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, linieId, produsId, text, cant, um, pret, azi, cine, obs);
    const spuse = [];
    for (const a of v.actualizate) {
      await db
        .prepare("UPDATE ct_palet_linii SET cantitate = ?, pret_unitar = ?, pret_sursa = ? WHERE id = ? AND palet_id = ?")
        .run(a.cantitate, a.pret_unitar, a.pret_sursa, a.linie_id, id);
      await audit(a.linie_id, a.produs_id, a.produs_text, a.adaugat, a.um, a.pret_adaugat);
      spuse.push(`+${a.adaugat.toLocaleString("ro-RO")} ${a.um || ""} ${a.produs_text || ""}`.replace(/\s+/g, " ").trim());
    }
    if (v.nou) {
      const prod = prodNou;
      const um = (prod && String(prod.unitate_masura || "").trim()) || v.nou.um || null; // a produsului întâi
      const ins = await db
        .prepare(
          `INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?) RETURNING id`
        )
        .run(id, prod ? prod.id : null, prod ? prod.denumire : v.nou.produs, v.nou.cantitate, um, pretLinieNoua.pret, pretLinieNoua.sursa);
      await audit(ins.lastInsertRowid || null, prod ? prod.id : null, prod ? prod.denumire : v.nou.produs, v.nou.cantitate, um, pretLinieNoua.pret);
      spuse.push(`+${v.nou.cantitate.toLocaleString("ro-RO")} ${um || ""} ${prod ? prod.denumire + (prod.cod ? " (" + prod.cod + ")" : "") : v.nou.produs + " (scris liber)"}`.replace(/\s+/g, " ").trim());
    }
    const r = await rescrieRezumat(id);
    console.log(`[ct-park] adaugat pe ${p.cod}: ${spuse.join("; ")} de ${cine || "?"}`);
    return inapoi("ok", `Adăugat pe palet: ${spuse.join("; ")}. Acum: ${r.cantitate ? r.cantitate.toLocaleString("ro-RO") + " " + (r.um || "") : r.produs_text || ""}. Retipărește eticheta dacă scrie cantitatea pe ea.`);
  });

  // ---- Prețul de intrare, pus sau schimbat după intrare --------------------
  // Din lista de paleți (un preț pe palet) sau din fișa paletului (pe fiecare
  // produs). Regula e în punePret.
  router.post("/stocuri/ct-park/palet/:id/pret", async (ctx) => {
    const id = nr(ctx.params.id);
    const b = ctx.body || {};
    // Înapoi de unde a venit omul — lista, cu filtrul ei, sau fișa paletului.
    // Doar adrese din depozit: câmpul vine din formular.
    const cerut = String(b.inapoi || "");
    const tinta = /^\/stocuri\/ct-park\/paleti(\?[A-Za-z0-9_=&%.+*-]*)?$/.test(cerut) ? cerut : `/stocuri/ct-park/palet/${id}`;
    const inapoi = (k, mesaj) => redirect(ctx.res, `${tinta}${tinta.includes("?") ? "&" : "?"}${k}=${encodeURIComponent(String(mesaj).slice(0, 400))}`);
    if (!poateAccesa(ctx.user, "/stocuri/ct-park/intrare")) return inapoi("eroare", "Prețul îl pune cine face intrările în depozit.");
    const linii = {};
    for (const k of Object.keys(b)) {
      const m = /^pret_(\d+)$/.exec(k);
      if (m) linii[m[1]] = b[k];
    }
    // Prețul scris în valută (lib/pret-valuta.js): se trece în lei la cursul
    // ales acum, iar sursa ține minte din ce s-a făcut.
    const valuta = await valutaPretului(b);
    if (!valuta.ok) return inapoi("eroare", valuta.eroare);
    const r = await punePret(ctx.user, id, Object.assign(Object.keys(linii).length ? { linii } : { pret: b.pret }, { valuta }));
    if (r.eroare) return inapoi("eroare", r.eroare);
    if (!r.schimbari.length) return inapoi("ok", `${r.palet.cod} avea deja prețul ăsta.`);
    const um = r.palet.um ? " / " + r.palet.um : "";
    const x = r.schimbari[0];
    const dinCe = (y) => (y.nota ? ` (${y.nota})` : "");
    let mesaj =
      r.schimbari.length > 1
        ? `Prețurile sunt puse pe ${r.palet.cod}: ${r.schimbari.map((y) => `${y.marfa} ${scriePret(y.nou)} lei${dinCe(y)}`).join("; ")}.`
        : x.vechi
          ? `Prețul lui ${r.palet.cod} e schimbat din ${scriePret(x.vechi)} în ${scriePret(x.nou)} lei${um}${dinCe(x)}.`
          : `Prețul de ${scriePret(x.nou)} lei${um}${dinCe(x)} e pus pe ${r.palet.cod}.`;
    if (String(b.la_fel || "") === "1" && r.schimbari.length === 1) {
      const n = await punePretLaFel(ctx.user, r.palet, x.vechi, x.nou, x.nota);
      if (n) mesaj += ` La fel pe încă ${plural(n, "palet", "paleți")} cu aceeași marfă.`;
    }
    return inapoi("ok", mesaj);
  });

  // ---- Corectarea mărfii de pe palet ---------------------------------------
  // Cantitatea scrisă greșit, unitatea ori denumirea lipsă, alt produs
  // (corecteazaMarfa). Pe fiecare linie: cant_<id>, um_<id>; pentru marfă:
  // produs_linie, produs_nou (ales din catalog) sau produs_text_nou.
  router.post("/stocuri/ct-park/palet/:id/corecteaza", async (ctx) => {
    const id = nr(ctx.params.id);
    const inapoi = (k, mesaj) => redirect(ctx.res, `/stocuri/ct-park/palet/${id}?${k}=${encodeURIComponent(String(mesaj).slice(0, 900))}#corecteaza`);
    if (!poateAccesa(ctx.user, "/stocuri/ct-park/intrare")) return inapoi("eroare", "Marfa de pe palet o corectează cine face intrările în depozit.");
    const b = ctx.body || {};
    const linii = {};
    for (const k of Object.keys(b)) {
      const m = /^(cant|um)_(\d+)$/.exec(k);
      if (!m) continue;
      linii[m[2]] = linii[m[2]] || {};
      linii[m[2]][m[1] === "cant" ? "cantitate" : "um"] = b[k];
    }
    const r = await corecteazaMarfa(ctx.user, id, {
      linii,
      produs: { linie: b.produs_linie, produs_id: b.produs_nou, text: b.produs_text_nou },
      motiv: b.motiv,
    });
    if (r.eroare) return inapoi("eroare", r.eroare);
    if (!r.schimbari.length) return inapoi("eroare", "N-ai schimbat nimic. Scrie cantitatea corectă, unitatea de măsură sau alege altă marfă.");
    return inapoi("ok", `Corectat pe ${r.palet.cod}: ${r.facute.join("; ")}. ${r.avertismente.join(" ")} Tipărește din nou eticheta paletului.`.replace(/\s+/g, " "));
  });

  // ---- Câte locuri ține paletul: extinde sau eliberează -------------------
  // Regula (lipite, în același câmp, unde e loc) e CTM.planLatime; aici doar
  // se rescriu ocupările. Paletul rămâne același — dată, lot, preț.
  router.post("/stocuri/ct-park/palet/:id/latime", async (ctx) => {
    const id = nr(ctx.params.id);
    const inapoi = (k, mesaj) => redirect(ctx.res, `/stocuri/ct-park/palet/${id}?${k}=${encodeURIComponent(mesaj)}`);
    const p = await db
      .prepare("SELECT p.*, COALESCE(pr.denumire, p.produs_text, 'Paletul') AS nume FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id WHERE p.id = ?")
      .get(id);
    if (!p) return redirect(ctx.res, "/stocuri/ct-park");
    if (p.data_iesire) return inapoi("eroare", "Paletul a ieșit din depozit.");
    const acum = await db
      .prepare(
        `SELECT l.* FROM ct_locuri l JOIN ct_ocupari o ON o.loc_id = l.id
          WHERE o.palet_id = ? ORDER BY l.rand_id, l.nivel, l.camp, l.pozitie`
      )
      .all(id);
    if (!acum.length) return inapoi("eroare", "Paletul nu stă pe niciun loc.");
    const inCamp = await db
      .prepare(
        `SELECT l.*, (SELECT o.palet_id FROM ct_ocupari o JOIN ct_paleti x ON x.id = o.palet_id AND x.data_iesire IS NULL
                       WHERE o.loc_id = l.id LIMIT 1) AS ocupat_de
           FROM ct_locuri l WHERE l.rand_id = ? AND l.nivel = ? AND l.camp = ? ORDER BY l.pozitie`
      )
      .all(acum[0].rand_id, acum[0].nivel, acum[0].camp);
    const b = ctx.body || {};
    const parte = ["dreapta", "stanga"].includes(String(b.parte || "")) ? String(b.parte) : "";
    const plan = CTM.planLatime({ id, nume: p.nume }, acum, inCamp, b.cate, parte);
    if (!plan.ok) return inapoi("eroare", plan.motiv);

    await db.prepare("DELETE FROM ct_ocupari WHERE palet_id = ?").run(id);
    for (const l of plan.locuri) await db.prepare("INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (?, ?)").run(id, l.id);
    const adrese = plan.locuri.map((l) => l.adresa).join(" + ");
    const ce = plan.adaugate.length
      ? `s-a extins pe ${plan.adaugate.map((l) => l.adresa).join(" + ")}`
      : `a eliberat ${plan.scoase.map((l) => l.adresa).join(" + ")}`;
    console.log(`[ct-park] ${p.cod}: ${ce} (acum ${adrese}) de ${ctx.user ? ctx.user.nume : "?"}`);
    return inapoi("ok", `${p.nume} ${ce}. Acum ține ${plan.locuri.length} ${plan.locuri.length === 1 ? "loc" : "locuri"}: ${adrese}. Retipărește eticheta, adresa s-a schimbat.`);
  });

  // ---- Scoate o parte din marfa unui palet ----------------------------------
  // Ca la ieșirea întreagă: destinația e obligatorie, iar costul iese cu
  // prețul lipit de palet. Regula de numărare (cât pleacă + cât rămâne = cât e
  // în sistem) e CPL.validareIesire, scrisă dinainte și aleasă de depozit.
  router.post("/stocuri/ct-park/palet/:id/scoate-partial", async (ctx) => {
    const id = nr(ctx.params.id);
    const inapoi = (k, mesaj) => redirect(ctx.res, `/stocuri/ct-park/palet/${id}?${k}=${encodeURIComponent(mesaj)}`);
    const r = await iesirePartiala(ctx.user, id, ctx.body || {});
    if (r.lipsa) return redirect(ctx.res, "/stocuri/ct-park");
    if (r.eroare) return inapoi("eroare", r.eroare);
    if (r.aviz) return redirect(ctx.res, `/stocuri/ct-park/aviz/${r.aviz.id}?palet=${id}&mesaj=${encodeURIComponent(r.mesaj)}`);
    if (r.avizEroare) return inapoi("eroare", `${r.mesaj} Avizul nu s-a putut emite: ${r.avizEroare}`);
    return inapoi("ok", r.mesaj);
  });

  // Ruta veche de scoatere, fără destinație. Nu mai scoate nimic: trimite la
  // ecranul de ieșire, unde destinația e obligatorie. E păstrată pentru
  // eventuale linkuri sau taburi rămase deschise din versiunea dinainte.
  router.post("/stocuri/ct-park/palet/:id/scoate", async (ctx) => {
    redirect(ctx.res, "/stocuri/ct-park/iesire?palet=" + encodeURIComponent(ctx.params.id));
  });

  // Ieșirea de marfă: destinațiile, comenzile și scoaterea propriu-zisă stau
  // mai sus, în afara rutelor (iesireIntreaga, iesirePartiala) — le folosește
  // și scanerul din depozit (modules/ct-scaner.js).

  // ---- Mută marfa dintr-un loc în altul ----------------------------------
  //
  // „Sa pot muta usor marfa de pe un spatiu pe altul, un meniu muta marfa:
  // in harta alegi pe harta marfa si apoi alegi unde sa o muti si validezi;
  // la fel sa poti si sa scrii rand x, interval y, nivel, si ce palet unde
  // sa muti, apoi aplica. Atentie, daca ocupa mai multe spatii sa aibe loc
  // in partea aia."
  //
  // DE CE O RUTĂ SEPARATĂ, și nu ieșire + intrare: o mutare schimbă DOAR
  // locurile. Paletul rămâne aceeași, cu aceeași dată de intrare, același lot
  // și același preț lipit de ea. Scoasă și reintrodusă, ar pierde toate trei,
  // FIFO ar lua-o de la capăt, iar costul la ieșire ar fi altul.
  //
  // Două drumuri către aceeași verificare (lib/ct-mutare.js): de pe hartă,
  // cu degetul, și scris. N-au voie să judece diferit, de-aia regula stă
  // într-un fișier, nu în rută.
  const mutare = require("../lib/ct-mutare");

  // Locurile unui palet, acum.
  const locurilePaletului = (paletId) =>
    db
      .prepare(
        `SELECT l.* FROM ct_locuri l JOIN ct_ocupari o ON o.loc_id = l.id
          WHERE o.palet_id = ? ORDER BY l.rand_id, l.nivel, l.camp, l.pozitie`
      )
      .all(paletId);

  // Locurile cerute, cu cine stă pe ele. `ocupat_de` e paletul care le ține,
  // ca validarea să poată trece peste propriile locuri ale paletului mutate.
  const locuriCuOcupant = (ids) => {
    if (!ids.length) return Promise.resolve([]);
    const semne = ids.map(() => "?").join(",");
    return db
      .prepare(
        `SELECT l.*, r.numar AS rand_numar,
                (SELECT o.palet_id FROM ct_ocupari o JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL
                  WHERE o.loc_id = l.id LIMIT 1) AS ocupat_de
           FROM ct_locuri l JOIN ct_randuri r ON r.id = l.rand_id
          WHERE l.id IN (${semne})`
      )
      .all(...ids);
  };

  const paletCuNume = (id) =>
    db
      .prepare(
        `SELECT p.*, COALESCE(pr.denumire, p.produs_text, 'marfă') AS nume
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
          WHERE p.id = ? AND p.data_iesire IS NULL`
      )
      .get(id);

  router.get("/stocuri/ct-park/muta", async (ctx) => {
    const q = ctx.query || {};
    const cauta = String(q.q || "").trim();
    const paletId = nr(q.palet) || null;
    const palet = paletId ? await paletCuNume(paletId) : null;
    const acum = palet ? await locurilePaletului(palet.id) : [];
    const randuri = await db.prepare("SELECT * FROM ct_randuri WHERE activ = 1 ORDER BY numar").all();

    // Lista din care se alege paletul, când nu vine unul din hartă.
    const lista = palet
      ? []
      : await db
          .prepare(
            `SELECT p.id, p.cod, p.lot, p.cantitate, p.um, p.data_intrare, p.categorie,
                    COALESCE(pr.denumire, p.produs_text, 'marfă') AS nume,
                    (SELECT COUNT(*) FROM ct_ocupari o WHERE o.palet_id = p.id) AS locuri,
                    (SELECT STRING_AGG(l.adresa, ', ' ORDER BY l.adresa) FROM ct_ocupari o
                       JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS adrese
               FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
              WHERE p.data_iesire IS NULL
                AND EXISTS (SELECT 1 FROM ct_ocupari o WHERE o.palet_id = p.id)
                ${cauta ? "AND (LOWER(COALESCE(pr.denumire, p.produs_text, '')) LIKE LOWER(?) OR LOWER(COALESCE(p.cod,'')) LIKE LOWER(?) OR LOWER(COALESCE(p.lot,'')) LIKE LOWER(?) OR EXISTS (SELECT 1 FROM ct_ocupari o2 JOIN ct_locuri l2 ON l2.id = o2.loc_id WHERE o2.palet_id = p.id AND LOWER(l2.adresa) LIKE LOWER(?)))" : ""}
              ORDER BY p.data_intrare DESC, p.id DESC
              LIMIT 60`
          )
          .all(...(cauta ? [`%${cauta}%`, `%${cauta}%`, `%${cauta}%`, `%${cauta}%`] : []));

    // Unde încape, dacă știm ce mutăm. Propunem, nu obligăm.
    let propuneri = [];
    let randAles = nr(q.rand) || (acum[0] ? nr(acum[0].rand_id) : null);
    if (palet && acum.length) {
      const libere = await db
        .prepare(
          `SELECT l.*, r.numar AS rand_numar FROM ct_locuri l
             JOIN ct_randuri r ON r.id = l.rand_id AND r.activ = 1
            WHERE l.blocat = 0
              AND NOT EXISTS (SELECT 1 FROM ct_ocupari o JOIN ct_paleti p2 ON p2.id = o.palet_id AND p2.data_iesire IS NULL WHERE o.loc_id = l.id)
              ${randAles ? "AND l.rand_id = ?" : ""}
            ORDER BY l.rand_id, l.nivel, l.camp, l.pozitie`
        )
        .all(...(randAles ? [randAles] : []));
      propuneri = mutare.undeIncape(libere, acum.length, 40);
    }

    const randSelect = (nume, val) =>
      `<select name="${nume}"><option value="">—</option>${randuri
        .map((r) => `<option value="${r.id}"${String(val || "") === String(r.id) ? " selected" : ""}>Rândul ${r.numar}${r.eticheta ? " · " + esc(r.eticheta) : ""}</option>`)
        .join("")}</select>`;

    const body = `
      ${subtabs("/stocuri/ct-park/muta", ctx.user)}
      ${mesaje(ctx.query)}
      <h1 style="margin:6px 0 2px">Mută marfă</h1>
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:900px">
        Mutarea schimbă doar locul. Paletul rămâne același — aceeași dată de intrare, același lot, același preț
        lipit de ea. De-aia nu se scoate și nu se reintroduce: așa s-ar pierde toate trei, iar FIFO ar lua-o
        de la capăt. Un palet lat se mută doar unde are <strong>locuri lipite, în același câmp și nivel</strong>.
      </p>

      ${
        !palet
          ? `<form class="filtre" method="get" action="/stocuri/ct-park/muta" style="margin-bottom:10px">
               <label>Caută paletul <input name="q" value="${esc(cauta)}" placeholder="marfă, cod, lot sau adresă (R1-02-1-3)" style="width:320px"></label>
               <button class="btn secondary small" type="submit">Caută</button>
               ${cauta ? `<a class="btn secondary small" href="/stocuri/ct-park/muta">renunț</a>` : ""}
             </form>
             ${
               lista.length
                 ? table(
                     ["Marfa", "Cod / lot", "Cantitate", "Unde stă", "Locuri", "Intrată", ""],
                     lista.map((p) => [
                       esc(p.nume) + (p.categorie ? " " + pastila(p.categorie) : ""),
                       esc([p.cod, p.lot].filter(Boolean).join(" · ")),
                       `${nr(p.cantitate).toLocaleString("ro-RO")} ${esc(p.um || "")}`,
                       `<code>${esc(p.adrese || "—")}</code>`,
                       String(nr(p.locuri)),
                       esc(String(p.data_intrare || "").slice(0, 10)),
                       `<a class="btn small" href="/stocuri/ct-park/muta?palet=${p.id}">Mut-l</a>`,
                     ])
                   )
                 : `<p>${cauta ? "Niciun palet care să semene cu „" + esc(cauta) + "”." : "Nu e niciun palet în depozit."}</p>`
             }
             <p style="font-size:12px;color:var(--text-muted);margin-top:10px">
               Se poate și invers: deschizi <a href="/stocuri/ct-park">harta</a>, apeși „Mut marfă",
               dai click pe palet și apoi pe locurile unde s-o duci.
             </p>`
          : `<div class="card" style="max-width:900px;margin-bottom:14px">
               <div class="label">Se mută</div>
               <div style="font-size:16px;font-weight:600">${esc(palet.nume)} ${palet.categorie ? pastila(palet.categorie) : ""}</div>
               <div style="font-size:13px;color:var(--text-muted);margin-top:3px">
                 ${[palet.cod, palet.lot].filter(Boolean).map(esc).join(" · ")}
                 ${nr(palet.cantitate) ? ` · ${nr(palet.cantitate).toLocaleString("ro-RO")} ${esc(palet.um || "")}` : ""}
                 · intrată ${esc(String(palet.data_intrare || "").slice(0, 10))}
               </div>
               <div style="font-size:13px;margin-top:6px">
                 Stă acum pe <strong>${acum.length} ${acum.length === 1 ? "loc" : "locuri"}</strong>:
                 <code>${esc(acum.map((l) => l.adresa).join(", ")) || "—"}</code>
               </div>
             </div>

             <h2>Unde o duci</h2>
             <form class="filtre" method="get" action="/stocuri/ct-park/muta" style="margin-bottom:8px">
               <input type="hidden" name="palet" value="${palet.id}">
               <label>Caută loc în ${randSelect("rand", randAles)}</label>
               <button class="btn secondary small" type="submit">Arată</button>
             </form>
             ${
               propuneri.length
                 ? `<form method="post" action="/stocuri/ct-park/muta">
                      <input type="hidden" name="palet" value="${palet.id}">
                      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px;max-width:1000px">
                        ${propuneri
                          .map(
                            (g, i) => `<label class="card-filtru" style="display:flex;gap:8px;align-items:center;padding:8px 10px;cursor:pointer">
                              <input type="radio" name="locuri" value="${g.map((l) => l.id).join(",")}"${i === 0 ? " checked" : ""}>
                              <span><code>${esc(g.map((l) => l.adresa).join(", "))}</code>
                              ${g[0].categorie ? `<br><span style="font-size:11px;color:var(--text-muted)">zonă ${esc(g[0].categorie)}</span>` : ""}</span>
                            </label>`
                          )
                          .join("")}
                      </div>
                      <div class="form-actions" style="margin-top:12px"><button class="btn" type="submit">Mută aici</button>
                        <a class="btn secondary" href="/stocuri/ct-park/muta">renunț</a></div>
                    </form>`
                 : `<p style="color:var(--danger)">Nu încap ${acum.length} locuri lipite nicăieri${randAles ? " în rândul ales" : ""}.
                      ${acum.length > 1 ? "Paletul ține mai multe locuri, deci are nevoie de tot atâtea poziții una lângă alta, în același câmp." : ""}
                      Alege alt rând sau eliberează locuri.</p>`
             }

             <h2 style="margin-top:24px">…sau scrie unde</h2>
             <p style="font-size:12px;color:var(--text-muted);max-width:760px;margin:0 0 8px">
               Dacă știi adresa, n-are rost s-o cauți în listă. Pentru un palet de mai multe locuri scrie
               <strong>prima poziție</strong>; restul se iau în continuare, la dreapta. Dacă nu sunt libere, îți spune.
             </p>
             <form class="form" method="post" action="/stocuri/ct-park/muta" style="max-width:720px">
               <input type="hidden" name="palet" value="${palet.id}">
               <div style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:12px">
                 <label class="field">Rândul ${randSelect("rand_id", randAles)}</label>
                 <label class="field">Nivelul<input type="number" name="nivel" min="1" max="${NIVEL_MAX}" required></label>
                 <label class="field">Câmpul<input type="number" name="camp" min="1" max="60" required></label>
                 <label class="field">Poziția<input type="number" name="pozitie" min="1" max="${PALETI_MAX}" value="1" required></label>
               </div>
               <div class="form-actions"><button class="btn secondary" type="submit">Aplică</button></div>
             </form>`
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Mută marfă · CT-Park", active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/muta", async (ctx) => {
    const b = ctx.body || {};
    const inapoi = (extra) => `/stocuri/ct-park/muta${extra || ""}`;
    const palet = await paletCuNume(nr(b.palet));
    if (!palet) return redirect(ctx.res, inapoi(`?eroare=${encodeURIComponent("Paletul nu mai e în depozit.")}`));
    const acum = await locurilePaletului(palet.id);
    const laPalet = (mesaj, fel) => redirect(ctx.res, inapoi(`?palet=${palet.id}&${fel || "eroare"}=${encodeURIComponent(mesaj)}`));

    // Două feluri de a spune unde: id-uri de locuri (din hartă sau din
    // propuneri) sau rând+nivel+câmp+poziție, scris de mână. Al doilea se
    // traduce în primul, ca verificarea să fie una singură.
    let ids = String(b.locuri || "").split(",").map((x) => parseInt(x, 10)).filter(Boolean);
    if (!ids.length) {
      const randId = nr(b.rand_id);
      const nivel = Math.round(nr(b.nivel));
      const camp = Math.round(nr(b.camp));
      const poz = Math.round(nr(b.pozitie)) || 1;
      if (!randId || !nivel || !camp) return laPalet("Scrie rândul, nivelul și câmpul.");
      // Prima poziție plus câte mai trebuie, la dreapta.
      const sir = await db
        .prepare(
          `SELECT id, pozitie FROM ct_locuri WHERE rand_id = ? AND nivel = ? AND camp = ? AND pozitie >= ?
            ORDER BY pozitie LIMIT ?`
        )
        .all(randId, nivel, camp, poz, acum.length);
      if (sir.length < acum.length) {
        const r = await db.prepare("SELECT numar FROM ct_randuri WHERE id = ?").get(randId);
        return laPalet(
          `În rândul ${r ? r.numar : randId}, nivelul ${nivel}, câmpul ${camp} nu sunt ${acum.length} poziții de la ${poz} încolo — sunt doar ${sir.length}.`
        );
      }
      ids = sir.map((x) => Number(x.id));
    }

    const tinta = await locuriCuOcupant(ids);
    if (tinta.length !== ids.length) return laPalet("Unul dintre locurile alese nu mai există.");

    const v = mutare.validareMutare(palet, acum, tinta);
    if (!v.ok) return laPalet(v.motiv);

    // Mutarea propriu-zisă: se șterg ocupările vechi și se scriu cele noi.
    // Ordinea contează — dacă s-ar scrie întâi cele noi, o mutare care se
    // suprapune peste propriile locuri ar lovi în cheia unică.
    await db.prepare("DELETE FROM ct_ocupari WHERE palet_id = ?").run(palet.id);
    for (const l of v.locuri) {
      await db.prepare("INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (?, ?)").run(palet.id, l.id);
    }
    const randNou = v.locuri[0] && v.locuri[0].rand_id;
    return redirect(
      ctx.res,
      `/stocuri/ct-park/rand/${randNou}?ok=${encodeURIComponent(`${palet.nume} s-a mutat de pe ${v.de_la} pe ${v.unde}.`)}`
    );
  });

  router.get("/stocuri/ct-park/iesire", async (ctx) => {
    const cauta = String(ctx.query.q || "").trim();
    const preselectat = nr(ctx.query.palet) || 0;
    const undeCauta = cauta
      ? " AND (COALESCE(pr.denumire, p.produs_text) ILIKE ? OR p.cod ILIKE ? OR COALESCE(p.lot,'') ILIKE ?)"
      : "";
    const argCauta = cauta ? [`%${cauta}%`, `%${cauta}%`, `%${cauta}%`] : [];

    // FIFO: primul intrat, primul ieșit. Lista se ordonează pe marfă, iar în
    // interiorul fiecărei mărfi de la cel mai vechi palet la cel mai nou —
    // nu de la ultima introdusă, cum era înainte. Așa, ce trebuie scos e
    // mereu primul rând al grupului lui, nu ceva de căutat prin listă.
    const paleti = await db
      .prepare(
        `SELECT p.id, p.cod, p.cantitate, p.um, p.lot, p.categorie, p.data_intrare,
                p.pret_unitar, p.pret_sursa,
                COALESCE(pr.denumire, p.produs_text) AS marfa
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
          WHERE p.data_iesire IS NULL${undeCauta}
          ORDER BY COALESCE(pr.denumire, p.produs_text, ''), p.data_intrare ASC, p.id ASC
          LIMIT 400`
      )
      .all(...argCauta);

    // Care e „la rând" pentru fiecare marfă: cel mai vechi palet neieșit.
    // Marfa scrisă liber se compară după text, fiindcă n-are produs în catalog.
    const cheieMarfa = (x) => String(x.marfa || "—").trim().toLowerCase();
    const laRand = new Map();
    for (const x of paleti) {
      const k = cheieMarfa(x);
      if (!laRand.has(k)) laRand.set(k, Number(x.id));
    }

    const adrese = await db
      .prepare(
        `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id
          ORDER BY l.camp, l.pozitie`
      )
      .all();
    const ha = new Map();
    for (const a of adrese) {
      const k = Number(a.palet_id);
      if (!ha.has(k)) ha.set(k, []);
      ha.get(k).push(a.adresa);
    }

    const comenzi = await comenziDeschise();
    const campProductie = await require("../lib/loturi").campProductie(nr((ctx.query || {}).comanda_productie_id), "field");

    // Comanda aleasă: lista se strânge la paleții cu produsele ei, cu câmp de
    // cantitate pe fiecare (Vali, 03.12.2026). „toti=1" arată iar tot depozitul.
    const comandaAleasa = nr(ctx.query.comanda_id) || 0;
    const destAleasa = String(ctx.query.destinatie || "");
    const peComanda =
      comandaAleasa && (destAleasa === "comanda" || !destAleasa) && String(ctx.query.toti || "") !== "1" && !cauta
        ? await ceSeIaPeComanda(comandaAleasa)
        : null;
    // Avizul ieșirii pe comandă: firma care îl emite și, opțional, un aviz deja emis clientului pe care
    // se adaugă marfa (modules/avize.js, adaugaPeAviz) — o parte dintr-o comandă cu o parte din alta.
    let campuriAviz = "";
    if (comandaAleasa) {
      const AV = require("../lib/aviz");
      const cc = await db.prepare("SELECT partener_id FROM comenzi WHERE id = ?").get(comandaAleasa).catch(() => null);
      const deja = cc ? await require("./avize").deCompletat(cc.partener_id) : [];
      const firmaDe = (k) => (AV.FIRME_EMITENTE.find((f) => f.cheie === k) || {}).eticheta || "";
      campuriAviz = `<div class="detail-box" id="camp-aviz" data-camp-aviz style="margin:8px 0;max-width:760px">
          <strong style="font-size:14px">Avizul</strong>
          ${AV.alegeFirma("cm")}
          ${
            deja.length
              ? `<label class="field"><span>Pune marfa pe</span>
                   <select name="aviz_existent" data-aviz-existent>
                     <option value="">aviz nou</option>
                     ${deja
                       .map(
                         (a) =>
                           `<option value="${a.id}">avizul deja emis ${esc(a.serie)} ${esc(String(a.numar))} din ${esc(String(a.data || "").slice(8, 10) + "." + String(a.data || "").slice(5, 7))}${a.firma ? " · " + esc(firmaDe(a.firma)) : ""}${a.comanda_numar ? " · comanda " + esc(a.comanda_numar) : ""}</option>`
                       )
                       .join("")}
                   </select>
                   <span class="ajutor">Același client: marfa scoasă acum se adaugă pe avizul ales (o parte din comanda asta cu o parte din alta), cu firma lui. Altfel se emite un aviz nou, de la firma aleasă mai sus.</span></label>`
              : ""
          }
        </div>`;
    }
    const cant3 = (v) => rot3(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
    const blocPeComanda = peComanda
      ? (() => {
          const { linii, randuri } = peComanda;
          const sus = linii.length
            ? table(
                ["Produs din comandă", "Comandat", "Ieșit deja", "De scos acum", "Pe stoc", "Iei acum"],
                linii.map((l) => [
                  esc(l.denumire),
                  `${cant3(l.comandat)} ${esc(l.um)}`,
                  cant3(l.iesit),
                  l.deScos > CPL.EPS ? `<b>${cant3(l.deScos)}</b>` : '<span class="badge verde">a ieșit tot</span>',
                  l.peStoc > CPL.EPS ? cant3(l.peStoc) : '<span class="badge rosu">nu e pe stoc</span>',
                  `<b data-suma-produs="${nr(l.produs_id)}" data-de-scos="${rot3(l.deScos)}">0</b>`,
                ])
              )
            : '<p style="color:var(--text-muted)">Comanda n-are produse care se scot din depozit.</p>';
          const jos = randuri.length
            ? table(
                ['<input type="checkbox" id="bifa-toti">', "Palet", "Marfă", "Pe palet", "Iei pe comandă", "Rămâne pe palet", "Lot", "Adresă", "Intrată la", "Rând"],
                (() => {
                  const vazut = new Set();
                  return randuri.map((r) => {
                    const adr = ha.get(Number(r.palet_id)) || [];
                    const k = String(r.marfa || "—").trim().toLowerCase();
                    const prima = !vazut.has(k);
                    vazut.add(k);
                    const bifat = r.propus > CPL.EPS || preselectat === Number(r.palet_id);
                    return [
                      `<input type="checkbox" class="bifa-palet" name="paleti" value="${r.palet_id}" data-marfa="${esc(k)}"
                              data-data="${esc(String(r.data_intrare || ""))}" data-cod="${esc(r.cod)}"${bifat ? " checked" : ""}>`,
                      `<a href="/stocuri/ct-park/palet/${r.palet_id}">${esc(r.cod)}</a>`,
                      esc(r.marfa || "—") + (r.altaUnitate ? ' <span class="badge galben" title="Pe palet marfa e în altă unitate decât pe comandă — scrie tu cantitatea">altă unitate</span>' : ""),
                      `${cant3(r.cantitate)} ${esc(r.um || "")}`,
                      `<input type="number" class="ia-cant" name="ia_${r.palet_id}_${r.linie_id}" value="${r.propus > CPL.EPS ? r.propus : ""}" min="0" max="${rot3(r.cantitate)}" step="any"
                              data-pe-palet="${rot3(r.cantitate)}" data-produs="${nr(r.produs_id)}" data-palet="${r.palet_id}" style="width:110px" inputmode="decimal"> ${esc(r.um || "")}`,
                      `<span data-ramane></span>`,
                      esc(r.lot || "—"),
                      adr.length ? `<code>${adr.map((a) => esc(a)).join(" + ")}</code>` : "—",
                      esc(String(r.data_intrare || "").slice(0, 10)),
                      prima ? '<span class="badge verde">primul la rând</span>' : '<span style="color:var(--text-muted);font-size:12px">după</span>',
                    ];
                  });
                })()
              )
            : '<p style="color:var(--text-muted)" data-nimic-pe-stoc>Niciun palet din depozit nu are produsele acestei comenzi.</p>';
          return `<div data-iesire-pe-comanda="${comandaAleasa}">
            <input type="hidden" name="pe_comanda" value="1">
            <p class="explic" style="max-width:820px">Vezi doar paleții cu produsele comenzii, cei mai vechi întâi. Cantitatea de luat e deja scrisă —
              exact cât mai e de scos pe comandă. O poți schimba; ce nu iei <strong>rămâne pe palet, în același loc</strong>. Paletul iese din depozit doar dacă îl golești.
              <a href="/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${comandaAleasa}&toti=1">Arată toți paleții din depozit</a></p>
            ${sus}
            <div style="height:10px"></div>
            ${jos}
          </div>`;
        })()
      : "";
    const areLista = peComanda ? peComanda.randuri.length > 0 : paleti.length > 0;
    const textButon = peComanda ? "Scoate marfa și fă avizul →" : "Scoate paleții și tipărește etichetele →";

    const body = `
      ${subtabs("/stocuri/ct-park/iesire", ctx.user)}
      ${ctx.query.eroare ? `<div class="flash flash-rosu">${esc(String(ctx.query.eroare))}</div>` : ""}
      <h1 style="margin:6px 0 2px">Ieșire marfă din CT-Park</h1>
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:820px">
        Bifezi paleții care pleacă și spui <strong>unde se duc</strong> — fără destinație nu iese nimic din depozit.
        Locurile se eliberează pe loc. La final primești etichetele de ieșire, pe A4 — iar la ieșirea pe o comandă de client,
        avizul de însoțire a mărfii (fără prețuri), în locul etichetelor.
      </p>
      <p class="explic" style="max-width:820px">
        Lista e pusă în ordinea <strong>FIFO — primul intrat, primul ieșit</strong>: pe fiecare marfă, cea mai veche
        palet e primul, cu semnul <span class="badge verde">primul la rând</span>. Regula e aceeași pentru materie primă,
        consumabile, marfă de vânzare <strong>și produs finit</strong> — orice iese din depozit. Poți sări peste unul mai vechi — depozitul are motive reale, un palet blocat în
        spate sau un lot cerut de client — dar atunci scrii de ce, iar motivul rămâne scris pe ieșire. Costul care pleacă
        din depozit se ia cu prețul paletului ăsta, nu cu o medie.
      </p>

      <form class="filtre" method="get" action="/stocuri/ct-park/iesire">
        <input type="search" name="q" value="${esc(cauta)}" placeholder="Caută după marfă, cod de palet sau lot…" style="min-width:300px">
        <button class="btn small" type="submit">Caută</button>
        ${cauta ? `<a class="btn secondary small" href="/stocuri/ct-park/iesire">Arată tot</a>` : ""}
      </form>

      <form class="form" method="post" action="/stocuri/ct-park/iesire" style="max-width:960px">
        <div class="field">
          <span>Unde se duce marfa</span>
          <div class="destinatii">
            ${DESTINATII.map(
              ([cheie, eticheta, explicatie]) => `<label class="destinatie">
                <input type="radio" name="destinatie" value="${cheie}" required${(String(ctx.query.destinatie || "") || (peComanda ? "comanda" : "")) === cheie ? " checked" : ""}>
                <span><strong>${esc(eticheta)}</strong><br><span class="ajutor" style="margin:0">${esc(explicatie)}</span></span>
              </label>`
            ).join("")}
          </div>
        </div>

        <label class="field" id="camp-comanda">
          <span>Care comandă</span>
          <select name="comanda_id" id="alege-comanda">
            <option value="">— alege comanda —</option>
            ${comenzi
              .map(
                (c) =>
                  `<option value="${c.id}"${nr(ctx.query.comanda_id) === Number(c.id) ? " selected" : ""}>${esc(c.numar || "#" + c.id)} · ${esc(c.client)} · ${esc(String(c.data || "").slice(0, 10))}${
                    c.status ? " · " + esc(c.status) : ""
                  }</option>`
              )
              .join("")}
          </select>
          <span class="ajutor">Obligatoriu dacă destinația e „Comandă". Clientul, numărul și data ajung pe etichetă.</span>
        </label>
        ${campProductie}

        <div id="camp-consum" style="display:none;border-left:3px solid var(--primary);padding-left:10px">
          <label class="field"><span>Pentru ce s-a scos</span>
            <input name="consum_motiv" maxlength="${CONSUM_MOTIV_MAX}" autocomplete="off" placeholder="ex. folie pentru înfoliat paleții din depozit" value="${esc(String(ctx.query.consum_motiv || ""))}"></label>
          <label class="field"><span>Cine a cerut</span>
            <input name="consum_solicitant" maxlength="${CONSUM_SOLICITANT_MAX}" autocomplete="off" placeholder="numele persoanei" value="${esc(String(ctx.query.consum_solicitant || ""))}"></label>
          <span class="ajutor">Amândouă sunt obligatorii la „Consum intern”. Rămân scrise pe ieșire și se văd în lista <a href="/stocuri/ct-park/consum">Consum intern</a>.</span>
        </div>

        <label class="field"><span>Observații (opțional)</span><input name="observatii" placeholder="ex. ridicat de Cargus, AWB 123"></label>
        ${campuriAviz}

        ${
          // Butonul de scoatere stă SUS, deasupra listei, și rămâne la vedere
          // cât se derulează (Vali, 11.11.2026, cu poza paginii: „butonul de
          // validare și scoatere etichete să fie undeva sus, să nu trebuiască
          // să scrolezi toată lista și să fie tocmai jos"). Lângă el, câți
          // paleți sunt bifați. Motivul pentru „peste rând" apare tot aici:
          // e obligatoriu, iar jos, sub 250 de paleți, nu l-ar vedea nimeni.
          areLista
            ? `<div class="bara-iesire" id="bara-iesire">
                 <div class="bara-iesire-rand">
                   <span id="cati-bifati" class="cati-bifati">niciun palet bifat — bifează în listă paleții care pleacă</span>
                   <button class="btn" type="submit" id="scoate-sus" disabled>${textButon}</button>
                 </div>
                 <label class="field" id="camp-peste-rand" style="display:none;border-left:3px solid var(--warn);padding-left:10px;margin:0">
                   <span>De ce scoți peste rând</span>
                   <input name="peste_rand" placeholder="ex. paletul vechi e blocat în spate, clientul cere lotul ăsta" value="${esc(String(ctx.query.motiv || ""))}">
                   <span class="ajutor">Ai bifat un palet deși există unul mai vechi din aceeași marfă. Scrie motivul — rămâne pe ieșire.</span>
                 </label>
               </div>
               <style>
                 .bara-iesire { position:sticky; top:0; z-index:6; display:flex; flex-direction:column; gap:8px;
                   background:var(--surface,#fff); border:1px solid var(--primary,#2f5d9c); border-radius:8px; padding:8px 12px;
                   box-shadow:0 4px 12px rgba(0,0,0,.10); }
                 .bara-iesire-rand { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
                 .bara-iesire .cati-bifati { font-size:14px; font-weight:600; margin-right:auto; }
                 /* Pe telefon butonul de jos e deja lipit de marginea ecranului
                    (public/style.css): două bare lipite ar mânca din listă. */
                 @media (max-width: 760px) { .bara-iesire { position:static; } }
               </style>`
            : ""
        }

        ${
          peComanda
            ? blocPeComanda
            : paleti.length
            ? table(
                ['<input type="checkbox" id="bifa-toti">', "Palet", "Marfă", "Cantitate", "Lot", "Adresă", "Intrată la", "Cost", "Rând"],
                paleti.map((p) => {
                  const adr = ha.get(Number(p.id)) || [];
                  const prima = laRand.get(cheieMarfa(p)) === Number(p.id);
                  const val = nr(p.cantitate) * nr(p.pret_unitar);
                  return [
                    `<input type="checkbox" class="bifa-palet" name="paleti" value="${p.id}"
                            data-marfa="${esc(cheieMarfa(p))}" data-data="${esc(String(p.data_intrare || ""))}"
                            data-cod="${esc(p.cod)}"${preselectat === Number(p.id) ? " checked" : ""}>`,
                    `<a href="/stocuri/ct-park/palet/${p.id}">${esc(p.cod)}</a>`,
                    esc(p.marfa || "—"),
                    nr(p.cantitate) ? `${nr(p.cantitate).toLocaleString("ro-RO")} ${esc(p.um || "")}` : "—",
                    esc(p.lot || "—"),
                    adr.length ? `<code>${adr.map((a) => esc(a)).join(" + ")}</code>` : "—",
                    esc(String(p.data_intrare || "").slice(0, 10)),
                    nr(p.pret_unitar)
                      ? `${val.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei<br><span style="color:var(--text-muted);font-size:11px">${nr(p.pret_unitar).toLocaleString("ro-RO", { maximumFractionDigits: 4 })} / ${esc(p.um || "UM")}</span>`
                      : `<span style="color:var(--text-muted)">fără preț</span>`,
                    prima ? `<span class="badge verde">primul la rând</span>` : `<span style="color:var(--text-muted);font-size:12px">după</span>`,
                  ];
                })
              )
            : `<p style="color:var(--text-muted)">${cauta ? "Niciun palet care să semene cu „" + esc(cauta) + "”." : "Nu e nimic în depozit."}</p>`
        }

        <div class="form-actions">
          <button class="btn" type="submit"${areLista ? "" : " disabled"}>${textButon}</button>
          <a class="btn secondary" href="/stocuri/ct-park">Renunță</a>
        </div>
      </form>

      <script>
      (function () {
        var toti = document.getElementById("bifa-toti");
        if (toti) toti.addEventListener("change", function () {
          var b = document.querySelectorAll(".bifa-palet");
          for (var i = 0; i < b.length; i++) b[i].checked = toti.checked;
          peste();
        });

        // FIFO, verificat în pagină înainte de trimitere: dacă bifezi un palet
        // și rămâne nebifată una mai veche din aceeași marfă, apare câmpul de
        // motiv. Nu blocăm — depozitul are motive reale să sară peste (paletul
        // din spate, lotul cerut de client) — dar motivul se scrie și rămâne.
        var campPeste = document.getElementById("camp-peste-rand");
        function sarite() {
          var b = document.querySelectorAll(".bifa-palet");
          var bifate = {}, lista = [];
          for (var i = 0; i < b.length; i++) if (b[i].checked) bifate[b[i].dataset.marfa] = true;
          for (var i = 0; i < b.length; i++) {
            var x = b[i];
            if (x.checked || !bifate[x.dataset.marfa]) continue;
            // paletul ăsta e mai vechi decât cel puțin unul bifat din marfa lui?
            for (var j = 0; j < b.length; j++) {
              var y = b[j];
              if (!y.checked || y.dataset.marfa !== x.dataset.marfa) continue;
              if (x.dataset.data < y.dataset.data || (x.dataset.data === y.dataset.data && Number(x.value) < Number(y.value))) {
                lista.push(x.dataset.cod);
                break;
              }
            }
          }
          return lista;
        }
        function peste() {
          numara();
          if (!campPeste) return;
          var l = sarite();
          campPeste.style.display = l.length ? "" : "none";
          var inp = campPeste.querySelector("input");
          if (inp) inp.required = l.length > 0;
          var aj = campPeste.querySelector(".ajutor");
          if (aj && l.length) {
            aj.textContent = "Rămân în depozit paleți mai vechi din aceeași marfă: " + l.slice(0, 6).join(", ") +
              (l.length > 6 ? " și încă " + (l.length - 6) : "") + ". Scrie de ce le sari — motivul rămâne pe ieșire.";
          }
        }
        // Câți paleți sunt bifați, lângă butonul de sus. Fără niciunul, butonul
        // de sus stă stins — ar trimite o ieșire goală.
        var cati = document.getElementById("cati-bifati");
        var sus = document.getElementById("scoate-sus");
        function numara() {
          if (!cati) return;
          var n = document.querySelectorAll(".bifa-palet:checked").length;
          cati.textContent = n === 0 ? "niciun palet bifat — bifează în listă paleții care pleacă" : n === 1 ? "1 palet bifat" : n + " paleți bifați";
          if (sus) sus.disabled = n === 0;
        }
        // Bara stă sub capul paginii, care e și el lipit de marginea de sus.
        var bara = document.getElementById("bara-iesire");
        function asazaBara() {
          if (!bara) return;
          var cap = document.querySelector("header.topbar");
          var lipit = cap && getComputedStyle(cap).position === "sticky";
          bara.style.top = (lipit ? cap.offsetHeight : 0) + "px";
        }
        asazaBara();
        window.addEventListener("resize", asazaBara);
        var bifePalet = document.querySelectorAll(".bifa-palet");
        for (var i = 0; i < bifePalet.length; i++) bifePalet[i].addEventListener("change", peste);
        peste();
        // Câmpul comenzii apare doar când destinația e „Comandă" — altfel e
        // o cutie goală care încurcă.
        var camp = document.getElementById("camp-comanda");
        var radio = document.querySelectorAll('input[name="destinatie"]');
        function comuta() {
          var ales = null;
          for (var i = 0; i < radio.length; i++) if (radio[i].checked) ales = radio[i].value;
          camp.style.display = ales === "comanda" ? "" : "none";
          camp.querySelector("select").required = ales === "comanda";
          // „Consum intern": pentru ce și cine a cerut, obligatorii doar atunci.
          var cons = document.getElementById("camp-consum");
          if (cons) {
            cons.style.display = ales === "consum" ? "" : "none";
            var ci = cons.querySelectorAll("input");
            for (var j = 0; j < ci.length; j++) ci[j].required = ales === "consum";
          }
        }
        for (var i = 0; i < radio.length; i++) radio[i].addEventListener("change", comuta);
        comuta();

        // Ieșirea pe comandă: alegi comanda și lista se strânge la paleții cu
        // produsele ei; pe fiecare scrii cât iei, restul rămâne pe palet.
        var peComanda = document.querySelector("[data-iesire-pe-comanda]");
        var alege = document.getElementById("alege-comanda");
        function destinatiaAleasa() {
          for (var i = 0; i < radio.length; i++) if (radio[i].checked) return radio[i].value;
          return "";
        }
        if (alege) alege.addEventListener("change", function () {
          if (destinatiaAleasa() !== "comanda") return;
          location.href = "/stocuri/ct-park/iesire?destinatie=comanda" + (alege.value ? "&comanda_id=" + encodeURIComponent(alege.value) : "");
        });
        if (peComanda) {
          // Altă destinație decât „Comandă": înapoi la lista întreagă.
          for (var i = 0; i < radio.length; i++) radio[i].addEventListener("change", function () {
            var d = destinatiaAleasa();
            if (d && d !== "comanda") location.href = "/stocuri/ct-park/iesire?destinatie=" + encodeURIComponent(d);
          });
          var campuri = peComanda.querySelectorAll(".ia-cant");
          var scrie = function (v) { return (Math.round(v * 1000) / 1000).toLocaleString("ro-RO", { maximumFractionDigits: 3 }); };
          var socoteala = function () {
            var sume = {};
            for (var i = 0; i < campuri.length; i++) {
              var c = campuri[i], rand = c.closest("tr");
              var bifa = rand ? rand.querySelector(".bifa-palet") : null;
              var pe = Number(c.dataset.pePalet) || 0;
              var v = Number(String(c.value).replace(",", ".")) || 0;
              var ia = bifa && bifa.checked ? v : 0;
              var r = rand ? rand.querySelector("[data-ramane]") : null;
              if (r) {
                if (v > pe + 0.0001) { r.textContent = "prea mult — pe palet sunt " + scrie(pe); r.style.color = "var(--danger)"; }
                else if (ia <= 0) { r.textContent = scrie(pe) + " (nu se atinge)"; r.style.color = "var(--text-muted)"; }
                else if (pe - ia <= 0.0001) { r.textContent = "0 — paletul iese, locul se eliberează"; r.style.color = ""; }
                else { r.textContent = scrie(pe - ia) + " — rămâne pe loc"; r.style.color = ""; }
              }
              sume[c.dataset.produs] = (sume[c.dataset.produs] || 0) + ia;
            }
            var s = peComanda.querySelectorAll("[data-suma-produs]");
            for (var j = 0; j < s.length; j++) {
              var cat = sume[s[j].dataset.sumaProdus] || 0, de = Number(s[j].dataset.deScos) || 0;
              s[j].textContent = scrie(cat) + (cat > de + 0.0001 ? " — peste comandă cu " + scrie(cat - de) : cat < de - 0.0001 && cat > 0 ? " — mai rămân " + scrie(de - cat) : "");
              s[j].style.color = cat > de + 0.0001 ? "var(--danger)" : "";
            }
          };
          for (var i = 0; i < campuri.length; i++) {
            campuri[i].addEventListener("input", function () {
              // Scrii o cantitate: paletul se bifează singur.
              var rand = this.closest("tr"), bifa = rand ? rand.querySelector(".bifa-palet") : null;
              if (bifa && Number(this.value) > 0 && !bifa.checked) { bifa.checked = true; peste(); }
              socoteala();
            });
          }
          for (var i = 0; i < bifePalet.length; i++) bifePalet[i].addEventListener("change", socoteala);
          if (toti) toti.addEventListener("change", socoteala);
          socoteala();
        }
      })();
      </script>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Ieșire marfă CT-Park", active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/iesire", async (ctx) => {
    const b = ctx.body || {};
    // Pe comandă, cu cantitatea scrisă pe fiecare palet (lista filtrată).
    if (String(b.pe_comanda || "") === "1" && String(b.destinatie || "") === "comanda") {
      const x = await iesirePeComanda(ctx.user, b);
      const inapoiPeComanda = `/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${nr(b.comanda_id) || ""}`;
      if (x.eroare) return redirect(ctx.res, inapoiPeComanda + "&eroare=" + encodeURIComponent(x.eroare));
      if (x.aviz) return redirect(ctx.res, `/stocuri/ct-park/aviz/${x.aviz.id}?paleti=${x.scoase.join(",")}&mesaj=${encodeURIComponent(x.mesaj)}`);
      return redirect(ctx.res, inapoiPeComanda + "&eroare=" + encodeURIComponent(`Marfa a ieșit (${x.mesaj}), dar avizul nu s-a putut emite: ${x.avizEroare}`));
    }
    const r = await iesireIntreaga(ctx.user, b);
    if (r.eroare) return redirect(ctx.res, "/stocuri/ct-park/iesire?eroare=" + encodeURIComponent(r.eroare));
    if (r.aviz) return redirect(ctx.res, `/stocuri/ct-park/aviz/${r.aviz.id}?paleti=${r.scoase.join(",")}`);
    if (r.avizEroare) {
      return redirect(
        ctx.res,
        "/stocuri/ct-park/etichete?paleti=" + r.scoase.join(",") + "&eroare=" + encodeURIComponent("Paleții au ieșit, dar avizul nu s-a putut emite: " + r.avizEroare)
      );
    }
    redirect(ctx.res, "/stocuri/ct-park/etichete?paleti=" + r.scoase.join(","));
  });

  // ---- Consum intern ------------------------------------------------------
  // Vali, 10.11.2026: „trebuie pusă și varianta când scoți pentru depozit,
  // pentru consum intern, caz în care spui un motiv pentru ce ai scos și
  // persoana care a solicitat." Ieșirea se face din aceleași trei locuri ca
  // oricare alta (Ieșire marfă, fișa paletului, scanerul), cu destinația
  // „Consum intern". Aici e lista lor: ce, cât, pentru ce, la cererea cui și
  // cine a scos — altfel motivul și numele ar rămâne îngropate pe fiecare palet.
  router.get("/stocuri/ct-park/consum", async (ctx) => {
    const luna = /^\d{4}-\d{2}$/.test(String(ctx.query.luna || "")) ? String(ctx.query.luna) : "";
    const iesiri = await db
      .prepare(
        `SELECT i.id, i.data, i.consum_motiv, i.consum_solicitant, i.creat_de, i.cost, i.observatii,
                p.id AS palet_id, p.cod AS palet_cod, COALESCE(pr.denumire, p.produs_text) AS marfa, p.cantitate, p.um
           FROM ct_iesiri i
           JOIN ct_paleti p ON p.id = i.palet_id
           LEFT JOIN produse pr ON pr.id = p.produs_id
          WHERE (i.destinatie = 'consum' OR (i.destinatie = 'comanda' AND i.consum_motiv IS NOT NULL)) AND i.intoarsa_la IS NULL${luna ? " AND i.data LIKE ?" : ""}
          ORDER BY i.id DESC LIMIT 500`
      )
      .all(...(luna ? [luna + "%"] : []))
      .catch(() => []);
    // Ieșirea parțială își scrie liniile (ce a plecat din palet); cea întreagă
    // scoate paletul cu tot ce avea pe el.
    const ids = iesiri.map((x) => Number(x.id));
    const linii = ids.length
      ? await db
          .prepare(
            `SELECT il.iesire_id, COALESCE(pr.denumire, il.produs_text) AS produs, il.cantitate, il.um
               FROM ct_iesiri_linii il LEFT JOIN produse pr ON pr.id = il.produs_id
              WHERE il.iesire_id IN (${ids.map(() => "?").join(",")}) ORDER BY il.id`
          )
          .all(...ids)
          .catch(() => [])
      : [];
    const peIesire = new Map();
    for (const l of linii) {
      const k = Number(l.iesire_id);
      if (!peIesire.has(k)) peIesire.set(k, []);
      peIesire.get(k).push(l);
    }
    const luni = await db
      .prepare("SELECT DISTINCT SUBSTR(data, 1, 7) AS luna FROM ct_iesiri WHERE destinatie = 'consum' OR (destinatie = 'comanda' AND consum_motiv IS NOT NULL) ORDER BY 1 DESC")
      .all()
      .catch(() => []);
    const cant = (v, um) => `${nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + esc(um) : ""}`;
    const cost = iesiri.reduce((s, x) => s + nr(x.cost), 0);
    const faraCost = iesiri.filter((x) => !nr(x.cost)).length;
    const body = `
      ${subtabs("/stocuri/ct-park/consum", ctx.user)}
      <div class="toolbar"><a class="btn" href="/stocuri/ct-park/iesire?destinatie=consum">+ Scoate pentru consum intern</a></div>
      <p class="explic" style="max-width:860px">Marfa scoasă din depozit pentru consum intern: ce s-a luat, pentru ce și la cererea cui.
        Se scoate din <a href="/stocuri/ct-park/iesire?destinatie=consum">Ieșire marfă</a>, din fișa paletului sau cu scanerul, alegând destinația „Consum intern”.</p>
      <form class="filtre" method="get" action="/stocuri/ct-park/consum">
        <select name="luna" onchange="this.form.submit()" aria-label="Luna">
          <option value="">toate lunile</option>
          ${luni.map((l) => `<option value="${esc(l.luna)}"${l.luna === luna ? " selected" : ""}>${esc(String(l.luna).split("-").reverse().join("."))}</option>`).join("")}
        </select>
        <noscript><button class="btn small" type="submit">Arată</button></noscript>
      </form>
      <div class="cards">
        <div class="card"><div class="label">Ieșiri pentru consum intern${luna ? ", " + esc(luna.split("-").reverse().join(".")) : ""}</div><div class="value">${iesiri.length}</div></div>
        <div class="card"><div class="label">Costul mărfii scoase</div><div class="value">${lei(cost)}</div>
          <div class="mic">${faraCost ? `${faraCost} ${faraCost === 1 ? "ieșire e" : "ieșiri sunt"} din paleți fără preț la intrare, deci nu ${faraCost === 1 ? "e" : "sunt"} la socoteală` : "toate au preț la intrare"}</div></div>
      </div>
      ${
        iesiri.length
          ? table(
              ["Data", "Palet", "Marfă", "Cantitate", "Pentru ce", "Cine a cerut", "Scos de", "Cost"],
              iesiri.map((x) => {
                const l = peIesire.get(Number(x.id)) || [];
                return [
                  esc(String(x.data || "").slice(0, 10).split("-").reverse().join(".")),
                  `<a href="/stocuri/ct-park/palet/${x.palet_id}">${esc(x.palet_cod)}</a>`,
                  l.length ? l.map((y) => esc(y.produs || "—")).join("<br>") : esc(x.marfa || "—"),
                  l.length ? l.map((y) => cant(y.cantitate, y.um)).join("<br>") : nr(x.cantitate) ? cant(x.cantitate, x.um) : "—",
                  esc(x.consum_motiv || "—") + (x.observatii ? `<br><span class="mic" style="color:var(--text-muted)">${esc(x.observatii)}</span>` : ""),
                  `<strong>${esc(x.consum_solicitant || "—")}</strong>`,
                  esc(x.creat_de || "—"),
                  nr(x.cost) ? lei(x.cost) : '<span style="color:var(--text-muted)">fără preț</span>',
                ];
              })
            )
          : `<p style="color:var(--text-muted)">${luna ? "Nimic scos pentru consum intern în luna aleasă." : "Încă nu s-a scos nimic pentru consum intern."}</p>`
      }
      ${iesiri.length === 500 ? '<p class="mic">Sunt arătate ultimele 500 de ieșiri. Alege o lună ca să le vezi pe toate din ea.</p>' : ""}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Consum intern · CT-Park", active: "/stocuri/ct-park", body }));
  });


  // ---- Paleții din depozit -----------------------------------------------
  // Prețurile de intrare care lipsesc, completate din ce știe ERP-ul (Vali, 14.12.2026).
  router.post("/stocuri/ct-park/paleti/completeaza-preturi", async (ctx) => {
    if (!poateAccesa(ctx.user, "/stocuri/ct-park/intrare")) return redirect(ctx.res, "/stocuri/ct-park/paleti");
    const r = await require("../lib/pret-completare").completeaza({}).catch((e) => ({ eroare: e.message }));
    const lei = (v) => Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const mesaj = r.eroare
      ? "eroare=" + encodeURIComponent("Prețurile nu s-au putut completa: " + r.eroare)
      : "ok=" + encodeURIComponent(r.scrise ? `${r.scrise} rânduri pe ${r.paleti} paleți au primit preț de intrare (valoare în stoc: ${lei(r.valoare)} lei). ${r.ramase ? r.ramase + " rămân de pus de mână — vezi mai jos de ce." : "Niciun palet nu mai e fără preț."}` : r.ramase ? `Niciun preț nou de completat: pentru cele ${r.ramase} rânduri rămase ERP-ul nu știe un preț pe unitatea lor — vezi mai jos de ce.` : "Toți paleții au deja preț.");
    redirect(ctx.res, "/stocuri/ct-park/paleti?fara_pret=1&" + mesaj);
  });

  router.get("/stocuri/ct-park/paleti", async (ctx) => {
    const toate = String(ctx.query.toate || "") === "1";
    // Căutarea după denumire (Vali, 10.11.2026, cu poza listei de 246 de
    // paleți: „fă un box de căutare după denumire în pagina asta"). Fiecare
    // cuvânt scris trebuie să se regăsească în denumirea mărfii — a paletului
    // sau a unei linii de pe el —, în codul produsului, în codul paletului ori
    // în lot; ordinea cuvintelor nu contează, nici literele mari, nici
    // diacriticele („banda pet" găsește „Bandă PET 5mm").
    const cauta = String(ctx.query.q || "").trim().slice(0, 80);
    const curat = (col) => `translate(LOWER(${col}), 'ăâîșşțţ', 'aaisstt')`;
    // „107 paleți n-au preț la intrare" (Vali, 11.11.2026): doar ei, ca să li
    // se pună prețul unul după altul. Și cei mai scumpi întâi — un preț pe mia
    // de bucăți pus pe o marfă numărată în bucăți iese primul.
    const faraPretDoar = String(ctx.query.fara_pret || "") === "1";
    // La fel paleții fără denumire (Vali, 11.11.2026: „Nu trebuie să bage produs
    // fără denumire pe spațiu"): cei intrați așa înainte, ca să fie completați.
    const faraNumeDoar = String(ctx.query.fara_nume || "") === "1";
    const dupaValoare = String(ctx.query.ordine || "") === "valoare";
    const conditii = toate && !faraPretDoar && !faraNumeDoar ? [] : ["p.data_iesire IS NULL"];
    if (faraPretDoar) conditii.push(sqlFaraPret("p"));
    if (faraNumeDoar) conditii.push(sqlFaraNume("p"));
    const argCauta = [];
    // Semnele din jurul cuvintelor nu contează: „(Fragil Optim)" caută
    // „fragil" și „optim" (lib/stoc-produse.js, cuvinte).
    for (const cuvant of require("../lib/stoc-produse").cuvinte(cauta).slice(0, 6)) {
      // „%" și „_" scrise de om se caută ca atare, nu ca „orice".
      const tipar = `%${cuvant.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      conditii.push(`(${curat("COALESCE(pr.denumire, p.produs_text, '')")} LIKE ?
            OR ${curat("COALESCE(pr.cod, '')")} LIKE ? OR ${curat("COALESCE(p.cod, '')")} LIKE ? OR ${curat("COALESCE(p.lot, '')")} LIKE ?
            OR EXISTS (SELECT 1 FROM ct_palet_linii pl LEFT JOIN produse plr ON plr.id = pl.produs_id
                        WHERE pl.palet_id = p.id AND pl.cantitate > 0
                          AND ${curat("COALESCE(plr.denumire, pl.produs_text, '')")} LIKE ?))`);
      argCauta.push(tipar, tipar, tipar, tipar, tipar);
    }
    const paleti = await db
      .prepare(
        `SELECT p.*, pr.denumire AS produs,
                (SELECT COUNT(*) FROM ct_ocupari o WHERE o.palet_id = p.id) AS locuri,
                (SELECT COUNT(*) FROM ct_palet_linii plx WHERE plx.palet_id = p.id AND plx.cantitate > 0) AS linii_marfa,
                ${sqlValoarePalet("p")} AS valoare_palet, CASE WHEN ${sqlFaraPret("p")} THEN 1 ELSE 0 END AS fara_pret,
                CASE WHEN ${sqlFaraNume("p")} THEN 1 ELSE 0 END AS fara_nume
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
          ${conditii.length ? "WHERE " + conditii.join(" AND ") : ""}
          ORDER BY ${dupaValoare ? sqlValoarePalet("p") + " DESC, " : ""}p.data_intrare DESC, p.id DESC LIMIT 400`
      )
      .all(...argCauta);
    // Câți paleți din depozit au aceeași marfă și același preț (sau tot fără
    // preț): pentru „la fel și pe ceilalți".
    const laFel = new Map();
    for (const g of await db
      .prepare(
        `SELECT p.produs_id, LOWER(TRIM(COALESCE(p.produs_text, ''))) AS text, COALESCE(p.pret_unitar, 0) AS pret, COUNT(*) AS n
           FROM ct_paleti p WHERE p.data_iesire IS NULL AND ${UN_SINGUR_PRODUS} GROUP BY 1, 2, 3`
      )
      .all()
      .catch(() => [])) {
      const k = cheieLaFel(g.produs_id, g.text, g.pret);
      if (k) laFel.set(k, (laFel.get(k) || 0) + nr(g.n));
    }
    const poatePret = poateAccesa(ctx.user, "/stocuri/ct-park/intrare");
    const eAdmin = !!ctx.user && ctx.user.rol === "admin";
    // Adresa listei, cu filtrele ei: aici se întoarce omul după ce pune un preț.
    const adresaListei =
      "/stocuri/ct-park/paleti" +
      (() => {
        const q = new URLSearchParams(
          Object.assign(
            {},
            toate && !faraPretDoar && !faraNumeDoar ? { toate: "1" } : {},
            faraPretDoar ? { fara_pret: "1" } : {},
            faraNumeDoar ? { fara_nume: "1" } : {},
            dupaValoare ? { ordine: "valoare" } : {},
            cauta ? { q: cauta } : {}
          )
        ).toString();
        return q ? "?" + q : "";
      })();
    const formularPret = (p) => {
      if (p.data_iesire || !poatePret) return "";
      const arePret = nr(p.fara_pret) !== 1;
      if (arePret && !eAdmin) return "";
      if (nr(p.linii_marfa) > 1) return `<a class="mic" href="/stocuri/ct-park/palet/${p.id}#pret">${arePret ? "modifică prețurile" : "pune prețurile"} →</a>`;
      const altii = Math.max(0, (laFel.get(cheieLaFel(p.produs_id, p.produs_text, p.pret_unitar)) || 1) - 1);
      const camp = `<form method="post" action="/stocuri/ct-park/palet/${p.id}/pret" class="pret-palet">
          <input type="hidden" name="inapoi" value="${esc(adresaListei)}">
          ${PV.COPII}
          <input name="pret" type="text" inputmode="decimal" autocomplete="off" required data-pv-pret placeholder="preț / ${esc(p.um || "UM")}" aria-label="Preț de intrare pentru ${esc(p.cod)}">
          <button class="btn small" type="submit">${arePret ? "Schimbă" : "Pune"}</button>
          ${
            altii
              ? `<label><input type="checkbox" name="la_fel" value="1"> și pe ceilalți ${altii} cu aceeași marfă${arePret ? " și același preț" : ", tot fără preț"}</label>`
              : ""
          }
        </form>`;
      return arePret ? `<details class="pret-schimba"><summary>modifică</summary>${camp}</details>` : camp;
    };
    const adrese = await db
      .prepare(
        `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id ORDER BY l.camp, l.pozitie`
      )
      .all();
    const ha = new Map();
    for (const a of adrese) {
      const k = Number(a.palet_id);
      if (!ha.has(k)) ha.set(k, []);
      ha.get(k).push(a.adresa);
    }

    // Ce nu se vede pe rând, dar se caută: codul produsului și produsele de pe
    // liniile unui palet cu mai multe. Stau ascunse în celula mărfii, ca
    // filtrarea de pe pagină să găsească exact ce găsește și căutarea.
    const liniiCautate = paleti.length
      ? await db
          .prepare(
            `SELECT pl.palet_id, COALESCE(plr.denumire, pl.produs_text) AS nume, plr.cod
               FROM ct_palet_linii pl LEFT JOIN produse plr ON plr.id = pl.produs_id
              WHERE pl.cantitate > 0 AND pl.palet_id IN (${paleti.map(() => "?").join(",")})`
          )
          .all(...paleti.map((p) => Number(p.id)))
          .catch(() => [])
      : [];
    const ascuns = new Map();
    for (const l of liniiCautate) {
      const k = Number(l.palet_id);
      if (!ascuns.has(k)) ascuns.set(k, new Set());
      for (const t of [l.nume, l.cod]) if (t) ascuns.get(k).add(String(t));
    }
    const deCautat = (p) => {
      const vazut = String(p.produs || p.produs_text || "");
      const t = [...(ascuns.get(Number(p.id)) || [])].filter((x) => x !== vazut);
      return t.length ? ` <span hidden>${esc(t.join(" · "))}</span>` : "";
    };

    // Valoarea stocului: din prețul cu care a intrat fiecare palet, nu dintr-o
    // medie pe produs. Spunem și câți paleți n-au preț, ca să se vadă cât din
    // cifră lipsește.
    const inDepozit = paleti.filter((p) => !p.data_iesire);
    const valoare = inDepozit.reduce((s2, p) => s2 + nr(p.valoare_palet), 0);
    const faraPret = inDepozit.filter((p) => nr(p.fara_pret) === 1).length;
    const faraNume = inDepozit.filter((p) => nr(p.fara_nume) === 1).length;

    // Ce nu poate completa ERP-ul singur, pe produs, cu motivul (lib/pret-completare.js).
    let deMana = [];
    if (faraPretDoar) {
      const pr = await require("../lib/pret-completare").propune({ doarPeStoc: true }).catch(() => ({ ramase: [] }));
      const h = new Map();
      for (const l of pr.ramase) if (!h.has(Number(l.produs_id))) h.set(Number(l.produs_id), { denumire: l.denumire, motiv: l.motiv });
      deMana = [...h.values()];
    }
    const body = `
      ${subtabs("/stocuri/ct-park/paleti", ctx.user)}
      ${ctx.query.ok ? `<div class="flash">${esc(String(ctx.query.ok))}</div>` : ""}
      ${ctx.query.eroare ? `<div class="flash flash-rosu" role="alert">${esc(String(ctx.query.eroare))}</div>` : ""}
      <div class="toolbar"><a class="btn" href="/stocuri/ct-park/intrare">+ Intrare marfă</a></div>
      ${
        faraPretDoar
          ? `<div class="detail-box" style="border-left:4px solid var(--warn);margin-bottom:10px">
               <strong>Paleții din depozit fără preț la intrare.</strong>
               ${
                 poatePret
                   ? "Scrie prețul în dreptul fiecăruia, pe unitatea de măsură, și apasă „Pune”. E în lei; pentru o factură în euro sau dolari, alege moneda mai jos. Unde mai sunt paleți cu aceeași marfă, bifa de lângă îl pune pe toți dintr-o dată."
                   : "Prețul îl pune cine face intrările în depozit."
               }
               <a href="/stocuri/ct-park/paleti${cauta ? "?q=" + encodeURIComponent(cauta) : ""}">Arată toți paleții</a>
               ${
                 poatePret
                   ? `<form method="post" action="/stocuri/ct-park/paleti/completeaza-preturi" class="inline-form" style="margin-top:8px;display:block" data-completeaza-preturi>
                        <button class="btn" type="submit">Completează prețurile din ce știe ERP-ul</button>
                        <span style="font-size:12px;color:var(--text-muted)">Ia prețul din recepție, din rețetă, de pe alt palet cu aceeași marfă, din ultima recepție sau comandă la furnizor ori de pe fișa produsului — doar pe aceeași unitate de măsură. Prețurile puse așa sunt marcate „estimat”. Ce scrie omul nu se atinge.</span>
                      </form>`
                   : ""
               }
               ${
                 deMana.length
                   ? `<details style="margin-top:8px" data-preturi-de-mana><summary style="cursor:pointer;font-size:13px">${deMana.length} ${deMana.length === 1 ? "produs rămâne" : "produse rămân"} de pus de mână — de ce</summary>
                        <ul style="font-size:12.5px;margin:6px 0 0 18px">${deMana.slice(0, 60).map((x) => `<li><a href="/stocuri/ct-park/paleti?fara_pret=1&q=${encodeURIComponent(String(x.denumire || "").slice(0, 80))}">${esc(x.denumire)}</a> — ${esc(x.motiv)}</li>`).join("")}</ul>
                      </details>`
                   : ""
               }
             </div>`
          : ""
      }
      ${
        faraNumeDoar
          ? `<div class="detail-box" style="border-left:4px solid var(--warn);margin-bottom:10px">
               <strong>Paleții din depozit fără denumirea mărfii.</strong>
               ${poatePret ? "Deschide fiecare palet și scrie ce marfă e pe el, la „Corectează marfa de pe palet”." : "Denumirea o scrie cine face intrările în depozit."}
               <a href="/stocuri/ct-park/paleti${cauta ? "?q=" + encodeURIComponent(cauta) : ""}">Arată toți paleții</a>
             </div>`
          : ""
      }
      <form class="filtre" method="get" action="/stocuri/ct-park/paleti">
        ${toate && !faraPretDoar && !faraNumeDoar ? '<input type="hidden" name="toate" value="1">' : ""}
        ${faraPretDoar ? '<input type="hidden" name="fara_pret" value="1">' : ""}
        ${faraNumeDoar ? '<input type="hidden" name="fara_nume" value="1">' : ""}
        ${dupaValoare ? '<input type="hidden" name="ordine" value="valoare">' : ""}
        <input type="search" name="q" id="cauta-paleti" value="${esc(cauta)}" placeholder="Caută după denumire (merge și codul paletului sau lotul)…" style="min-width:340px" autocomplete="off">
        <button class="btn small" type="submit">Caută</button>
        ${cauta ? `<a class="btn secondary small" href="/stocuri/ct-park/paleti${toate ? "?toate=1" : ""}">Arată tot</a>` : ""}
        <span id="cate-paleti" style="font-size:13px;color:var(--text-muted)">${cauta ? `${paleti.length} ${paleti.length === 1 ? "palet găsit" : "paleți găsiți"} pentru „${esc(cauta)}”${paleti.length === 400 ? " (primii 400)" : ""}` : ""}</span>
      </form>
      <div class="cards">
        <div class="card"><div class="label">${cauta ? "Paleți găsiți, în depozit" : "Paleți în depozit"}</div><div class="value">${inDepozit.length}</div>
          ${
            faraNume
              ? `<div class="mic">${faraNume} ${faraNume === 1 ? "palet n-are" : "paleți n-au"} denumirea mărfii${
                  faraNumeDoar ? "" : ` — <a href="/stocuri/ct-park/paleti?fara_nume=1" id="arata-fara-nume">${faraNume === 1 ? "arată-l" : "arată-i"}</a>`
                }</div>`
              : ""
          }</div>
        <div class="card"><div class="label">${cauta ? "Valoarea lor" : "Valoarea stocului"}</div>
          <div class="value">${valoare.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei</div>
          <div class="mic">${
            faraPret
              ? `${faraPret} ${faraPret === 1 ? "palet n-are" : "paleți n-au"} preț la intrare, deci nu ${faraPret === 1 ? "e" : "sunt"} la socoteală${
                  faraPretDoar ? "" : ` — <a href="/stocuri/ct-park/paleti?fara_pret=1" id="arata-fara-pret">${faraPret === 1 ? "arată-l și pune prețul" : "arată-i și pune prețurile"}</a>`
                }`
              : "toți paleții au preț la intrare"
          }</div>
          <div class="mic">${
            dupaValoare
              ? `cei mai scumpi întâi — <a href="/stocuri/ct-park/paleti${faraPretDoar ? "?fara_pret=1" : ""}">în ordinea intrării</a>`
              : `<a href="/stocuri/ct-park/paleti?ordine=valoare">cei mai scumpi întâi</a>, ca să se vadă un preț greșit`
          }</div></div>
      </div>
      ${
        poatePret
          ? `<div class="detail-box" id="moneda-preturi" style="margin-bottom:10px;max-width:760px">
               <strong>Moneda prețurilor pe care le scrii în listă.</strong> Dacă factura furnizorului e în euro sau dolari, alege moneda aici:
               prețul se trece în lei la cursul ales și așa rămâne pe palet.
               <div style="margin-top:8px">${PV.camp({}, { eticheta: "Prețurile din listă sunt în" })}</div>
             </div>`
          : ""
      }
      <style>
        .pret-palet { display:flex; flex-wrap:wrap; gap:4px 6px; align-items:center; margin:0; }
        .pret-palet input[type="text"] { width:92px; }
        .pret-palet label { display:flex; gap:4px; align-items:center; margin:0; font-size:11px; color:var(--text-muted); flex-basis:100%; }
        .pret-schimba summary { cursor:pointer; font-size:11px; color:var(--text-muted); }
        .pret-schimba[open] summary { margin-bottom:4px; }
      </style>
      ${table(
        ["Cod", "Marfă", "Cantitate", "Lot", "Categorie", "Adresă", "Intrată", "Valoare", "Stare", ""],
        paleti.map((p) => [
          `<a href="/stocuri/ct-park/palet/${p.id}">${esc(p.cod)}</a>`,
          (p.produs_id
            ? `<a href="/produse/${p.produs_id}">${esc(p.produs || "—")}</a>`
            : String(p.produs_text || "").trim()
              ? esc(p.produs_text)
              : p.data_iesire
                ? "—"
                : `<span class="badge galben">fără denumire</span>${poatePret ? ` <a class="mic" href="/stocuri/ct-park/palet/${p.id}#corecteaza">scrie-o</a>` : ""}`) + deCautat(p),
          nr(p.cantitate) ? nr(p.cantitate).toLocaleString("ro-RO") + " " + esc(p.um || "") : "—",
          esc(p.lot || "—"),
          pastila(p.categorie) || "—",
          (ha.get(Number(p.id)) || []).map((a) => esc(a)).join(" ") || '<span class="badge gri">fără loc</span>',
          esc(p.data_intrare),
          // Valoarea și „fără preț" vin din liniile paletului (sqlValoarePalet,
          // sqlFaraPret): un palet cu mai multe produse poate avea preț pe
          // unele și pe altele nu.
          (nr(p.valoare_palet) > 0 || nr(p.fara_pret) !== 1
            ? `${nr(p.valoare_palet).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei${
                nr(p.pret_unitar) && nr(p.linii_marfa) <= 1
                  ? `<div class="mic" style="color:var(--text-muted)">${nr(p.pret_unitar).toLocaleString("ro-RO", { maximumFractionDigits: 6 })} / ${esc(p.um || "UM")}</div>`
                  : ""
              }${nr(p.fara_pret) === 1 ? '<div class="mic" style="color:var(--warn,#b5760b)">o parte fără preț</div>' : ""}`
            : "") + (formularPret(p) || (nr(p.fara_pret) === 1 && !(nr(p.valoare_palet) > 0) ? `<span style="color:var(--text-muted)">fără preț</span>` : "")),
          p.data_iesire ? `<span class="badge gri">scoasă ${esc(p.data_iesire)}</span>` : '<span class="badge verde">în depozit</span>',
          `<a class="btn small secondary" href="/stocuri/ct-park/etichete?paleti=${p.id}" target="_blank">Etichetă</a>${
            !p.data_iesire && poatePret ? `<div><a class="mic" href="/stocuri/ct-park/palet/${p.id}#corecteaza">corectează</a></div>` : ""
          }`,
        ])
      )}
      ${faraPretDoar && !cauta && !paleti.length ? "<p>Toți paleții din depozit au preț la intrare.</p>" : ""}
      ${faraNumeDoar && !cauta && !paleti.length ? "<p>Toți paleții din depozit au denumirea mărfii.</p>" : ""}
      ${cauta && !paleti.length ? `<p>Niciun palet${toate ? "" : " în depozit"} cu „${esc(cauta)}” în denumire, cod sau lot.${toate ? "" : ` <a href="/stocuri/ct-park/paleti?toate=1&q=${encodeURIComponent(cauta)}">Caută și printre cei scoși</a>.`}</p>` : ""}
      <p style="font-size:12px;color:var(--text-muted)">
        ${toate ? `<a href="/stocuri/ct-park/paleti${cauta ? "?q=" + encodeURIComponent(cauta) : ""}">Doar paleții din depozit</a>` : `<a href="/stocuri/ct-park/paleti?toate=1${cauta ? "&q=" + encodeURIComponent(cauta) : ""}">Arată și paleții scoși</a>`}
      </p>
      <script>
      // Pe măsură ce scrii, rândurile de pe pagină se filtrează pe loc; Enter
      // (sau „Caută") caută în tot depozitul, și dincolo de primii 400.
      (function () {
        var camp = document.getElementById("cauta-paleti"), cate = document.getElementById("cate-paleti");
        if (!camp) return;
        var randuri = [].slice.call(document.querySelectorAll("table.table tbody tr"));
        function fara(t) { return String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
        var texte = randuri.map(function (r) { return fara(r.textContent); });
        var initial = cate ? cate.textContent : "";
        camp.addEventListener("input", function () {
          var cuvinte = fara(camp.value).split(/\\s+/).filter(Boolean), n = 0;
          for (var i = 0; i < randuri.length; i++) {
            var ok = true;
            for (var j = 0; j < cuvinte.length; j++) if (texte[i].indexOf(cuvinte[j]) === -1) { ok = false; break; }
            randuri[i].style.display = ok ? "" : "none";
            if (ok) n++;
          }
          if (cate) cate.textContent = cuvinte.length ? n + " din " + randuri.length + " de pe pagină — Enter caută în tot depozitul" : initial;
        });
      })();
      </script>
      ${poatePret ? PV.script(await PV.bnrAzi(require("./curs").laZiua)) : ""}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Paleți în CT-Park", active: "/stocuri/ct-park", body }));
  });

  // ---- Intrare marfă -----------------------------------------------------
  // Formularul e o listă de paleți: pe fiecare rând locul (rând, nivel, câmp,
  // poziție), câte locuri ocupă, câți paleți la fel și cât pe palet. Venit de
  // pe hartă, rândurile sunt deja completate cu locurile alese. Planul — ce
  // palet pe ce loc — îl face lib/ct-intrare.js; comentariul de acolo spune
  // de ce arată așa.
  router.get("/stocuri/ct-park/intrare", async (ctx) => {
    const randuri = await sumarRanduri();
    // Venit din recepție: marfa, cantitatea, lotul, prețul și furnizorul se
    // știu deja — omul spune doar unde o pune.
    // Sau dintr-o cerere a depozitului (marfă gata din producție, ori una
    // marcată „intrată în stoc" fără loc) — lib/gata-productie.js.
    const pre =
      (await dinReceptie(nr(ctx.query.receptie_linie))) ||
      (nr(ctx.query.aprovizionare) ? await require("../lib/gata-productie").cerere(nr(ctx.query.aprovizionare)) : null);
    // Furnizorii, ca să se poată alege la recepție de unde a venit marfa.
    // Fără asta, „de la cine e paletul ăsta" se poate doar deduce din facturi.
    const furnizori = await db
      .prepare("SELECT id, nume FROM parteneri WHERE tip = 'furnizor' ORDER BY nume")
      .all()
      .catch(() => []);
    const cauta = String(ctx.query.q || "").trim();
    let gasite = [];
    if (cauta) {
      gasite = await db
        .prepare(`SELECT id, cod, denumire, unitate_masura, ${COLOANE_COST} FROM produse WHERE activ = 1 AND (denumire ILIKE ? OR cod ILIKE ?) ORDER BY denumire LIMIT 40`)
        .all(`%${cauta}%`, `%${cauta}%`);
    }
    // Prețul propus: din recepție sau de pe produs (pretStiut). La produsele
    // găsite prin căutare îl poartă fiecare buton, iar pagina îl scrie când e
    // ales produsul.
    const prePret = pre ? await pretStiut({ receptie_linie_id: pre.linie_id, produs_id: pre.produs_id }) : null;
    // Marfa făcută de noi, fără cost pe produs: prețul nu se cere (vezi regula).
    const pretLaAlegere = Boolean(pre && !prePret && (await dinProductiaNoastra({ receptie_linie_id: pre.linie_id, aprovizionare_id: pre.aprovizionare_id })));

    if (!randuri.length) return redirect(ctx.res, "/stocuri/ct-park");

    // Locurile arătate cu degetul pe harta rândului. „locuri" e forma bună,
    // lipită cu virgula de JS-ul hărții. „loc" e plasa de siguranță: dacă
    // JS-ul n-a apucat să ruleze, parserul lasă măcar ultima căsuță bifată.
    const aleseDinHarta = String(ctx.query.locuri || ctx.query.loc || "")
      .split(",").map((x) => parseInt(x, 10)).filter(Boolean);
    let locuriAlese = [];
    if (aleseDinHarta.length) {
      locuriAlese = await db
        .prepare(
          `SELECT l.*, r.numar AS rand_numar FROM ct_locuri l JOIN ct_randuri r ON r.id = l.rand_id
            WHERE l.id IN (${aleseDinHarta.map(() => "?").join(",")})
            ORDER BY l.nivel, l.camp, l.pozitie`
        )
        .all(...aleseDinHarta)
        .catch(() => []);
    }
    // Locurile lipite alese pe hartă sunt un palet lat — exact ce spune bara
    // de pe hartă când le bifezi. Cu „separat=1" fiecare loc e paletul lui:
    // două paleți normali, unul lângă altul, sunt la fel de des ca unul lat.
    const separat = String(ctx.query.separat || "") === "1";
    const grupuriHarta = CI.grupeazaLocuri(locuriAlese, CI.MAX_LATIME, separat);
    const cuLipite = CI.grupeazaLocuri(locuriAlese, CI.MAX_LATIME, false).some((g) => g.length > 1);
    const adresaPagina = (extra) =>
      "/stocuri/ct-park/intrare?" +
      new URLSearchParams(
        Object.assign(
          { locuri: aleseDinHarta.join(",") },
          ctx.query.rand ? { rand: String(ctx.query.rand) } : {},
          cauta ? { q: cauta } : {},
          pre && pre.linie_id ? { receptie_linie: String(pre.linie_id) } : {},
          pre && pre.aprovizionare_id ? { aprovizionare: String(pre.aprovizionare_id) } : {},
          extra
        )
      ).toString();

    const optRand = (selectat) =>
      `<option value="">oriunde</option>` +
      randuri
        .map((r) => `<option value="${r.id}"${String(selectat || "") === String(r.id) ? " selected" : ""}>${r.numar}${r.eticheta ? " · " + esc(r.eticheta) : ""} (${r.locuri - r.ocupate} libere)</option>`)
        .join("");
    const celulaCantitate = `<td data-eticheta="Cantitate pe palet"><input class="ct-in-cant" type="text" inputmode="decimal" name="loc_cantitate[]" placeholder="cât" aria-label="Cantitate pe palet"></td>`;
    const celulaScoate = `<td data-eticheta=""><button type="button" class="link-btn danger palet-scoate" title="Scoate rândul">×</button></td>`;
    // Un palet ales pe hartă: locul se vede, dar nu se mai scrie — se schimbă
    // de pe hartă, ca să nu existe două adevăruri despre același loc.
    const randDinHarta = (g) => {
      const l = g[0];
      return `<tr class="palet-rand din-harta">
          <td data-eticheta="Rând"><input type="hidden" name="loc_ids[]" value="${g.map((x) => x.id).join(",")}">
              <input type="hidden" name="loc_rand[]" value="${l.rand_id}">
              <input class="ct-in-loc" readonly value="${esc(String(l.rand_numar))}" aria-label="Rând"></td>
          <td data-eticheta="Nivel"><input class="ct-in-loc" readonly name="loc_nivel[]" value="${esc(String(l.nivel))}" aria-label="Nivel"></td>
          <td data-eticheta="Câmp"><input class="ct-in-loc" readonly name="loc_camp[]" value="${esc(String(l.camp))}" aria-label="Câmp"></td>
          <td data-eticheta="Poziție"><input class="ct-in-loc" readonly name="loc_pozitie[]" value="${esc(String(l.pozitie))}" aria-label="Poziție"></td>
          <td data-eticheta="Ocupă"><input type="hidden" name="loc_latime[]" value="${g.length}">${g.length === 1 ? "1 loc" : `${g.length} locuri`}
              <br><span class="mic">${g.map((x) => esc(x.adresa)).join(" + ")}</span></td>
          <td data-eticheta="Paleți"><input type="hidden" name="loc_paleti[]" value="1">1</td>
          ${celulaCantitate}
          ${celulaScoate}
        </tr>`;
    };
    // Un palet scris de mână: locul complet = fix acolo; gol = caută ERP-ul.
    const randScris = (randSelectat) => `<tr class="palet-rand">
        <td data-eticheta="Rând"><input type="hidden" name="loc_ids[]" value="">
            <select name="loc_rand[]" aria-label="Rând">${optRand(randSelectat)}</select></td>
        <td data-eticheta="Nivel"><input class="ct-in-loc" type="text" inputmode="numeric" name="loc_nivel[]" placeholder="—" aria-label="Nivel"></td>
        <td data-eticheta="Câmp"><input class="ct-in-loc" type="text" inputmode="numeric" name="loc_camp[]" placeholder="—" aria-label="Câmp"></td>
        <td data-eticheta="Poziție"><input class="ct-in-loc" type="text" inputmode="numeric" name="loc_pozitie[]" placeholder="—" aria-label="Poziție"></td>
        <td data-eticheta="Ocupă"><select name="loc_latime[]" aria-label="Câte locuri ocupă">
              <option value="1">1 loc</option><option value="2">2 locuri</option><option value="3">3 locuri</option>
            </select></td>
        <td data-eticheta="Paleți"><input class="ct-in-pal" type="text" inputmode="numeric" name="loc_paleti[]" value="1" aria-label="Câți paleți"></td>
        ${celulaCantitate}
        ${celulaScoate}
      </tr>`;
    let randuriTabel = grupuriHarta.length ? grupuriHarta.map(randDinHarta).join("") : randScris(ctx.query.rand);
    // Cât mai e de pus din recepție intră pe primul palet; restul îl împarte omul.
    // Venit din alocarea pe cantități („Gata din producție"): doar partea
    // aleasă pentru raft, restul rămâne în listă.
    // Cât se pune acum pe raft: ce a rămas din rând sau partea aleasă la
    // „Alocă pe cantități". Partea aleasă nu trece de ce a rămas decât dacă
    // omul a bifat acolo „a venit mai mult" (peste=1).
    const dinAlocare = nr(ctx.query.cantitate);
    const deRaft = pre && dinAlocare > 0 ? (String(ctx.query.peste || "") === "1" ? dinAlocare : Math.min(dinAlocare, pre.ramas)) : pre ? pre.ramas : 0;
    if (pre && deRaft > 0) {
      randuriTabel = randuriTabel.replace(
        'name="loc_cantitate[]" placeholder="cât"',
        `name="loc_cantitate[]" value="${esc(String(deRaft).replace(".", ","))}" placeholder="cât"`
      );
    }

    const body = `
      ${subtabs("/stocuri/ct-park/intrare", ctx.user)}
      <h1 style="margin:6px 0 2px">Intrare marfă în CT-Park</h1>
      ${pre ? "" : await require("./gata-productie").sectiune(ctx.user, ctx.query)}
      ${
        pre && pre.aprovizionare_id
          ? `<div class="detail-box" style="border-left:4px solid var(--success,#1a7f37);margin-bottom:14px">
               Din ${esc(pre.numar)} (${pre.sursa === "productie" ? "gata din producție" : "de la furnizor"}):
               <strong>${esc(pre.denumire || "marfă")}</strong> — ${esc(String(pre.primit))} ${esc(pre.um)},
               ${pre.pus ? `alocate deja ${esc(String(pre.pus))}, ` : ""}de pus acum: <strong>${esc(String(pre.ramas))} ${esc(pre.um)}</strong>.${deRaft > 0 && deRaft < pre.ramas - 0.0005 ? ` Pe raft pui acum <strong>${esc(String(deRaft))} ${esc(pre.um)}</strong>; restul rămâne în „Gata din producție”.` : ""}
               ${pre.ramas > 0 ? "" : '<br><span class="badge galben">Tot ce era pe cererea asta are deja palet. Ce adaugi acum intră în plus.</span>'}
               <p style="margin:6px 0 0;font-size:12px;color:var(--text-muted)">Spune unde se pune (sau nimic, și ERP-ul propune locuri libere). Paletul rămâne legat de cerere, iar comanda clientului merge mai departe singură.</p>
             </div>`
          : ""
      }
      ${
        pre && pre.linie_id
          ? `<div class="detail-box" style="border-left:4px solid var(--success,#1a7f37);margin-bottom:14px">
               Din recepția <a href="/depozit/receptie/${pre.receptie_id}">${esc(pre.numar)}</a>:
               <strong>${esc(pre.denumire || "marfă")}</strong> — au venit ${esc(String(pre.primit))} ${esc(pre.um)},
               ${pre.pus ? `pe raft sunt deja ${esc(String(pre.pus))}, ` : ""}de pus acum: <strong>${esc(String(pre.ramas))} ${esc(pre.um)}</strong>.${deRaft > 0 && deRaft < pre.ramas - 0.0005 ? ` Pe raft pui acum <strong>${esc(String(deRaft))} ${esc(pre.um)}</strong>; restul rămâne ${pre.sursa === "productie" ? "în „Gata din producție”" : "de alocat, în lista de sus din Intrare marfă"}.` : ""}${
                 deRaft > pre.ramas + 0.0005 && pre.ramas > 0
                   ? ` Pe raft pui acum <strong>${esc(String(deRaft))} ${esc(pre.um)}</strong>, mai mult decât a rămas din rând: recepția ia cantitatea de pe paleți.`
                   : ""
               }
               ${pre.ramas > 0 ? "" : '<br><span class="badge galben">Tot ce a venit pe rândul ăsta e deja pus. Ce adaugi acum intră în plus, iar recepția ia cantitatea de pe paleți.</span>'}
               <p style="margin:6px 0 0;font-size:12px;color:var(--text-muted)">Spune unde se pune: rândul, nivelul, câmpul și poziția (sau doar rândul, ori nimic, și ERP-ul propune locuri libere). Paletul rămâne legat de recepție.</p>
             </div>`
          : ""
      }
      ${
        locuriAlese.length
          ? `<div class="detail-box" style="border-left:4px solid var(--accent,#2f6fde);margin-bottom:14px">
               <strong>${locuriAlese.length === 1 ? "Locul ales" : locuriAlese.length + " locuri alese"} de pe hartă:</strong>
               ${locuriAlese.map((l) => `<span class="badge albastru">${esc(l.adresa)}</span>`).join(" ")}
               <p style="margin:8px 0 0;font-size:12px;color:var(--text-muted)">
                 Marfa se pune fix aici — ERP-ul nu mai caută altundeva. Scrie mai jos ce intră și cât pe fiecare palet.
                 <a href="/stocuri/ct-park/rand/${locuriAlese[0].rand_id}">Înapoi la hartă</a> dacă vrei alte locuri.
                 ${
                   cuLipite
                     ? separat
                       ? `· <a href="${esc(adresaPagina({}))}">Fă din locurile lipite un palet lat</a>`
                       : `· Locurile lipite sunt un palet lat. <a href="${esc(adresaPagina({ separat: "1" }))}">Pune câte un palet pe fiecare loc</a>`
                     : ""
                 }
               </p>
             </div>`
          : `<p style="margin:0 0 14px;color:var(--text-muted);font-size:13px">
               Scrie ce intră, apoi câte un rând pe palet: unde se pune și cât e pe el. Locul îl poți scrie de mână,
               îl poți alege pe <a href="/stocuri/ct-park">hartă</a>, sau îl lași gol și ERP-ul îți propune locuri libere.
             </p>`
      }

      <form class="filtre" method="get" action="/stocuri/ct-park/intrare">
        <input type="search" name="q" value="${esc(cauta)}" placeholder="Caută produsul în catalog…" style="min-width:280px">
        ${ctx.query.rand ? `<input type="hidden" name="rand" value="${esc(String(ctx.query.rand))}">` : ""}
        ${aleseDinHarta.length ? `<input type="hidden" name="locuri" value="${esc(aleseDinHarta.join(","))}">` : ""}
        ${pre && pre.linie_id ? `<input type="hidden" name="receptie_linie" value="${pre.linie_id}">` : ""}
        ${pre && pre.aprovizionare_id ? `<input type="hidden" name="aprovizionare" value="${pre.aprovizionare_id}">` : ""}
        ${separat ? `<input type="hidden" name="separat" value="1">` : ""}
        <button class="btn small" type="submit">Caută</button>
      </form>

      <form class="form" method="post" action="/stocuri/ct-park/intrare" style="max-width:980px">
        <h2 style="margin:4px 0 8px;font-size:16px">Ce intră</h2>
        ${pre && pre.linie_id ? `<input type="hidden" name="receptie_id" value="${pre.receptie_id}"><input type="hidden" name="receptie_linie_id" value="${pre.linie_id}">` : ""}
        ${pre && pre.aprovizionare_id ? `<input type="hidden" name="aprovizionare_id" value="${pre.aprovizionare_id}">` : ""}
        ${
          pre && pre.produs_id && !gasite.length
            ? `<div class="field"><span>${pre.aprovizionare_id ? "Produsul cererii" : "Produsul din recepție"}</span>
                 <label style="display:flex;gap:8px;align-items:center;margin:0;font-size:13px">
                   <input type="radio" name="produs_id" value="${pre.produs_id}" checked> ${esc(pre.denumire)}
                 </label></div>`
            : ""
        }
        ${
          gasite.length
            ? `<div class="field"><span>Produsul găsit</span>
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px;max-height:260px;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:8px">
                  ${gasite
                    .map(
                      (p) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:0;font-size:13px">
                        <input type="radio" name="produs_id" value="${p.id}" data-um="${esc(p.unitate_masura || "")}"${
                          costDinProdus(p) ? ` data-pret="${esc(scriePret(costDinProdus(p).pret))}" data-pret-sursa="${esc(costDinProdus(p).sursa)}"` : ""
                        }>
                        <span>${esc(p.denumire)}<br><span style="color:var(--text-muted);font-size:11px">${esc(p.cod || "fără cod")} · ${esc(p.unitate_masura || "")}</span></span>
                      </label>`
                    )
                    .join("")}
                </div></div>`
            : cauta
              ? `<p style="color:var(--text-muted)">Niciun produs care să semene cu „${esc(cauta)}". Scrie denumirea liber mai jos.</p>`
              : ""
        }
        <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:14px">
          <label class="field">…sau denumirea scrisă liber<input name="produs_text" id="marfa-text" placeholder="folie stretch 23µ reciclat" value="${esc(pre ? pre.produs_text : "")}"></label>
          <label class="field">UM<input name="um" placeholder="kg" value="${esc(pre ? pre.um : "")}"></label>
          <label class="field">Preț de intrare (<span data-pv-um>lei</span> / UM)${pretLaAlegere ? "" : " — obligatoriu"}<input type="text" inputmode="decimal" name="pret_unitar" id="pret-intrare" data-pv-pret${pretLaAlegere ? "" : " required"} placeholder="ex. 7,35"
            value="${esc(prePret ? scriePret(prePret.pret) : "")}"${prePret ? ' data-propus="1"' : ""}></label>
        </div>
        ${PV.camp({}, { eticheta: "Prețul e scris în" })}
        <p class="explic" style="margin-top:-6px">
          <strong id="pret-de-unde">${
            prePret
              ? `Propus: ${esc(prePret.sursa)}. Îl poți schimba.`
              : pretLaAlegere
                ? "Marfă făcută de noi, iar produsul n-are încă un cost în ERP (rețetă cu costuri). Scrie-l dacă îl știi; altfel paletul intră fără preț și îl pune biroul, din Paleți în depozit."
                : pre
                  ? "ERP-ul nu știe prețul mărfii ăsteia: scrie-l de pe factura sau avizul furnizorului."
                  : "Scrie prețul de pe factura sau avizul furnizorului. La un produs ales din catalog, ERP-ul îl propune dacă îl știe."
          }</strong>
          Prețul rămâne lipit de paletul ăsta: din el iese valoarea stocului, iar când marfa pleacă, pleacă cu costul
          cu care a intrat — ăsta e rostul lui FIFO. Fără preț, marfa nu mai intră în depozit.
          Dacă factura furnizorului e în euro sau dolari, alege moneda și scrie prețul de pe factură: pe palet rămâne în lei,
          la cursul BNR al zilei sau la cel scris de tine, iar cursul nu se mai schimbă după aceea.
        </p>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:14px">
          <label class="field">Furnizor
            <select name="furnizor_id">
              <option value="">— nu știu acum —</option>
              ${
                // Furnizorul ales în producție poate fi o firmă trecută „ambele"
                // (client și furnizor), care nu e în lista de mai jos: îl punem
                // în față, ales, ca paletul să nu-l piardă.
                pre && pre.furnizor_id && !(furnizori || []).some((f) => Number(f.id) === Number(pre.furnizor_id))
                  ? `<option value="${esc(String(pre.furnizor_id))}" selected>${esc(pre.furnizor_nume || "furnizor #" + pre.furnizor_id)}</option>`
                  : ""
              }
              ${(furnizori || []).map((f) => `<option value="${f.id}"${pre && pre.furnizor_id === Number(f.id) ? " selected" : ""}>${esc(f.nume)}</option>`).join("")}
            </select>
          </label>
          <label class="field">…sau scris liber<input name="furnizor_text" placeholder="dacă nu e în listă" value="${esc(pre ? pre.furnizor_text || "" : "")}"></label>
          <label class="field">Lot<input name="lot" value="${esc(pre ? pre.lot : "")}"></label>
          <label class="field">Categorie
            <select name="categorie">
              <option value="">—</option>
              ${CATEGORII.map((c) => `<option value="${esc(c)}"${pre && pre.categorie === c ? " selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </label>
        </div>

        <h2 style="margin:14px 0 4px;font-size:16px">Unde se pune și cât</h2>
        <p style="margin:0 0 8px;font-size:12px;color:var(--text-muted)">
          Câte un rând pe palet. Locul complet (rând, nivel, câmp, poziție) = paletul merge fix acolo.
          Doar rândul = oriunde e liber în rândul ăla. Nimic = ERP-ul propune locuri libere înainte să salveze.
          „Ocupă" e lățimea mărfii: 2 sau 3 locuri lipite, în același câmp.
        </p>
        <div style="overflow-x:auto">
          <table class="table paleti-intrare">
            <thead><tr><th>Rând</th><th>Nivel</th><th>Câmp</th><th>Poziție</th><th>Ocupă</th><th>Paleți</th><th>Cantitate pe palet</th><th></th></tr></thead>
            <tbody id="paleti-intrare">${randuriTabel}</tbody>
          </table>
        </div>
        <template id="palet-sablon">${randScris(locuriAlese.length ? locuriAlese[0].rand_id : ctx.query.rand)}</template>
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:6px 0 10px">
          <button type="button" class="btn small secondary" id="palet-adauga">+ încă un palet</button>
          <span style="font-size:13px">Total: <strong id="total-intrare">—</strong></span>
          <span style="font-size:13px">Valoarea intrării: <strong id="valoare-intrare">—</strong></span>
        </div>
        <label class="field">Observații<input name="observatii"></label>
        <div class="form-actions"><button class="btn" type="submit">Adaugă marfă</button></div>
      </form>
      <style>
        .paleti-intrare input.ct-in-loc { width:64px; }
        .paleti-intrare input.ct-in-pal { width:56px; }
        .paleti-intrare input.ct-in-cant { width:110px; }
        .paleti-intrare input[readonly] { background:var(--bg-subtle,#f3f5f8); border-color:transparent; }
        .paleti-intrare .mic { font-size:11px; color:var(--text-muted); }
        /* Pe telefon fiecare palet e o cartelă: rândul pe toată lățimea, apoi
           nivel/câmp/poziție pe un rând și ocupă/paleți/cantitate pe altul —
           opt coloane nu încap pe 360 px, iar tabelul împins cu degetul
           ascunde exact cantitatea. */
        @media (max-width: 760px) {
          .paleti-intrare, .paleti-intrare tbody, .paleti-intrare td { display:block; width:100%; min-width:0; }
          .paleti-intrare thead { display:none; }
          .paleti-intrare tr.palet-rand {
            display:grid; grid-template-columns:1fr 1fr 1fr; gap:4px 8px;
            border:1px solid var(--border,#e1e4e9); border-radius:10px; padding:10px 12px; margin-bottom:10px;
            background:var(--surface,#fff);
          }
          .paleti-intrare td { border:0 !important; padding:2px 0 !important; }
          .paleti-intrare td::before { content:attr(data-eticheta); display:block; font-size:11px; color:var(--text-muted); }
          .paleti-intrare td[data-eticheta="Rând"], .paleti-intrare td[data-eticheta=""] { grid-column:1 / -1; }
          .paleti-intrare td[data-eticheta=""] { text-align:right; }
          .paleti-intrare input.ct-in-loc, .paleti-intrare input.ct-in-pal, .paleti-intrare input.ct-in-cant, .paleti-intrare select { width:100%; }
        }
      </style>
      ${PV.script(await PV.bnrAzi(require("./curs").laZiua))}
      <script>
      (function () {
        var tb = document.getElementById("paleti-intrare");
        var sablon = document.getElementById("palet-sablon");
        var tot = document.getElementById("total-intrare");
        var um = document.querySelector('input[name="um"]');
        function cif(v) { v = String(v || "").trim().replace(",", "."); if (!v) return null; var x = Number(v); return isFinite(x) ? x : null; }
        var pret = document.getElementById("pret-intrare");
        var deUnde = document.getElementById("pret-de-unde");
        var val = document.getElementById("valoare-intrare");
        // Moneda prețului (lib/pret-valuta.js): cu câți lei se înmulțește
        // prețul scris. 1 la lei; NaN când cursul nu se știe încă.
        var moneda = document.querySelector("[data-pv-moneda]");
        function cursPret() {
          if (!moneda || moneda.value === "RON") return 1;
          var c = cif((document.querySelector("[data-pv-valoare]") || {}).value);
          if (c !== null) return c > 0 ? c : NaN;
          var b = (window.PV_BNR || {})[moneda.value];
          return b ? b.valoare : NaN;
        }
        function total() {
          var s = 0, are = false;
          tb.querySelectorAll("tr.palet-rand").forEach(function (tr) {
            var q = cif((tr.querySelector('[name="loc_cantitate[]"]') || {}).value);
            var p = cif((tr.querySelector('[name="loc_paleti[]"]') || {}).value) || 1;
            if (q !== null) { s += q * p; are = true; }
          });
          tot.textContent = are ? s.toLocaleString("ro-RO", { maximumFractionDigits: 3 }) + (um && um.value ? " " + um.value : "") : "—";
          // Valoarea se vede înainte de salvare: un preț pe mia de bucăți,
          // scris la o marfă numărată în bucăți, sare în ochi aici.
          var pr = pret ? cif(pret.value) : null;
          var k = cursPret();
          if (val) val.textContent = are && pr !== null && pr > 0 && !isNaN(k) ? (s * pr * k).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " lei" : "—";
        }
        // Prețul propus de ERP e în lei. Pe altă monedă nu mai are ce căuta în
        // câmp: ar intra drept euro.
        if (moneda) {
          moneda.addEventListener("change", function () {
            if (pret && moneda.value !== "RON" && pret.getAttribute("data-propus") === "1") {
              pret.value = "";
              pret.removeAttribute("data-propus");
              pret.dispatchEvent(new Event("input", { bubbles: true }));
              if (deUnde) deUnde.textContent = "Prețul propus de ERP era în lei. Scrie prețul în " + moneda.value + ", de pe factura furnizorului.";
            }
            total();
          });
          var campCurs = document.querySelector("[data-pv-valoare]");
          if (campCurs) campCurs.addEventListener("input", total);
        }
        // Fără denumire nu intră: ori un produs ales din catalog, ori numele
        // scris. Căsuța de nume e obligatorie doar cât nu e ales niciun produs.
        var numeMarfa = document.getElementById("marfa-text");
        function cereNume() {
          if (!numeMarfa) return;
          var ales = document.querySelector('input[name="produs_id"]:checked');
          var gol = !String(numeMarfa.value || "").trim();
          numeMarfa.required = !ales;
          numeMarfa.setCustomValidity(!ales && gol ? "Alege produsul din catalog sau scrie aici denumirea mărfii." : "");
        }
        if (numeMarfa) {
          numeMarfa.addEventListener("input", cereNume);
          document.querySelectorAll('input[name="produs_id"]').forEach(function (r) { r.addEventListener("change", cereNume); });
          cereNume();
        }
        if (pret) pret.addEventListener("input", function () {
          // Ce scrie omul nu mai e propunerea ERP-ului.
          pret.removeAttribute("data-propus");
          total();
        });
        document.getElementById("palet-adauga").addEventListener("click", function () {
          tb.appendChild(sablon.content.cloneNode(true));
          total();
        });
        tb.addEventListener("click", function (ev) {
          var b = ev.target.closest(".palet-scoate");
          if (!b) return;
          if (tb.querySelectorAll("tr.palet-rand").length <= 1) return;
          b.closest("tr").remove();
          total();
        });
        tb.addEventListener("input", total);
        if (um) um.addEventListener("input", total);
        // UM-ul produsului ales din catalog, dacă omul n-a scris altul.
        document.addEventListener("change", function (ev) {
          if (ev.target.name !== "produs_id") return;
          // Unitatea e cea din fișa produsului; se schimbă doar din Produse.
          var umP = ev.target.getAttribute("data-um") || "";
          if (um && umP) { um.value = umP; um.readOnly = true; um.style.background = "var(--bg-subtle,#f2f4f7)"; um.title = "Unitatea vine din fișa produsului; se schimbă doar din Produse."; }
          else if (um) { um.readOnly = false; um.style.background = ""; }
          // Prețul produsului ales, dacă omul n-a scris unul al lui. E în lei:
          // se propune doar cât prețul se scrie în lei.
          if (pret && (!moneda || moneda.value === "RON") && (!pret.value || pret.getAttribute("data-propus") === "1")) {
            var p = ev.target.getAttribute("data-pret") || "";
            pret.value = p;
            if (p) pret.setAttribute("data-propus", "1"); else pret.removeAttribute("data-propus");
            if (deUnde) deUnde.textContent = p
              ? "Propus: " + ev.target.getAttribute("data-pret-sursa") + ". Îl poți schimba."
              : "ERP-ul nu știe prețul mărfii ăsteia: scrie-l de pe factura sau avizul furnizorului.";
          }
          total();
        });
        total();
      })();
      </script>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Intrare marfă CT-Park", active: "/stocuri/ct-park", body }));
  });

  // Pasul 2. Dacă toate locurile sunt știute și libere, marfa se pune direct
  // și se merge la etichete. Altfel — locuri de propus, un loc greșit, unul
  // ocupat între timp — pagina de confirmare, cu fiecare problemă pe nume.
  router.post("/stocuri/ct-park/intrare", async (ctx) => {
    const b = ctx.body;
    const categorie = CATEGORII.includes(String(b.categorie || "")) ? String(b.categorie) : null;
    const randuriForm = CI.randuriDinFormular(b);
    const locuri = await db
      .prepare(
        `SELECT l.*, r.numar AS rand_numar, r.eticheta AS rand_eticheta,
                CASE WHEN EXISTS (SELECT 1 FROM ct_ocupari o JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL WHERE o.loc_id = l.id)
                     THEN 1 ELSE 0 END AS ocupat
           FROM ct_locuri l
           JOIN ct_randuri r ON r.id = l.rand_id AND r.activ = 1
          ORDER BY l.nivel, r.numar, l.camp, l.pozitie`
      )
      .all();
    const plan = CI.planifica(randuriForm, locuri, categorie);

    const produs = nr(b.produs_id)
      ? await db.prepare("SELECT id, cod, denumire, unitate_masura FROM produse WHERE id = ?").get(nr(b.produs_id))
      : null;
    const numeMarfa = produs ? produs.denumire : String(b.produs_text || "").trim() || "marfă";
    // Unitatea e a produsului; cea scrisă rămâne doar la marfa fără produs sau la produsul fără unitate (lib/um-produs.js).
    const um = String((produs ? produs.unitate_masura : "") || b.um || "").trim();
    const marfa = { ...b, produs_id: produs ? produs.id : "", um, categorie };

    // Fără denumire nu intră (Vali, 11.11.2026). Pagina o cere și ea; aici e
    // pentru formularul trimis altfel.
    if (!areNume(marfa)) return paginaFaraNume(ctx);

    // Prețul scris în valută trebuie să se poată trece în lei (curs bun, sau
    // BNR-ul zilei). Altfel se spune de ce, nu „lipsește prețul".
    const valuta = await valutaPretului(marfa);
    if (!valuta.ok) return paginaFaraPret(ctx, numeMarfa, valuta.eroare);

    // Fără preț nu intră (Vali, 11.11.2026). Căsuța e obligatorie și în
    // pagină; aici e pentru formularul trimis altfel.
    if (!(await pretInRegula(marfa))) return paginaFaraPret(ctx, numeMarfa);

    // „ADAUGĂ MARFĂ" — totul știut și liber: se pune direct.
    if (plan.directe) {
      const ids = [];
      for (const p of plan.paleti) ids.push(...(await puneMarfa(ctx, marfa, [p.locuri.map((l) => l.id)], p.cantitate)));
      if (ids.length) return redirect(ctx.res, `/stocuri/ct-park/etichete?paleti=${ids.join(",")}`);
    }

    const fmt = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
    const total = plan.paleti.reduce((s, p) => s + (Number(p.cantitate) || 0), 0);
    const ascunse = `
      <input type="hidden" name="produs_id" value="${produs ? produs.id : ""}">
      <input type="hidden" name="produs_text" value="${esc(String(b.produs_text || ""))}">
      <input type="hidden" name="um" value="${esc(um)}">
      <input type="hidden" name="pret_unitar" value="${esc(String(b.pret_unitar || ""))}">
      ${PV.ascunse(b)}
      <input type="hidden" name="furnizor_id" value="${esc(String(b.furnizor_id || ""))}">
      <input type="hidden" name="furnizor_text" value="${esc(String(b.furnizor_text || ""))}">
      <input type="hidden" name="lot" value="${esc(String(b.lot || ""))}">
      <input type="hidden" name="categorie" value="${esc(categorie || "")}">
      <input type="hidden" name="observatii" value="${esc(String(b.observatii || ""))}">
      <input type="hidden" name="receptie_id" value="${esc(String(b.receptie_id || ""))}">
      <input type="hidden" name="receptie_linie_id" value="${esc(String(b.receptie_linie_id || ""))}">
      <input type="hidden" name="aprovizionare_id" value="${esc(String(b.aprovizionare_id || ""))}">`;
    const randNr = (i) => (randuriForm.length > 1 ? `Paletul de pe rândul ${i + 1} din formular: ` : "");

    const body = `
      ${subtabs("/stocuri/ct-park/intrare", ctx.user)}
      <div class="toolbar"><a class="btn secondary" href="/stocuri/ct-park/intrare">← Schimbă marfa</a></div>
      <h1 style="margin:6px 0 2px">${esc(numeMarfa)}</h1>
      <p style="margin:0 0 12px;color:var(--text-muted);font-size:13px">
        ${plural(plan.paleti.length, "palet", "paleți")} de pus
        ${total ? `· ${fmt(total)} ${esc(um)} în total` : ""}
        ${categorie ? "· " + esc(categorie) : ""}
      </p>
      ${plan.erori
        .map(
          (e) => `<div class="detail-box loc-problema" style="border-left:4px solid var(--danger);margin-bottom:8px">
             <strong>${esc(randNr(e.index) + e.mesaj)}</strong>
             Restul se poate pune normal; pentru ăsta <a href="/stocuri/ct-park/intrare">întoarce-te</a> sau alege pe <a href="/stocuri/ct-park">hartă</a>.
           </div>`
        )
        .join("")}
      ${plan.lipsa
        .map(
          (l) => `<div class="detail-box" style="border-left:4px solid var(--danger);margin-bottom:8px">
             ${esc(randNr(l.index))}Am găsit doar <strong>${l.gasiti}</strong> ${l.gasiti === 1 ? "loc potrivit" : "locuri potrivite"} din ${l.ceruti} cerute.
             ${l.latime > 1 ? "Marfa lată are nevoie de poziții lipite în același câmp — poate n-au mai rămas destule." : "Depozitul e aproape plin."}
             Poți pune ce s-a găsit și restul mai târziu.
           </div>`
        )
        .join("")}

      <form class="form" method="post" action="/stocuri/ct-park/ocupa" style="max-width:980px">
        ${ascunse}
        <p style="font-size:13px;color:var(--text-muted);margin-top:0">
          Bifați sunt paleții care se pun. Debifează ce nu-ți convine — se pune doar ce rămâne bifat.
        </p>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px">
          ${plan.paleti
            .map(
              (p, i) => `<label style="display:flex;gap:8px;align-items:flex-start;border:1px solid var(--border);border-radius:6px;padding:8px 10px;margin:0">
                <input type="checkbox" name="grup_${i}" value="${p.locuri.map((l) => l.id).join(",")}" checked>
                <input type="hidden" name="cant_${i}" value="${p.cantitate === null || p.cantitate === undefined ? "" : esc(String(p.cantitate))}">
                <span style="font-size:13px">
                  <strong>${p.locuri.map((l) => esc(l.adresa)).join(" + ")}</strong>
                  <span class="badge ${p.propus ? "gri" : "albastru"}" style="font-size:10px">${p.propus ? "propus" : "ales de tine"}</span><br>
                  <span style="color:var(--text-muted);font-size:11px">rândul ${p.locuri[0].rand_numar} · nivel ${p.locuri[0].nivel} · câmp ${p.locuri[0].camp}${p.locuri[0].categorie ? " · zonă " + esc(p.locuri[0].categorie) : ""}</span><br>
                  <span style="font-size:12px">pe palet: <strong>${p.cantitate === null || p.cantitate === undefined ? "cantitate nescrisă" : fmt(p.cantitate) + " " + esc(um)}</strong></span>
                </span>
              </label>`
            )
            .join("")}
        </div>
        ${plan.paleti.length
          ? `<div class="form-actions"><button class="btn" type="submit">Adaugă marfă</button>
               <span style="font-size:12px;color:var(--text-muted);margin-left:8px">pune paleții bifați și scoate etichetele</span></div>`
          : `<p>Nu e niciun loc liber potrivit. Scoate marfă sau adaugă rânduri.</p>`}
      </form>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Locuri propuse", active: "/stocuri/ct-park", body }));
  });

  // Confirmarea: fiecare palet bifat, cu cantitatea lui (cant_i). Forma
  // veche, cu o singură „cantitate_palet" pentru toți, merge în continuare.
  router.post("/stocuri/ct-park/ocupa", async (ctx) => {
    const b = ctx.body;
    const chei = Object.keys(b).filter((k) => /^grup_\d+$/.test(k));
    if (chei.length && !areNume(b)) return paginaFaraNume(ctx);
    const valuta = chei.length ? await valutaPretului(b) : PV.LEI;
    if (!valuta.ok) return paginaFaraPret(ctx, String(b.produs_text || "").trim() || "Marfa", valuta.eroare);
    if (chei.length && !(await pretInRegula(b))) return paginaFaraPret(ctx, String(b.produs_text || "").trim() || "Marfa");
    const idPaleti = [];
    for (const k of chei) {
      const grup = String(b[k]).split(",").map((x) => nr(x)).filter(Boolean);
      if (!grup.length) continue;
      const i = k.slice(5);
      const cantitate = b["cant_" + i] !== undefined ? CI.cifra(b["cant_" + i]) : nr(b.cantitate_palet) || null;
      idPaleti.push(...(await puneMarfa(ctx, b, [grup], cantitate)));
    }
    if (!chei.length) return redirect(ctx.res, "/stocuri/ct-park/intrare");
    redirect(ctx.res, `/stocuri/ct-park/etichete?paleti=${idPaleti.join(",")}`);
  });

  // ---- Etichetele de 100 × 150 mm ----------------------------------------
  // Pagina se deschide gata de tipărit: formatul hârtiei e fixat din @page,
  // deci nu depinde de ce are omul setat în imprimantă.
  router.get("/stocuri/ct-park/etichete", async (ctx) => {
    const ids = String(ctx.query.paleti || "")
      .split(",")
      .map((x) => nr(x))
      .filter(Boolean);
    if (!ids.length) return redirect(ctx.res, "/stocuri/ct-park/paleti");

    // Codul produsului: cel din nomenclator, iar unde lipsește, cel generat —
    // e cel care ajunge în codul de bare și pe care îl găsește scanarea.
    const paleti = await db
      .prepare(
        `SELECT p.*, pr.denumire AS produs, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
          WHERE p.id IN (${ids.map(() => "?").join(",")}) ORDER BY p.id`
      )
      .all(...ids);
    const adrese = await db
      .prepare(
        `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id
          WHERE o.palet_id IN (${ids.map(() => "?").join(",")}) ORDER BY l.camp, l.pozitie`
      )
      .all(...ids);
    const ha = new Map();
    for (const a of adrese) {
      const k = Number(a.palet_id);
      if (!ha.has(k)) ha.set(k, []);
      ha.get(k).push(a.adresa);
    }

    // Dacă paletul a ieșit, eticheta arată ALTCEVA: nu adresa din depozit (care
    // nu mai există), ci unde se duce marfa. Pe comandă apar și clientul, și
    // numărul comenzii, și data ei — astea sunt cerute pe eticheta de livrare.
    const iesiri = await db
      .prepare(`SELECT * FROM ct_iesiri WHERE palet_id IN (${ids.map(() => "?").join(",")}) ORDER BY id DESC`)
      .all(...ids)
      .catch(() => []);
    const hi = new Map();
    for (const i of iesiri || []) if (!hi.has(Number(i.palet_id))) hi.set(Number(i.palet_id), i);

    // Avizul emis la ieșire, ca eticheta să-i poarte codul de bare: scanat de
    // pe palet, deschide avizul.
    const idAvize = [...new Set([...hi.values()].map((i) => nr(i.aviz_id)).filter(Boolean))];
    const avizeIesiri = new Map();
    if (idAvize.length) {
      const randuri = await db
        .prepare(`SELECT id, serie, numar FROM avize WHERE id IN (${idAvize.map(() => "?").join(",")})`)
        .all(...idAvize)
        .catch(() => []);
      for (const a of randuri || []) avizeIesiri.set(Number(a.id), a);
    }

    // Eticheta de IEȘIRE e A4, cu cod de bare și cu denumirea întreagă a
    // fiecărui produs care a plecat (Vali, 03.11.2026: „Eticheta de aici să
    // fie A4 și să conțină și cod de bare … și denumire produs completă”).
    // Cea de depozit rămâne de 100 × 150 mm, pentru Zebra.
    //
    // Se dă DOAR pentru paletul care chiar a ieșit. Dintr-un palet poate pleca
    // doar o parte (ieșirea parțială); el stă mai departe pe raft și are nevoie
    // de eticheta lui de depozit, cu adresa — nu de una care zice „IEȘIRE”.
    const iesit = (p) => Boolean(p.data_iesire) && hi.has(Number(p.id));
    const iesitiIds = paleti.filter(iesit).map((p) => Number(p.id));

    // Ce a plecat, linie cu linie. Ieșirea parțială care a golit paletul și-a
    // scris liniile în ct_iesiri_linii; ieșirea întreagă nu atinge liniile
    // paletului, deci acolo marfa plecată e chiar ce era pe palet. Denumirea
    // e cea din nomenclator, întreagă; textul scris de mână doar unde produsul
    // nu e în nomenclator.
    const liniiIesire = new Map();
    if (iesitiIds.length) {
      const semne = iesitiIds.map(() => "?").join(",");
      const idsIes = iesitiIds.map((id) => Number(hi.get(id).id));
      const dinIesiri = await db
        .prepare(
          `SELECT il.iesire_id, il.produs_id, COALESCE(pr.denumire, NULLIF(il.produs_text, '')) AS produs,
                  COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod, il.cantitate, il.um
             FROM ct_iesiri_linii il LEFT JOIN produse pr ON pr.id = il.produs_id
            WHERE il.iesire_id IN (${idsIes.map(() => "?").join(",")}) AND il.cantitate > 0 ORDER BY il.id`
        )
        .all(...idsIes)
        .catch(() => []);
      const dinPaleti = await db
        .prepare(
          `SELECT pl.palet_id, pl.produs_id, COALESCE(pr.denumire, NULLIF(pl.produs_text, '')) AS produs,
                  COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod, pl.cantitate, pl.um, pl.lot
             FROM ct_palet_linii pl LEFT JOIN produse pr ON pr.id = pl.produs_id
            WHERE pl.palet_id IN (${semne}) AND pl.cantitate > 0 ORDER BY pl.id`
        )
        .all(...iesitiIds)
        .catch(() => []);
      for (const id of iesitiIds) {
        const iesId = Number(hi.get(id).id);
        const a = (dinIesiri || []).filter((x) => Number(x.iesire_id) === iesId);
        const b = (dinPaleti || []).filter((x) => Number(x.palet_id) === id);
        liniiIesire.set(id, a.length ? a : b);
      }
    }
    const cantText = (cant, um) => (nr(cant) ? nr(cant).toLocaleString("ro-RO") + " " + (um || "") : "—");

    const etichete = paleti
      .map((p) => {
        const adr = ha.get(Number(p.id)) || [];
        const ies = iesit(p) ? hi.get(Number(p.id)) : null;
        if (ies) {
          const peComanda = String(ies.destinatie) === "comanda";
          const gasite = liniiIesire.get(Number(p.id)) || [];
          const linii = gasite.length
            ? gasite
            : [{ produs: p.produs || p.produs_text, produs_id: p.produs_id, produs_cod: p.produs_cod, cantitate: p.cantitate, um: p.um }];
          // Codurile documentelor de pe palet: comanda pe care pleacă și avizul
          // care o însoțește. Scanate de pe etichetă, le deschid în ERP.
          const codCom = peComanda ? SCAN.codComanda(ies.comanda_id) : "";
          const avz = avizeIesiri.get(nr(ies.aviz_id));
          const codAvz = avz ? SCAN.codAviz(avz.serie, avz.numar) : "";
          const blocDoc = (titlu, cod) =>
            cod ? `<div class="et-cod-doc"><div class="et-cod-titlu">${esc(titlu)}</div>${codbare.svg(cod, { inalt: 9, modul: 0.33, latimeMax: 62 })}</div>` : "";
          const coduriDoc = codCom || codAvz ? `${blocDoc("Cod comandă", codCom)}${blocDoc(`Aviz ${avz ? `${avz.serie} ${avz.numar}` : ""}`, codAvz)}` : "";
          // Cu multe produse pe un palet, literele se micșorează ca totul să
          // încapă pe foaie — dar denumirea nu se taie niciodată.
          const marime = linii.length <= 1 ? "" : linii.length <= 3 ? " et-marfa-cateva" : " et-marfa-multe";
          return `<div class="et et-iesire">
            <div class="et-sus">
              <div class="et-firma">CASH MACHINE · IEȘIRE</div>
              <div class="et-data">${esc(ies.data)}</div>
            </div>
            <div class="et-destinatie">${esc(etichetaDestinatie(ies.destinatie))}</div>
            ${peComanda ? `<div class="et-client">${esc(ies.client || "—")}</div>` : ""}
            ${ies.consum_solicitant ? `<div class="et-client">${esc(ies.consum_solicitant)}</div>` : ""}
            ${ies.consum_motiv ? `<div class="et-comanda">${esc(ies.consum_motiv)}</div>` : ""}
            ${
              peComanda
                ? `<div class="et-comanda">Comanda ${esc(ies.comanda_numar || "—")}${ies.comanda_data ? ` · ${esc(ies.comanda_data)}` : ""}</div>`
                : ""
            }
            <div class="et-marfa${marime}">
              ${linii
                .map((l) => {
                  const codP = SCAN.codProdus(l.produs_cod, l.produs_id);
                  return `<div class="et-linie">
                    <div class="et-produs">${esc(l.produs || "—")}</div>
                    <div class="et-linie-jos">
                      <div class="et-cant">${esc(cantText(l.cantitate, l.um))}</div>
                      ${
                        codP
                          ? `<div class="et-cod-produs"><div class="et-cod-titlu">Cod produs</div>${codbare.svg(codP, { inalt: 13, modul: 0.33 })}</div>`
                          : ""
                      }
                    </div>
                  </div>`;
                })
                .join("")}
            </div>
            <table class="et-tab">
              ${linii.length > 1 ? `<tr><td>Produse pe palet</td><td><strong>${linii.length}</strong></td></tr>` : ""}
              <tr><td>Lot</td><td>${esc(p.lot || "—")}</td></tr>
              <tr><td>A plecat din</td><td>${esc(ies.adresa || "—")}</td></tr>
              <tr><td>Scoasă de</td><td>${esc(ies.creat_de || "—")}</td></tr>
            </table>
            ${ies.observatii ? `<div class="et-obs">${esc(ies.observatii)}</div>` : ""}
            <div class="et-jos et-jos-cod">
              ${/* Codurile comenzii și avizului stau jos, lângă codul paletului, nu
                   pe un rând al lor: o denumire de trei rânduri umple deja foaia, iar
                   un rând în plus scotea eticheta pe a doua foaie A4. */ ""}
              <div class="et-jos-rand">
                <div class="et-jos-stanga">
                  <div class="et-cod-titlu">Cod palet</div>
                  ${codbare.svg(p.cod, { inalt: 22, modul: 0.5, subtitlu: false })}
                  <div class="et-cod-palet">${esc(p.cod)}</div>
                </div>
                ${coduriDoc ? `<div class="et-jos-doc">${coduriDoc}</div>` : ""}
              </div>
            </div>
          </div>`;
        }
        return `<div class="et">
          <div class="et-sus">
            <div class="et-firma">CASH MACHINE · CT-PARK</div>
            <div class="et-data">${esc(p.data_intrare)}</div>
          </div>
          ${
            // Paletul făcut la recepție își primește eticheta ÎNAINTE de raft
            // (Vali, 10.11.2026: „se lipește pe palet, apoi se scanează și se
            // pun pe rafturi"). Eticheta lui n-are ce adresă să poarte: spune
            // ce urmează, iar locul îl află ERP-ul la scanare.
            adr.length
              ? `<div class="et-adresa">${esc(adr[0])}</div>`
              : `<div class="et-adresa et-fara-loc">DE PUS PE RAFT</div><div class="et-adrese-plus">scanezi paletul, apoi locul</div>`
          }
          ${adr.length > 1 ? `<div class="et-adrese-plus">+ ${adr.slice(1).map((a) => esc(a)).join(" + ")}</div>` : ""}
          <div class="et-produs">${esc(p.produs || p.produs_text || "—")}</div>
          ${
            // Codul produsului, scanabil: textul lui e chiar sub bare.
            SCAN.codProdus(p.produs_cod, p.produs_id)
              ? `<div class="et-cod-mic">${codbare.svg(SCAN.codProdus(p.produs_cod, p.produs_id), { inalt: 9, modul: 0.33, latimeMax: 86 })}</div>`
              : `<div class="et-cod">${esc(p.produs_cod || "")}</div>`
          }
          <table class="et-tab">
            <tr><td>Cantitate</td><td><strong>${nr(p.cantitate) ? nr(p.cantitate).toLocaleString("ro-RO") + " " + esc(p.um || "") : "—"}</strong></td></tr>
            <tr><td>Lot</td><td>${esc(p.lot || "—")}</td></tr>
            <tr><td>Categorie</td><td>${esc(p.categorie || "—")}</td></tr>
            ${adr.length ? `<tr><td>Locuri</td><td>${adr.length}</td></tr>` : ""}
          </table>
          <div class="et-jos et-jos-palet">${codbare.svg(p.cod, { inalt: 13, modul: 0.4, subtitlu: false, latimeMax: 86 })}<div>${esc(p.cod)}</div></div>
        </div>`;
      })
      .join("");

    // Formatul foii. Pagina de după o ieșire are numai etichete A4, deci foaia
    // întreagă e A4. Dacă se amestecă (rar: linkuri scrise de mână), fiecare
    // etichetă își cere singură foaia prin „page:” — eticheta de depozit
    // rămâne 100 × 150 pentru Zebra, cea de ieșire A4.
    const nrIesite = paleti.filter(iesit).length;
    const nrDepozit = paleti.length - nrIesite;
    const doarIesiri = nrIesite > 0 && nrDepozit === 0;
    const descriere = [
      nrDepozit ? `${nrDepozit} etichet${nrDepozit === 1 ? "ă" : "e"} de 100 × 150 mm` : "",
      nrIesite ? `${nrIesite} etichet${nrIesite === 1 ? "ă" : "e"} A4 de ieșire` : "",
    ]
      .filter(Boolean)
      .join(" + ");

    const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8">
      <title>Etichete CT-Park (${paleti.length})</title>
      <style>
        @page { size: ${doarIesiri ? "A4" : "100mm 150mm"}; margin: 0; }
        @page eticheta-a4 { size: A4; margin: 0; }
        * { box-sizing: border-box; }
        body { margin:0; font-family: system-ui, "Segoe UI", Arial, sans-serif; background:#eceff3; }
        .et { width:100mm; height:150mm; padding:6mm; background:#fff; page-break-after:always; break-after:page;
              display:flex; flex-direction:column; margin:0 auto 8mm; border:1px solid #ccc; }
        .et-sus { display:flex; justify-content:space-between; font-size:9pt; letter-spacing:.04em; border-bottom:1.5pt solid #000; padding-bottom:2mm; }
        .et-firma { font-weight:700; }
        .et-adresa { font-size:38pt; font-weight:800; letter-spacing:-.01em; text-align:center; margin:5mm 0 0; font-family:"Consolas","DejaVu Sans Mono",monospace; }
        .et-fara-loc { font-size:22pt; font-family:Arial,Helvetica,sans-serif; letter-spacing:.02em; }
        .et-adrese-plus { text-align:center; font-size:11pt; color:#444; margin-top:1mm; font-family:"Consolas","DejaVu Sans Mono",monospace; }
        .et-produs { font-size:14pt; font-weight:600; margin-top:6mm; line-height:1.15; }
        .et-cod { font-size:11pt; color:#444; font-family:"Consolas","DejaVu Sans Mono",monospace; margin-top:1mm; }
        .et-tab { width:100%; margin-top:4mm; border-collapse:collapse; font-size:11pt; }
        .et-tab td { padding:1.5mm 0; border-bottom:.5pt solid #ddd; }
        .et-tab td:first-child { color:#555; width:38%; }
        .et-iesire .et-sus { border-bottom-color:#b3261e; }
        .et-destinatie { font-size:30pt; font-weight:800; text-align:center; margin:6mm 0 0; text-transform:uppercase; letter-spacing:.02em; }
        .et-client { font-size:16pt; font-weight:700; text-align:center; margin-top:3mm; line-height:1.15; }
        .et-comanda { font-size:12pt; text-align:center; color:#333; margin-top:1mm; font-family:"Consolas","DejaVu Sans Mono",monospace; }
        .et-obs { font-size:10pt; color:#444; margin-top:3mm; }
        .et-jos { margin-top:auto; text-align:center; font-size:13pt; font-weight:700; letter-spacing:.08em;
                  font-family:"Consolas","DejaVu Sans Mono",monospace; border-top:1.5pt solid #000; padding-top:2mm; }
        /* Eticheta de ieșire: o foaie A4, citită de la distanță, lipită pe palet. */
        .et.et-iesire { page:eticheta-a4; width:210mm; height:auto; min-height:297mm; padding:14mm 16mm 12mm; }
        .et-iesire .et-sus { font-size:13pt; border-bottom:2.5pt solid #b3261e; padding-bottom:3mm; }
        .et-iesire .et-destinatie { font-size:60pt; margin:10mm 0 0; line-height:1.05; }
        .et-iesire .et-client { font-size:28pt; margin-top:5mm; }
        .et-iesire .et-comanda { font-size:17pt; margin-top:2mm; }
        .et-marfa { margin-top:10mm; border-top:1.2pt solid #000; }
        .et-linie { padding:5mm 0; border-bottom:.8pt solid #999; }
        .et-iesire .et-produs { font-size:28pt; font-weight:700; line-height:1.15; margin:0; overflow-wrap:anywhere; }
        .et-linie-jos { display:flex; justify-content:space-between; align-items:flex-end; gap:8mm; margin-top:4mm; }
        .et-cant { font-size:30pt; font-weight:800; white-space:nowrap; }
        .et-cod-produs { text-align:right; }
        /* inline-block, NU block: pe o foaie cu nume („page:”), Chrome rupe pagina
           înaintea fiecărui SVG de tip block — o etichetă ieșea pe trei foi A4. */
        .et-cod-produs .cod-bare, .et-jos-cod .cod-bare { display:inline-block; vertical-align:bottom; }
        .et-cod-titlu { font-size:9pt; color:#555; letter-spacing:.08em; text-transform:uppercase; font-family:system-ui,"Segoe UI",Arial,sans-serif; font-weight:600; margin-bottom:1mm; }
        /* Codurile de bare de pe eticheta de depozit și cele ale comenzii și
           avizului de pe eticheta de ieșire. Tot inline-block, din același
           motiv ca mai sus. */
        .et-cod-mic { margin-top:2mm; line-height:0; }
        .et-cod-mic .cod-bare, .et-jos-palet .cod-bare, .et-cod-doc .cod-bare { display:inline-block; vertical-align:bottom; max-width:100%; height:auto; }
        .et-jos-palet { padding-top:2.5mm; letter-spacing:.06em; }
        .et-jos-palet div { margin-top:1mm; }
        .et-jos-rand { display:flex; justify-content:center; align-items:flex-end; flex-wrap:wrap; gap:4mm 8mm; }
        .et-jos-doc { display:flex; flex-direction:column; gap:3mm; }
        .et-cod-doc { text-align:center; }
        .et-marfa-cateva .et-produs { font-size:20pt; }
        .et-marfa-cateva .et-cant { font-size:22pt; }
        .et-marfa-multe .et-linie { padding:2.5mm 0; }
        .et-marfa-multe .et-produs { font-size:14pt; }
        .et-marfa-multe .et-cant { font-size:15pt; }
        .et-iesire .et-tab { font-size:15pt; margin-top:7mm; }
        .et-iesire .et-tab td { padding:2.5mm 0; }
        .et-iesire .et-obs { font-size:14pt; margin-top:5mm; }
        .et-jos-cod { border-top:2pt solid #000; padding-top:4mm; margin-top:auto; letter-spacing:0; }
        .et-cod-palet { font-size:24pt; font-weight:800; letter-spacing:.12em; margin-top:2mm; }
        .bara { text-align:center; padding:10px; background:#fff; border-bottom:1px solid #ccc; font-family:system-ui,sans-serif; }
        @media print { .bara { display:none; } .et { border:0; margin:0; } body { background:#fff; } }
      </style></head><body>
      <div class="bara">
        ${ctx.query.eroare ? `<div style="color:#b3261e;font-weight:600;margin-bottom:6px">${esc(String(ctx.query.eroare))}</div>` : ""}
        <strong>${esc(descriere)}</strong> —
        <button onclick="window.print()">Tipărește</button>
        ${
          // Din lista „De alocat pe raft": înapoi acolo, la paleții fără loc,
          // de unde se pun pe raft (modules/gata-productie.js).
          String(ctx.query.de_la || "") === "intrare"
            ? `<a href="/stocuri/ct-park/intrare#fara-loc">înapoi la Intrare marfă — pune paleții pe raft</a>`
            : `<a href="/stocuri/ct-park">înapoi la depozit</a>`
        }
      </div>
      ${etichete}
      </body></html>`;
    // Pagina de etichete isi face singura HTML-ul, deci nu trece prin layout:
    // ii traducem datele la fel ca peste tot.
    send(ctx.res, 200, dateleInText(html));
  });

  // ---- Configurarea rândurilor -------------------------------------------
  router.get("/stocuri/ct-park/configurare", async (ctx) => {
    const randuri = await sumarRanduri();
    const existente = new Set(randuri.map((r) => Number(r.numar)));
    const dinPlan = GRUPURI.flat().sort((a, b) => a - b);

    const body = `
      ${subtabs("/stocuri/ct-park/configurare", ctx.user)}
      ${mesaje(ctx.query)}
      <h1 style="margin:6px 0 2px">Configurare rânduri</h1>
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:820px">
        Câte câmpuri și câte niveluri are fiecare rând. Din cifrele astea se nasc adresele de palet — de-aia,
        dacă schimbi numărul de câmpuri sau de niveluri, locurile se regenerează. Locurile pe care stă marfă
        <strong>nu se șterg</strong>: dacă ai reduce rândul sub ele, salvarea se oprește și îți spune care.
        Butoanele <strong>+</strong> și <strong>−</strong> de pe coloana „Niveluri" adaugă un nivel deasupra sau îl
        scot pe cel de sus, dintr-un click. Intră pe rând ca să dai fiecărui nivel înălțimea și numărul lui de paleți.
      </p>

      ${
        randuri.length
          ? table(
              ["Rând", "Etichetă", "Câmpuri", "Niveluri", "Paleți / câmp", "Locuri", "Ocupate", ""],
              randuri.map((r) => [
                `<a href="/stocuri/ct-park/rand/${r.id}"><strong>${r.numar}</strong></a>`,
                pastila(r.eticheta) || "—",
                String(r.campuri),
                butoaneNivel(r, ""),
                String(r.locuri_pe_camp),
                String(r.locuri),
                String(r.ocupate),
                `<a class="btn small secondary" href="/stocuri/ct-park/configurare/${r.id}">Editează</a>`,
              ])
            )
          : ""
      }

      <details class="detail-box" style="margin-top:16px"${randuri.length ? "" : " open"}>
        <summary style="cursor:pointer;font-weight:600">+ Rând nou</summary>
        <form class="form" method="post" action="/stocuri/ct-park/configurare" style="max-width:900px;margin-top:12px">
          <div style="display:grid;grid-template-columns:1fr 2fr 1fr 1fr 1fr;gap:14px">
            <label class="field">Numărul rândului<input type="number" name="numar" min="1" max="99" required></label>
            <label class="field">Ce ține rândul
              <select name="eticheta"><option value="">—</option>${CATEGORII.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select>
            </label>
            <label class="field">Câmpuri<input type="number" name="campuri" min="1" max="60" value="10" required></label>
            <label class="field">Niveluri<input type="number" name="niveluri" min="1" max="12" value="4" required></label>
            <label class="field">Paleți / câmp<input type="number" name="locuri_pe_camp" min="1" max="6" value="3" required></label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
            <label class="field">Lățime loc (mm)<input type="number" name="latime_loc" min="100" value="900"></label>
            <label class="field">Adâncime loc (mm)<input type="number" name="adancime_loc" min="100" value="${ADANCIME}"></label>
            <label class="field">Înălțime nivel (mm)<input type="number" name="inaltime_nivel" min="100" value="1800"></label>
          </div>
          <div class="form-actions"><button class="btn" type="submit">Adaugă rândul</button></div>
        </form>
      </details>

      ${
        dinPlan.some((n) => !existente.has(n))
          ? `<form method="post" action="/stocuri/ct-park/configurare/din-plan" class="detail-box" style="margin-top:14px;max-width:760px">
              <strong>Ia rândurile din planul de montaj</strong>
              <p style="font-size:13px;color:var(--text-muted);margin:6px 0 10px">
                Planul are ${dinPlan.length} rânduri (${dinPlan.join(", ")}), din care ${dinPlan.filter((n) => !existente.has(n)).length} încă nu sunt configurate.
                Le creează pe toate cu aceleași cifre, pe care le poți schimba pe fiecare după aceea.
              </p>
              <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;max-width:520px">
                <label class="field">Câmpuri<input type="number" name="campuri" min="1" max="60" value="10"></label>
                <label class="field">Niveluri<input type="number" name="niveluri" min="1" max="12" value="4"></label>
                <label class="field">Paleți / câmp<input type="number" name="locuri_pe_camp" min="1" max="6" value="3"></label>
              </div>
              <div class="form-actions"><button class="btn" type="submit">Creează rândurile lipsă</button></div>
            </form>`
          : ""
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Configurare CT-Park", active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/configurare", async (ctx) => {
    const b = ctx.body;
    const numar = Math.round(nr(b.numar));
    if (!numar) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const existent = await db.prepare("SELECT id FROM ct_randuri WHERE numar = ?").get(numar);
    if (existent) return redirect(ctx.res, `/stocuri/ct-park/configurare/${existent.id}`);
    const r = await db
      .prepare(
        `INSERT INTO ct_randuri (numar, eticheta, niveluri, campuri, locuri_pe_camp, latime_loc, adancime_loc, inaltime_nivel, activ)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING id`
      )
      .run(
        numar,
        CATEGORII.includes(String(b.eticheta || "")) ? String(b.eticheta) : null,
        Math.max(1, Math.round(nr(b.niveluri) || 4)),
        Math.max(1, Math.round(nr(b.campuri) || 10)),
        Math.max(1, Math.round(nr(b.locuri_pe_camp) || 3)),
        Math.round(nr(b.latime_loc) || 900),
        Math.round(nr(b.adancime_loc) || ADANCIME),
        Math.round(nr(b.inaltime_nivel) || 1800)
      );
    if (r.lastInsertRowid) await regenereazaLocuri(r.lastInsertRowid);
    redirect(ctx.res, "/stocuri/ct-park/configurare");
  });

  router.post("/stocuri/ct-park/configurare/din-plan", async (ctx) => {
    const b = ctx.body;
    const campuri = Math.max(1, Math.round(nr(b.campuri) || 10));
    const niveluri = Math.max(1, Math.round(nr(b.niveluri) || 4));
    const perCamp = Math.max(1, Math.round(nr(b.locuri_pe_camp) || 3));
    for (const numar of GRUPURI.flat().sort((a, c) => a - c)) {
      const existent = await db.prepare("SELECT id FROM ct_randuri WHERE numar = ?").get(numar);
      if (existent) continue;
      const r = await db
        .prepare(
          `INSERT INTO ct_randuri (numar, niveluri, campuri, locuri_pe_camp, latime_loc, adancime_loc, inaltime_nivel, activ)
           VALUES (?, ?, ?, ?, 900, ?, 1800, 1) RETURNING id`
        )
        .run(numar, niveluri, campuri, perCamp, ADANCIME);
      if (r.lastInsertRowid) await regenereazaLocuri(r.lastInsertRowid);
    }
    redirect(ctx.res, "/stocuri/ct-park/configurare");
  });

  // ---- Un nivel în plus sau în minus, dintr-un click ----------------------
  // E cea mai obișnuită schimbare la un depozit care încă se așază, și n-are
  // rost să treacă de fiecare dată prin formularul mare. Se adaugă mereu
  // DEASUPRA, se scoate mereu de sus — așa adresele de jos rămân valabile și
  // etichetele lipite pe raft nu trebuie retipărite.
  router.post("/stocuri/ct-park/configurare/:id/nivel", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const inapoi =
      String(ctx.body.inapoi || "") === "rand"
        ? `/stocuri/ct-park/rand/${r.id}`
        : `/stocuri/ct-park/configurare/${r.id}`;
    const spune = (cheie, text) => redirect(ctx.res, `${inapoi}?${cheie}=${encodeURIComponent(text)}`);
    const acum = nr(r.niveluri);

    if (String(ctx.body.spre || "adauga") !== "scoate") {
      if (acum >= 12) return spune("eroare", "Rândul are deja 12 niveluri — mai sus nu se poate.");
      await db.prepare("UPDATE ct_randuri SET niveluri = ? WHERE id = ?").run(acum + 1, r.id);
      await regenereazaLocuri(r.id);
      return spune("ok", `Nivelul ${acum + 1} a fost adăugat deasupra.`);
    }

    if (acum <= 1) return spune("eroare", "Rândul are un singur nivel, n-am ce scoate.");
    // Butonul schimbă cifra RÂNDULUI, adică numai câmpurile fără porțiune
    // proprie. Un câmp dintr-un sector de 5 niveluri rămâne de 5 — de-aia
    // verificarea se face pe harta de după, nu pe un singur număr.
    const sect = await sectoareRand(r.id);
    const viitor = nivelurilePeCamp({ ...r, niveluri: acum - 1 }, sect, nr(r.campuri));
    const niv = await niveluriRand(r, Math.max(acum - 1, ...sect.map((s) => s.niveluri || 0), 1));
    const h = new Map(niv.map((n) => [n.nivel, n.locuri]));
    const afara = await locuriInAfara(
      r.id,
      nr(r.campuri),
      (c) => viitor.get(c) || 0,
      locuriLaViitor(r, sect, nr(r.campuri), (n) => h.get(n) || nr(r.locuri_pe_camp))
    );
    if (afara.length) {
      return spune(
        "eroare",
        `Nu pot scoate nivelul ${acum}: pe ${afara.slice(0, 8).map((a) => a.adresa).join(", ")}${afara.length > 8 ? "…" : ""} stă marfă. Scoate-o întâi din depozit.`
      );
    }
    await db.prepare("UPDATE ct_randuri SET niveluri = ? WHERE id = ?").run(acum - 1, r.id);
    try {
      await db.prepare("DELETE FROM ct_niveluri WHERE rand_id = ? AND nivel > ?").run(r.id, acum - 1);
    } catch (e) {
      /* tabelul poate lipsi pe o bază veche — nivelurile rămân cele ale rândului */
    }
    await regenereazaLocuri(r.id);
    return spune("ok", `Nivelul ${acum} a fost scos.`);
  });

  // ---- Configurația fiecărui nivel în parte -------------------------------
  // Înălțimea și numărul de paleți se scriu pe nivel, nu pe rând: jos stau
  // paleți înalți, sus cutii. Un nivel lăsat gol moștenește cifrele rândului,
  // deci se scrie doar ce chiar e altfel.
  router.post("/stocuri/ct-park/configurare/:id/niveluri", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const b = ctx.body || {};
    const inapoi = `/stocuri/ct-park/configurare/${r.id}`;

    // Până la ce nivel merge formularul: nu până la cifra rândului, ci până
    // la vârful lui real. Un sector de 5 niveluri pe un rând declarat de 3
    // are nivelurile 4 și 5 în tabel, și ele trebuie să se poată configura.
    const plan = await planRand(r);
    const varf = plan.varf;

    // Întâi verificăm că nicio micșorare nu taie raftul de sub un palet.
    const dorite = new Map();
    for (let i = 1; i <= varf; i++) {
      const locuri = Math.max(1, Math.min(6, Math.round(nr(b[`n${i}_locuri`]) || nr(r.locuri_pe_camp))));
      dorite.set(i, locuri);
    }
    const afara = await locuriInAfara(
      r.id,
      nr(r.campuri),
      (c) => plan.peCamp.get(c) || 0,
      // Un câmp care are lățimea scrisă în sectorul lui nu se îngustează de
      // aici: cifra nivelului e pentru câmpurile fără porțiune proprie.
      locuriLaViitor(r, plan.sectoare, nr(r.campuri), (n) => dorite.get(n) || nr(r.locuri_pe_camp))
    );
    if (afara.length) {
      const mesaj = `Nu pot îngusta nivelurile: pe ${afara.slice(0, 8).map((a) => a.adresa).join(", ")}${afara.length > 8 ? "…" : ""} stă marfă.`;
      return redirect(ctx.res, `${inapoi}?eroare=${encodeURIComponent(mesaj)}`);
    }

    for (let i = 1; i <= varf; i++) {
      const inaltime = Math.round(nr(b[`n${i}_inaltime`]));
      const eticheta = String(b[`n${i}_eticheta`] || "").trim().slice(0, 60) || null;
      const locuri = dorite.get(i);
      // Un nivel care nu se abate de la rând nu ține rând în tabel.
      const identic = (!inaltime || inaltime === nr(r.inaltime_nivel)) && !eticheta && locuri === nr(r.locuri_pe_camp);
      try {
        await db.prepare("DELETE FROM ct_niveluri WHERE rand_id = ? AND nivel = ?").run(r.id, i);
        if (!identic) {
          await db
            .prepare("INSERT INTO ct_niveluri (rand_id, nivel, inaltime, eticheta, locuri_pe_camp) VALUES (?, ?, ?, ?, ?)")
            .run(r.id, i, inaltime || null, eticheta, locuri);
        }
      } catch (e) {
        /* tabelul lipsește pe o bază veche — se salvează la următoarea pornire */
      }
    }
    await regenereazaLocuri(r.id);
    redirect(ctx.res, `${inapoi}?ok=${encodeURIComponent("Nivelurile au fost salvate.")}`);
  });

  // ---- Editarea raftului cu degetul, de pe desen --------------------------
  //
  // „Fa sa pot configura si de aici sa sterg spre exemplu spatii si sa se
  // salveze automat configuratia sau sa adaug, mai exact sa activez inca o
  // coloana sau interval."
  //
  // Formularul de porțiuni e bun când știi dinainte ce vrei. Când te uiți la
  // raft și vezi că al treilea câmp are două locuri, nu trei, vrei să apeși
  // acolo, nu să numeri câmpurile și să scrii un interval.
  //
  // Ruta asta ia o singură schimbare și o salvează pe loc. Răspunde JSON, ca
  // pagina să poată spune ce s-a întâmplat fără să se reîncarce; dacă JS-ul
  // nu merge, formularul mare face același lucru, deci nu se pierde nimic.
  //
  // Ce poate face:
  //   camp     — câte niveluri / câți paleți are UN câmp (scrie un sector
  //              de un singur câmp, ca omul să nu scrie intervale)
  //   interval — același lucru, pe mai multe câmpuri deodată
  //   loc      — scoate din uz sau repune în uz UN loc anume
  //   adauga   — încă un câmp la capătul rândului
  //   scoate   — câmpul de la capăt, dacă e gol
  router.post("/stocuri/ct-park/rand/:id/editeaza", async (ctx) => {
    const raspunde = (cod, obj) => send(ctx.res, cod, JSON.stringify(obj), { "Content-Type": "application/json; charset=utf-8" });
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return raspunde(404, { ok: false, mesaj: "Rândul nu există." });
    const b = ctx.body || {};
    const ce = String(b.ce || "");
    const campuri = nr(r.campuri);

    // Un loc scos din uz: „sterg spatii". Nu se șterge rândul din tabel —
    // se marchează blocat, ca adresa să rămână a lui și eticheta lipită pe
    // raft să nu mintă. Se poate repune oricând.
    if (ce === "loc") {
      const l = await db.prepare("SELECT * FROM ct_locuri WHERE id = ? AND rand_id = ?").get(b.loc, r.id);
      if (!l) return raspunde(404, { ok: false, mesaj: "Locul nu e în rândul ăsta." });
      const ocupat = await db
        .prepare(
          `SELECT 1 AS da FROM ct_ocupari o JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL WHERE o.loc_id = ?`
        )
        .get(l.id);
      if (ocupat && !nr(l.blocat)) return raspunde(409, { ok: false, mesaj: `Pe ${l.adresa} stă marfă. Scoate-o întâi.` });
      const nou = nr(l.blocat) ? 0 : 1;
      await db.prepare("UPDATE ct_locuri SET blocat = ? WHERE id = ?").run(nou, l.id);
      return raspunde(200, { ok: true, mesaj: nou ? `${l.adresa} e scos din uz.` : `${l.adresa} e iar în uz.`, reincarca: true });
    }

    if (ce === "adauga" || ce === "scoate") {
      const nouCampuri = ce === "adauga" ? campuri + 1 : campuri - 1;
      if (nouCampuri < 1) return raspunde(400, { ok: false, mesaj: "Rândul are un singur câmp, n-am ce scoate." });
      if (nouCampuri > 60) return raspunde(400, { ok: false, mesaj: "Un rând poate avea cel mult 60 de câmpuri." });
      if (ce === "scoate") {
        const sect = await sectoareRand(r.id);
        const viitor = nivelurilePeCamp(r, sect, nouCampuri);
        const nivv = await niveluriRand(r, Math.max(nr(r.niveluri), ...sect.map((s) => s.niveluri || 0), 1));
        const hl = new Map(nivv.map((n) => [n.nivel, n.locuri]));
        const afara = await locuriInAfara(r.id, nouCampuri, (c) => viitor.get(c) || 0, locuriLaViitor(r, sect, nouCampuri, (n) => hl.get(n) || nr(r.locuri_pe_camp)));
        if (afara.length) return raspunde(409, { ok: false, mesaj: `Pe câmpul ${campuri} stă marfă (${afara.slice(0, 3).map((a) => a.adresa).join(", ")}). Scoate-o întâi.` });
      }
      await db.prepare("UPDATE ct_randuri SET campuri = ? WHERE id = ?").run(nouCampuri, r.id);
      // Porțiunile care ies complet din rând se curăță, ca să nu rămână
      // scrise undeva unde nu mai e nimic.
      try {
        await db.prepare("DELETE FROM ct_sectoare WHERE rand_id = ? AND camp_de_la > ?").run(r.id, nouCampuri);
        await db.prepare("UPDATE ct_sectoare SET camp_pana_la = ? WHERE rand_id = ? AND camp_pana_la > ?").run(nouCampuri, r.id, nouCampuri);
      } catch (e) {
        /* bază veche fără tabelul de porțiuni */
      }
      await regenereazaLocuri(r.id);
      return raspunde(200, { ok: true, mesaj: ce === "adauga" ? `Câmpul ${nouCampuri} a fost activat.` : `Câmpul ${campuri} a fost scos.`, reincarca: true });
    }

    if (ce !== "camp" && ce !== "interval") return raspunde(400, { ok: false, mesaj: "Nu știu ce să fac." });

    const deLa = Math.round(nr(ce === "camp" ? b.camp : b.de_la));
    const panaLa = Math.round(nr(ce === "camp" ? b.camp : b.pana_la));
    if (!deLa || !panaLa || deLa < 1 || panaLa > campuri || panaLa < deLa)
      return raspunde(400, { ok: false, mesaj: `Rândul are ${campuri} câmpuri; ${deLa}–${panaLa} nu e un interval bun.` });

    // Ce are câmpul ACUM, ca să schimbăm doar ce s-a cerut.
    const plan = await planRand(r);
    const nivAcum = plan.peCamp.get(deLa) || nr(r.niveluri);
    const palAcum = plan.locuriLa(deLa, 1);
    const niv = b.niveluri === undefined || b.niveluri === "" ? nivAcum : Math.round(nr(b.niveluri));
    const pal = b.paleti === undefined || b.paleti === "" ? palAcum : Math.round(nr(b.paleti));
    if (niv < 1 || niv > NIVEL_MAX) return raspunde(400, { ok: false, mesaj: `Între 1 și ${NIVEL_MAX} niveluri.` });
    if (pal < 1 || pal > PALETI_MAX) return raspunde(400, { ok: false, mesaj: `Între 1 și ${PALETI_MAX} paleți pe câmp.` });

    // Porțiunile de după schimbare: scoatem câmpurile atinse din toate
    // porțiunile existente și punem una nouă peste ele. Așa două apăsări pe
    // același câmp nu lasă în urmă un morman de intervale suprapuse.
    const vechi = await sectoareRand(r.id);
    const ramase = [];
    for (const s of vechi) {
      // Bucata dinainte și bucata de după intervalul atins.
      if (s.de_la < deLa) ramase.push({ ...s, pana_la: Math.min(s.pana_la, deLa - 1) });
      if (s.pana_la > panaLa) ramase.push({ ...s, de_la: Math.max(s.de_la, panaLa + 1) });
    }
    const nouSector = {
      de_la: deLa,
      pana_la: panaLa,
      niveluri: niv === nr(r.niveluri) ? null : niv,
      locuri: pal === nr(r.locuri_pe_camp) ? null : pal,
    };
    const dorite = ramase.filter((s) => s.pana_la >= s.de_la && (s.niveluri !== null || s.locuri !== null));
    // Un câmp care a ajuns exact pe cifrele rândului nu mai are nevoie de
    // porțiune: o lăsăm să dispară, ca lista să rămână scurtă și citibilă.
    if (nouSector.niveluri !== null || nouSector.locuri !== null) dorite.push(nouSector);
    dorite.sort((a, c) => a.de_la - c.de_la || a.pana_la - c.pana_la);

    const viitor = nivelurilePeCamp(r, dorite, campuri);
    const varf = Math.max(nr(r.niveluri), ...dorite.map((s) => s.niveluri || 0), 1);
    const nivv = await niveluriRand(r, varf);
    const hl = new Map(nivv.map((n) => [n.nivel, n.locuri]));
    const afara = await locuriInAfara(r.id, campuri, (c) => viitor.get(c) || 0, locuriLaViitor(r, dorite, campuri, (n) => hl.get(n) || nr(r.locuri_pe_camp)));
    if (afara.length)
      return raspunde(409, {
        ok: false,
        mesaj: `Nu pot: pe ${afara.slice(0, 5).map((a) => a.adresa).join(", ")}${afara.length > 5 ? "…" : ""} stă marfă.`,
      });

    try {
      await db.prepare("DELETE FROM ct_sectoare WHERE rand_id = ?").run(r.id);
      for (const s of dorite) {
        await db
          .prepare("INSERT INTO ct_sectoare (rand_id, camp_de_la, camp_pana_la, niveluri, locuri_pe_camp) VALUES (?, ?, ?, ?, ?)")
          .run(r.id, s.de_la, s.pana_la, s.niveluri, s.locuri);
      }
    } catch (e) {
      return raspunde(500, { ok: false, mesaj: "Tabelul de porțiuni nu există în bază. Repornește aplicația." });
    }
    await regenereazaLocuri(r.id);
    const dupa = await planRand(r);
    const unde = deLa === panaLa ? `Câmpul ${deLa}` : `Câmpurile ${deLa}–${panaLa}`;
    return raspunde(200, {
      ok: true,
      mesaj: `${unde}: ${niv} ${niv === 1 ? "nivel" : "niveluri"} × ${pal} ${pal === 1 ? "palet" : "paleți"}. ${dupa.locuri} locuri în rând.`,
      reincarca: true,
    });
  });

  // ---- Porțiuni de rând cu alt număr de niveluri --------------------------
  // „Trebuie sa pot configura pe acelasi rand si 3 si 2 si 5 si 1 nivel pe
  // orice interval adica nu sunt toate de 3."
  //
  // Se salvează toate deodată și se înlocuiesc cele vechi: formularul e
  // adevărul, nu un adaos peste el. Un rând golit dispare, așa se șterge o
  // porțiune. Ca peste tot în CT-Park, nu se taie raftul de sub marfă —
  // dacă o porțiune ar coborî sub un palet, nu se salvează nimic și se
  // spune care palet stă în drum.
  router.post("/stocuri/ct-park/configurare/:id/sectoare", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const b = ctx.body || {};
    const inapoi = `/stocuri/ct-park/configurare/${r.id}`;
    const spune = (cheie, text) => redirect(ctx.res, `${inapoi}?${cheie}=${encodeURIComponent(text)}`);
    const campuri = nr(r.campuri);

    const dorite = [];
    for (let i = 0; i < 40; i++) {
      const deLa = Math.round(nr(b[`s${i}_de_la`]));
      const panaLa = Math.round(nr(b[`s${i}_pana_la`]));
      const niv = Math.round(nr(b[`s${i}_niveluri`]));
      const pal = Math.round(nr(b[`s${i}_paleti`]));
      // Rând complet gol = rând șters. Interval fără nicio cifră = rând care
      // n-ar spune nimic. Jumătate de interval = greșeală de tastare, și e
      // mai bine să i se spună decât să fie înghițită.
      if (!deLa && !panaLa && !niv && !pal) continue;
      if (!deLa || !panaLa) return spune("eroare", `Porțiunea ${i + 1} e incompletă: completează și de la ce câmp, și până la ce câmp.`);
      if (!niv && !pal) return spune("eroare", `Porțiunea ${deLa}–${panaLa} nu schimbă nimic: scrie câte niveluri are, câți paleți intră într-un câmp, sau amândouă.`);
      if (deLa < 1 || panaLa > campuri) return spune("eroare", `Rândul are ${campuri} câmpuri, iar porțiunea ${deLa}–${panaLa} iese din el.`);
      if (panaLa < deLa) return spune("eroare", `Porțiunea ${deLa}–${panaLa} e scrisă invers: „până la" trebuie să fie cel puțin cât „de la".`);
      if (niv && (niv < 1 || niv > NIVEL_MAX)) return spune("eroare", `Un rând poate avea între 1 și ${NIVEL_MAX} niveluri, nu ${niv}.`);
      if (pal && (pal < 1 || pal > PALETI_MAX)) return spune("eroare", `Într-un câmp intră între 1 și ${PALETI_MAX} paleți, nu ${pal}.`);
      dorite.push({ de_la: deLa, pana_la: panaLa, niveluri: niv || null, locuri: pal || null });
    }
    dorite.sort((a, c) => a.de_la - c.de_la || a.pana_la - c.pana_la);

    // Verificăm pe configurația VIITOARE, nu pe cea de acum.
    const viitor = nivelurilePeCamp(r, dorite, campuri);
    const varf = Math.max(nr(r.niveluri), ...dorite.map((s) => s.niveluri || 0), 1);
    const niv = await niveluriRand(r, varf);
    const hLocuri = new Map(niv.map((n) => [n.nivel, n.locuri]));
    const afara = await locuriInAfara(
      r.id,
      campuri,
      (camp) => viitor.get(camp) || 0,
      locuriLaViitor(r, dorite, campuri, (n) => hLocuri.get(n) || nr(r.locuri_pe_camp))
    );
    if (afara.length) {
      return spune(
        "eroare",
        `Nu pot scurta rândul: pe ${afara.slice(0, 8).map((a) => a.adresa).join(", ")}${afara.length > 8 ? "…" : ""} stă marfă. Scoate-o întâi din depozit.`
      );
    }

    try {
      await db.prepare("DELETE FROM ct_sectoare WHERE rand_id = ?").run(r.id);
      for (const s of dorite) {
        await db
          .prepare("INSERT INTO ct_sectoare (rand_id, camp_de_la, camp_pana_la, niveluri, locuri_pe_camp) VALUES (?, ?, ?, ?, ?)")
          .run(r.id, s.de_la, s.pana_la, s.niveluri, s.locuri);
      }
    } catch (e) {
      return spune("eroare", "Tabelul de porțiuni încă nu există în bază. Repornește aplicația și încearcă din nou.");
    }
    await regenereazaLocuri(r.id);
    const dupa = await planRand(r);
    return spune(
      "ok",
      dorite.length
        ? `Salvat: câmpurile ${bucatiRand(dupa.peCamp, campuri, dupa.locuriLa)
            .map((x) => `${x.de_la === x.pana_la ? x.de_la : x.de_la + "–" + x.pana_la} cu ${x.niveluri} niv. × ${x.paleti} pal.`)
            .join(", ")}. ${dupa.locuri} locuri în rând.`
        : `Porțiunile au fost șterse — tot rândul are acum ${nr(r.niveluri)} niveluri și ${nr(r.locuri_pe_camp)} paleți pe câmp, ${dupa.locuri} locuri.`
    );
  });

  router.get("/stocuri/ct-park/configurare/:id", async (ctx) => {
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const ocupate = await db
      .prepare(
        `SELECT l.adresa, l.nivel, l.camp, l.pozitie FROM ct_locuri l
           JOIN ct_ocupari o ON o.loc_id = l.id JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL
          WHERE l.rand_id = ? ORDER BY l.nivel DESC, l.camp`
      )
      .all(r.id);
    const plan = await planRand(r);
    const niveluri = plan.niveluri;
    const ocupatePeNivel = new Map();
    for (const o of ocupate) ocupatePeNivel.set(nr(o.nivel), (ocupatePeNivel.get(nr(o.nivel)) || 0) + 1);

    // Sectoarele salvate, plus trei rânduri goale de adăugat. Se salvează
    // toate deodată, iar un rând golit înseamnă „șterge-l" — un buton de
    // ștergere pe fiecare rând ar fi fost încă patru rute și tot atâtea
    // confirmări, pentru ceva ce se face o dată la montarea raftului.
    const randuriSector = [...plan.sectoare.map((s) => ({ ...s })), {}, {}, {}].slice(0, Math.max(6, plan.sectoare.length + 3));
    const formSectoare = randuriSector
      .map(
        (s, i) => `<tr>
          <td><input class="ct-in" style="width:80px" type="number" name="s${i}_de_la" min="1" max="${nr(r.campuri)}" value="${s.de_la || ""}" placeholder="de la"></td>
          <td><input class="ct-in" style="width:80px" type="number" name="s${i}_pana_la" min="1" max="${nr(r.campuri)}" value="${s.pana_la || ""}" placeholder="până la"></td>
          <td><input class="ct-in" style="width:80px" type="number" name="s${i}_niveluri" min="1" max="${NIVEL_MAX}" value="${s.niveluri || ""}" placeholder="ca rândul"></td>
          <td><input class="ct-in" style="width:80px" type="number" name="s${i}_paleti" min="1" max="${PALETI_MAX}" value="${s.locuri || ""}" placeholder="ca rândul"></td>
        </tr>`
      )
      .join("");

    const body = `
      ${subtabs("/stocuri/ct-park/configurare", ctx.user)}
      <div class="toolbar"><a class="btn secondary" href="/stocuri/ct-park/configurare">← Toate rândurile</a>
        <a class="btn secondary" href="/stocuri/ct-park/rand/${r.id}">Vezi fața rândului</a></div>
      ${mesaje(ctx.query)}
      <form class="form" method="post" action="/stocuri/ct-park/configurare/${r.id}" style="max-width:900px">
        <h1 style="margin-top:0">Rândul ${r.numar}</h1>
        <div style="display:grid;grid-template-columns:1fr 2fr 1fr 1fr 1fr;gap:14px">
          <label class="field">Număr<input type="number" name="numar" min="1" max="99" value="${r.numar}" required></label>
          <label class="field">Ce ține rândul
            <select name="eticheta"><option value="">—</option>${CATEGORII.map((c) => `<option value="${esc(c)}"${r.eticheta === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
          </label>
          <label class="field">Câmpuri<input type="number" name="campuri" min="1" max="60" value="${r.campuri}" required></label>
          <label class="field">Niveluri<input type="number" name="niveluri" min="1" max="12" value="${r.niveluri}" required></label>
          <label class="field">Paleți / câmp<input type="number" name="locuri_pe_camp" min="1" max="6" value="${r.locuri_pe_camp}" required></label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:14px">
          <label class="field">Lățime loc (mm)<input type="number" name="latime_loc" min="100" value="${r.latime_loc}"></label>
          <label class="field">Adâncime loc (mm)<input type="number" name="adancime_loc" min="100" value="${r.adancime_loc}"></label>
          <label class="field">Înălțime nivel (mm)<input type="number" name="inaltime_nivel" min="100" value="${r.inaltime_nivel}"></label>
          <label class="field">Stare<select name="activ"><option value="1"${Number(r.activ) === 1 ? " selected" : ""}>în folosință</option><option value="0"${Number(r.activ) === 0 ? " selected" : ""}>scos din uz</option></select></label>
        </div>
        <div class="form-actions"><button class="btn" type="submit">Salvează</button></div>
      </form>
      <p style="font-size:12px;color:var(--text-muted);max-width:860px;margin-bottom:4px">
        „Paleți / câmp" și „Înălțime nivel" de mai sus sunt <strong>valorile implicite ale rândului</strong>.
        Nivelurile care au cifra lor, din tabelul de jos, o folosesc pe a lor — restul o iau de aici.
      </p>
      <p style="font-size:12px;color:var(--text-muted);max-width:760px">
        ${ocupate.length ? `Pe rândul ăsta stau ${ocupate.length} paleți: ${ocupate.slice(0, 12).map((o) => esc(o.adresa)).join(", ")}${ocupate.length > 12 ? "…" : ""}. Nu poți micșora rândul sub ei.` : "Rândul e gol, îl poți redimensiona liber."}
      </p>

      <h2 style="margin-top:22px">Nivelurile rândului</h2>
      <p style="font-size:13px;color:var(--text-muted);max-width:860px;margin:0 0 10px">
        Aici se face designul de stocare: fiecare nivel cu înălțimea lui și cu câți paleți intră pe un câmp.
        Nivelul de jos poate ține paleți de 2,2 m, iar cel de sus cutii de 1 m — nu trebuie să fie toate la fel.
        Un câmp lăsat gol moștenește cifra rândului. <strong>Nivelul 1 e cel de jos.</strong>
        Înălțimea totală a rândului acum: <strong>${(inaltimeRand(niveluri) / 1000).toFixed(2)} m</strong>
        (nivelurile plus ${GRINDA} mm de grindă sub fiecare).
      </p>
      <div class="ct-niv-butoane">
        ${butoaneNivel(r, "")}
        <span style="font-size:12px;color:var(--text-muted)">adaugă un nivel deasupra sau scoate-l pe cel de sus</span>
      </div>
      <form class="form" method="post" action="/stocuri/ct-park/configurare/${r.id}/niveluri" style="max-width:900px">
        <table class="table" style="margin-bottom:10px">
          <thead><tr><th>Nivel</th><th>Înălțime utilă (mm)</th><th>Paleți / câmp</th><th>La ce e</th><th>Locuri</th><th>Ocupate</th></tr></thead>
          <tbody>
            ${niveluri
              .slice()
              .reverse()
              .map(
                (n) => `<tr>
                  <td><strong>N${n.nivel}</strong>${n.nivel === 1 ? ' <span style="font-size:11px;color:var(--text-muted)">jos</span>' : ""}${n.nivel === niveluri.length && niveluri.length > 1 ? ' <span style="font-size:11px;color:var(--text-muted)">sus</span>' : ""}</td>
                  <td><input class="ct-in" type="number" name="n${n.nivel}_inaltime" min="100" max="6000" step="10" value="${n.inaltime}"></td>
                  <td><input class="ct-in" type="number" name="n${n.nivel}_locuri" min="1" max="6" value="${n.locuri}"></td>
                  <td><input class="ct-in" style="width:200px" type="text" name="n${n.nivel}_eticheta" value="${esc(n.eticheta || "")}" placeholder="ex. paleți înalți"></td>
                  <td>${n.locuri * nr(r.campuri)}</td>
                  <td>${ocupatePeNivel.get(n.nivel) || 0}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>
        <div class="form-actions"><button class="btn" type="submit">Salvează nivelurile</button></div>
      </form>

      <h2 style="margin-top:26px">Porțiuni de rând: alt număr de niveluri, alt număr de paleți</h2>
      <p style="font-size:13px;color:var(--text-muted);max-width:880px;margin:0 0 10px">
        Rândul nu e obligatoriu la fel pe toată lungimea lui: poate avea 3 niveluri pe o bucată, 5 pe alta și 1 lângă
        ușă, iar deschiderea câmpului poate ține 3 paleți într-un loc și 2 sau 1 în altul.
        Scrie de la ce câmp până la ce câmp, apoi ce e altfel acolo.
        <strong>O căsuță lăsată goală înseamnă „ca rândul"</strong> — ${nr(r.niveluri)} niveluri și ${nr(r.locuri_pe_camp)} paleți pe câmp,
        cifrele de sus. Poți schimba doar înălțimea, doar lățimea, sau pe amândouă.
        Ca să ștergi o porțiune, golește-i tot rândul și salvează.
      </p>
      <p style="font-size:13px;max-width:880px;margin:0 0 10px">
        Cum arată rândul acum: ${plan.uniform ? `toate cele ${nr(r.campuri)} câmpuri cu ${nr(r.niveluri)} niveluri × ${nr(r.locuri_pe_camp)} paleți` : `câmpurile ${rezumatSectoare(plan, nr(r.campuri))}`}
        — <strong>${plan.locuri} locuri</strong> în total.
      </p>
      <form class="form" method="post" action="/stocuri/ct-park/configurare/${r.id}/sectoare" style="max-width:640px">
        <table class="table" style="margin-bottom:10px">
          <thead><tr><th>De la câmpul</th><th>Până la câmpul</th><th>Câte niveluri</th><th>Câți paleți / câmp</th></tr></thead>
          <tbody>${formSectoare}</tbody>
        </table>
        <div class="form-actions"><button class="btn" type="submit">Salvează porțiunile</button></div>
      </form>
      <p style="font-size:12px;color:var(--text-muted);max-width:880px;margin:8px 0 0">
        Aceleași lucruri se pot face și cu degetul, direct pe desen:
        <a href="/stocuri/ct-park/rand/${r.id}">deschide fața rândului</a> și apasă „Editez raftul".
      </p>

      <style>
        .ct-in { width:110px; padding:4px 6px; font-size:13px; }
        .ct-niv-butoane { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
      </style>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Rândul ${r.numar}`, active: "/stocuri/ct-park", body }));
  });

  router.post("/stocuri/ct-park/configurare/:id", async (ctx) => {
    const b = ctx.body;
    const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(ctx.params.id);
    if (!r) return redirect(ctx.res, "/stocuri/ct-park/configurare");
    const campuri = Math.max(1, Math.round(nr(b.campuri) || r.campuri));
    const niveluri = Math.max(1, Math.round(nr(b.niveluri) || r.niveluri));
    const perCamp = Math.max(1, Math.round(nr(b.locuri_pe_camp) || r.locuri_pe_camp));

    // Nu tăiem raftul de sub marfă. Dacă noile cifre ar lăsa pe dinafară un
    // loc pe care stă un palet, refuzăm și spunem care.
    //
    // Verificarea era un singur SQL cu `l.nivel > ?`, și a devenit greșită
    // când rândul a putut avea porțiuni de înălțimi diferite: cifra de aici
    // e doar implicitul câmpurilor fără porțiune proprie, iar un câmp dintr-un
    // sector de 5 niveluri nu trebuie tăiat fiindcă rândul a coborât la 3.
    const sect = await sectoareRand(r.id);
    const viitor = nivelurilePeCamp({ ...r, niveluri }, sect, campuri);
    const afara = await locuriInAfara(
      r.id,
      campuri,
      (c) => viitor.get(c) || 0,
      locuriLaViitor(r, sect, campuri, () => perCamp)
    );
    if (afara.length) {
      const mesaj = `Nu pot micșora rândul: pe locurile ${afara.slice(0, 10).map((a) => a.adresa).join(", ")} stă marfă. Scoate-o întâi din depozit.`;
      return redirect(ctx.res, `/stocuri/ct-park/configurare/${r.id}?eroare=${encodeURIComponent(mesaj)}`);
    }

    await db
      .prepare(
        `UPDATE ct_randuri SET numar = ?, eticheta = ?, campuri = ?, niveluri = ?, locuri_pe_camp = ?,
                latime_loc = ?, adancime_loc = ?, inaltime_nivel = ?, activ = ? WHERE id = ?`
      )
      .run(
        Math.max(1, Math.round(nr(b.numar) || r.numar)),
        CATEGORII.includes(String(b.eticheta || "")) ? String(b.eticheta) : null,
        campuri,
        niveluri,
        perCamp,
        Math.round(nr(b.latime_loc) || r.latime_loc),
        Math.round(nr(b.adancime_loc) || r.adancime_loc),
        Math.round(nr(b.inaltime_nivel) || r.inaltime_nivel),
        String(b.activ) === "0" ? 0 : 1,
        r.id
      );
    await regenereazaLocuri(r.id);
    redirect(ctx.res, "/stocuri/ct-park/configurare");
  });
}

// Locurile unui rând, refăcute din cifrele lui. Se adaugă ce lipsește și se
// șterge ce a rămas pe dinafară — dar niciodată un loc pe care stă marfă
// (ruta de salvare oprește asta înainte să ajungă aici).
async function regenereazaLocuri(randId) {
  const r = await db.prepare("SELECT * FROM ct_randuri WHERE id = ?").get(randId);
  if (!r) return;
  const { niveluri, peCamp, locuriLa } = await planRand(r);

  // Tot ce TREBUIE să existe după configurația de acum. Și înălțimea, și
  // lățimea se iau de pe CÂMP, nu de pe rând: pe câmpurile dintr-un sector
  // de 2 niveluri nu se generează locuri la nivelul 3, iar într-un câmp de
  // 2 paleți nu se generează poziția 3 — oricât de înalt sau de larg ar fi
  // restul rândului. Un loc generat degeaba nu e inofensiv: e o adresă pe
  // care sistemul o propune, iar omul se duce cu paletul la un raft care nu
  // există acolo.
  const cerute = new Set();
  for (const n of niveluri) {
    for (let camp = 1; camp <= nr(r.campuri); camp++) {
      if (n.nivel > (peCamp.get(camp) || 0)) continue;
      for (let poz = 1; poz <= locuriLa(camp, n.nivel); poz++) cerute.add(`${n.nivel}|${camp}|${poz}`);
    }
  }

  const existente = await db.prepare("SELECT id, nivel, camp, pozitie FROM ct_locuri WHERE rand_id = ?").all(randId);
  const h = new Set(existente.map((l) => `${l.nivel}|${l.camp}|${l.pozitie}`));
  for (const k of cerute) {
    if (h.has(k)) continue;
    const [nivel, camp, poz] = k.split("|").map(Number);
    await db
      .prepare("INSERT INTO ct_locuri (rand_id, nivel, camp, pozitie, adresa) VALUES (?, ?, ?, ?, ?)")
      .run(randId, nivel, camp, poz, adresaLoc(r.numar, camp, nivel, poz));
  }

  // Ce a rămas pe dinafară se șterge — dar niciodată un loc pe care stă
  // marfă. Rutele de salvare opresc asta înainte să ajungă aici, verificarea
  // de aici e plasa de siguranță.
  const ocupate = new Set((await db.prepare("SELECT loc_id FROM ct_ocupari").all()).map((o) => Number(o.loc_id)));
  for (const l of existente) {
    if (cerute.has(`${l.nivel}|${l.camp}|${l.pozitie}`)) continue;
    if (ocupate.has(Number(l.id))) continue;
    await db.prepare("DELETE FROM ct_locuri WHERE id = ?").run(l.id);
  }

  // Numărul rândului se poate schimba, deci adresele se rescriu mereu.
  const toate = await db.prepare("SELECT id, nivel, camp, pozitie FROM ct_locuri WHERE rand_id = ?").all(randId);
  for (const l of toate) {
    const a = adresaLoc(r.numar, l.camp, l.nivel, l.pozitie);
    await db.prepare("UPDATE ct_locuri SET adresa = ? WHERE id = ? AND adresa <> ?").run(a, l.id, a);
  }
}

module.exports = {
  register,
  // Rezumatul paletului, după ce i se întoarce marfă (lib/anulare-comanda.js).
  rescrieRezumat,
  // Submeniul Depozitului, filtrat pe drepturile omului — îl folosește și
  // pagina de stoc pe produse (modules/stoc-la-zi.js).
  subtabs,
  CATEGORII,
  puneMarfa,
  // Denumirea obligatorie și corectarea mărfii de pe palet.
  areNume,
  MESAJ_FARA_NUME,
  corecteazaMarfa,
  // Prețul de intrare: regula e aici, o folosesc și scanerul și recepția.
  pretDeIntrare,
  valutaPretului,
  pretStiut,
  pretInRegula,
  dinProductiaNoastra,
  costProdus,
  costDinProdus,
  scriePret,
  rotPret,
  MESAJ_FARA_PRET,
  punePret,
  punePretLaFel,
  SURSA_PRET_PUS,
  SURSA_PRET_CORECTAT,
  // Folosite și de scanerul din depozit (modules/ct-scaner.js): aceeași
  // ieșire, același rând de recepție, aceleași destinații ca în pagini.
  iesireIntreaga,
  iesirePartiala,
  iesirePeComanda,
  ceSeIaPeComanda,
  consumIntern,
  dinReceptie,
  liniiPalet,
  DESTINATII,
  etichetaDestinatie,
  comenziDeschise,
  eticheteCampuri,
  cheieMarfa,
  culoareMarfa,
  culoriDepozit,
  PALETA_MARFA,
  pozitii,
  ADANCIME,
  SPATE,
  CULOAR,
  adresaLoc,
  // Exportate pentru teste: forma rândului se poate verifica fără să treci
  // prin pagină, iar `bucatiRand` și `nivelurilePeCamp` sunt pur aritmetice.
  nivelurilePeCamp,
  paletiPeCamp,
  bucatiRand,
  sectoareRand,
  planRand,
  NIVEL_MAX,
  PALETI_MAX,
};
