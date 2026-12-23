// Strat de acces la baza de date — PostgreSQL (prin pachetul "pg").
// Aplicația rulează online (Render), deci are nevoie de o bază de date
// reală, cu backup, nu de un fișier local. Necesită variabila de mediu
// DATABASE_URL (Render o setează automat quando baza de date e legată de
// serviciul web).
"use strict";

const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  console.error(
    "Lipsește variabila de mediu DATABASE_URL. Aplicația are nevoie de o bază de date PostgreSQL " +
      "(pe Render: creează o bază de date și leag-o de serviciul web, se configurează automat)."
  );
  process.exit(1);
}

const isLocal = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isLocal ? false : { rejectUnauthorized: false },
});

pool.on("error", (err) => {
  console.error("Eroare neașteptată pe conexiunea la baza de date:", err);
});

// Compatibilitate cu stilul "db.prepare(sql).get/.all/.run(...)" folosit în
// restul aplicației, dar asincron (PostgreSQL nu suportă interogări
// sincrone). Placeholder-urile "?" din SQL sunt convertite automat în
// "$1, $2, ..." (sintaxa PostgreSQL).
function toPositional(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function prepare(sql) {
  const pgSql = toPositional(sql);
  return {
    async all(...args) {
      const res = await pool.query(pgSql, args);
      return res.rows;
    },
    async get(...args) {
      const res = await pool.query(pgSql, args);
      return res.rows[0];
    },
    async run(...args) {
      const res = await pool.query(pgSql, args);
      // Dacă interogarea a inclus "RETURNING id", îl expunem ca
      // lastInsertRowid (echivalentul din API-ul better-sqlite3 folosit
      // inițial), ca restul codului să nu trebuiască rescris.
      return {
        changes: res.rowCount,
        lastInsertRowid: res.rows[0] ? res.rows[0].id : undefined,
      };
    },
  };
}

async function exec(sql) {
  await pool.query(sql);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS parteneri (
  id SERIAL PRIMARY KEY,
  tip TEXT NOT NULL DEFAULT 'client',
  nume TEXT NOT NULL,
  cui TEXT,
  email TEXT,
  telefon TEXT,
  adresa TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS produse (
  id SERIAL PRIMARY KEY,
  cod TEXT,
  denumire TEXT NOT NULL,
  unitate_masura TEXT DEFAULT 'buc',
  pret_vanzare REAL DEFAULT 0,
  pret_achizitie REAL DEFAULT 0,
  cota_tva REAL DEFAULT 19,
  stoc_minim REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS depozite (
  id SERIAL PRIMARY KEY,
  denumire TEXT NOT NULL,
  locatie TEXT
);

CREATE TABLE IF NOT EXISTS miscari_stoc (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  depozit_id INTEGER NOT NULL REFERENCES depozite(id),
  tip TEXT NOT NULL,
  cantitate REAL NOT NULL,
  pret_unitar REAL,
  document_ref TEXT,
  data TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  observatii TEXT
);

CREATE TABLE IF NOT EXISTS comenzi (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  numar TEXT,
  data TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  status TEXT NOT NULL DEFAULT 'noua',
  observatii TEXT
);

CREATE TABLE IF NOT EXISTS comenzi_linii (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi(id),
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  cantitate REAL NOT NULL,
  pret_unitar REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS facturi (
  id SERIAL PRIMARY KEY,
  serie TEXT DEFAULT 'FCT',
  numar INTEGER,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  comanda_id INTEGER REFERENCES comenzi(id),
  directie TEXT NOT NULL DEFAULT 'vanzare',
  data_emiterii TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  data_scadenta TEXT,
  status TEXT NOT NULL DEFAULT 'emisa',
  observatii TEXT,
  sursa_import TEXT,
  smartbill_sync_la TEXT,
  smartbill_serie TEXT,
  smartbill_numar TEXT
);

CREATE TABLE IF NOT EXISTS facturi_linii (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL REFERENCES facturi(id),
  produs_id INTEGER REFERENCES produse(id),
  denumire TEXT NOT NULL,
  cantitate REAL NOT NULL,
  pret_unitar REAL NOT NULL,
  cota_tva REAL DEFAULT 19
);

CREATE TABLE IF NOT EXISTS plati (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL REFERENCES facturi(id),
  suma REAL NOT NULL,
  data TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  metoda TEXT DEFAULT 'transfer bancar',
  observatii TEXT
);

CREATE TABLE IF NOT EXISTS angajati (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  functie TEXT,
  departament TEXT,
  email TEXT,
  telefon TEXT,
  data_angajarii TEXT,
  salariu_baza REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS salarii (
  id SERIAL PRIMARY KEY,
  angajat_id INTEGER NOT NULL REFERENCES angajati(id),
  luna TEXT NOT NULL,
  salariu_brut REAL NOT NULL,
  bonusuri REAL DEFAULT 0,
  deduceri REAL DEFAULT 0,
  cas REAL DEFAULT 0,
  cass REAL DEFAULT 0,
  impozit REAL DEFAULT 0,
  salariu_net REAL DEFAULT 0,
  platit INTEGER DEFAULT 0,
  UNIQUE(angajat_id, luna)
);

-- Utilizatori (multi-user, cu roluri). Parola nu se stochează în clar —
-- doar hash + salt (vezi lib/auth.js).
CREATE TABLE IF NOT EXISTS utilizatori (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  parola_hash TEXT NOT NULL,
  parola_salt TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'vanzari',
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- CRM: istoricul de interacțiuni (apeluri, emailuri, întâlniri, notițe) cu
-- fiecare partener, plus o dată opțională de "următorul contact" (folosită
-- pentru lista de follow-up-uri de pe pagina /crm).
CREATE TABLE IF NOT EXISTS interactiuni (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER REFERENCES parteneri(id),
  tip TEXT NOT NULL DEFAULT 'nota',
  subiect TEXT,
  descriere TEXT,
  data TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  data_urmatoare_actiune TEXT
);

-- Rețete de produs (BOM) — din ce componente (alte produse din stoc) e
-- format un produs finit, și în ce cantitate. Folosit de modulul Producție.
CREATE TABLE IF NOT EXISTS retete_componente (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  componenta_id INTEGER NOT NULL REFERENCES produse(id),
  cantitate REAL NOT NULL DEFAULT 1
);

-- CRM: pipeline de vânzări (oportunități / lead-uri urmărite pe stadii).
CREATE TABLE IF NOT EXISTS oportunitati (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  titlu TEXT NOT NULL,
  valoare_estimata REAL DEFAULT 0,
  stadiu TEXT NOT NULL DEFAULT 'lead',
  data_estimata_inchidere TEXT,
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- CRM: lead-uri (contacte care încă NU sunt parteneri în ERP). Un lead
-- necalificat n-are ce căuta în lista de clienți — de-aia stă separat, și
-- abia la conversie devine partener + (opțional) oportunitate.
CREATE TABLE IF NOT EXISTS leaduri (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  companie TEXT,
  email TEXT,
  telefon TEXT,
  sursa TEXT DEFAULT 'manual',
  stadiu TEXT NOT NULL DEFAULT 'nou',
  scor INTEGER NOT NULL DEFAULT 0,
  atribuit_lui INTEGER REFERENCES utilizatori(id),
  partener_id INTEGER REFERENCES parteneri(id),
  observatii TEXT,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  ultima_activitate TEXT
);

-- Task-uri: se pot atribui oricărui utilizator și se pot lega de orice
-- entitate din ERP (partener, lead, oportunitate, comandă, factură).
CREATE TABLE IF NOT EXISTS taskuri (
  id SERIAL PRIMARY KEY,
  titlu TEXT NOT NULL,
  descriere TEXT,
  tip TEXT NOT NULL DEFAULT 'general',
  prioritate TEXT NOT NULL DEFAULT 'normala',
  status TEXT NOT NULL DEFAULT 'deschis',
  scadenta TEXT,
  atribuit_lui INTEGER REFERENCES utilizatori(id),
  creat_de INTEGER REFERENCES utilizatori(id),
  partener_id INTEGER REFERENCES parteneri(id),
  lead_id INTEGER REFERENCES leaduri(id),
  oportunitate_id INTEGER REFERENCES oportunitati(id),
  comanda_id INTEGER REFERENCES comenzi(id),
  factura_id INTEGER REFERENCES facturi(id),
  finalizat_la TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS taskuri_comentarii (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES taskuri(id),
  utilizator_id INTEGER REFERENCES utilizatori(id),
  text TEXT NOT NULL,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- CERERI DE DEZVOLTARE: ce vrea echipa sa se schimbe in SOFT.
--
-- De ce nu stau in "taskuri": acolo e munca firmei (suna clientul, verifica
-- factura). Aici e munca pe aplicatie, si are o poarta pe care taskurile
-- n-o au: o cerere nu ajunge sa fie facuta pana nu o aproba administratorul.
-- Puse la un loc, "schimba modulul de productie" ar sta langa "trimite
-- oferta", iar coada de dezvoltare n-ar mai putea fi citita dintr-o privire.
--
-- Starile: noua -> aprobata -> in_lucru -> livrata, plus respinsa cu motiv.
-- Doar administratorul muta o cerere din "noua"  oricine o poate scrie si
-- oricine poate comenta pe ea.
CREATE TABLE IF NOT EXISTS cereri_dezvoltare (
  id SERIAL PRIMARY KEY,
  titlu TEXT NOT NULL,
  descriere TEXT,
  modul TEXT,
  prioritate TEXT NOT NULL DEFAULT 'normala',
  stare TEXT NOT NULL DEFAULT 'noua',
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  decis_de INTEGER REFERENCES utilizatori(id),
  decis_la TEXT,
  motiv TEXT,
  livrat_la TEXT,
  note_livrare TEXT
);

CREATE TABLE IF NOT EXISTS cereri_dezvoltare_comentarii (
  id SERIAL PRIMARY KEY,
  cerere_id INTEGER NOT NULL REFERENCES cereri_dezvoltare(id),
  utilizator_id INTEGER REFERENCES utilizatori(id),
  text TEXT NOT NULL,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Inchiderea istoricului de facturi vechi.
--
-- DE CE exista: pana la importul de extrase bancare, ERP-ul nu stie nimic
-- despre platile catre furnizori. Fiecare factura de furnizor din 2021
-- incoace ramanea "emisa" si se aduna la "de platit" -- 55 de milioane pe
-- 19.09.2026, fata de ~6,5 milioane furnizori in balanta. Decizia lui Vali:
-- tot ce e mai vechi decat un prag ales de el se marcheaza achitat, ca sa
-- ramana doar ce se potriveste cu balanta.
--
-- Nu se sterge nimic si nu e drum fara intoarcere: fiecare inchidere isi
-- scrie aici id-urile atinse, deci se poate anula in intregime.
CREATE TABLE IF NOT EXISTS inchideri_istoric (
  id SERIAL PRIMARY KEY,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  facut_de INTEGER REFERENCES utilizatori(id),
  directie TEXT NOT NULL,
  prag TEXT NOT NULL,
  nr_documente INTEGER NOT NULL DEFAULT 0,
  suma REAL NOT NULL DEFAULT 0,
  ids TEXT,
  anulata_la TEXT,
  anulata_de INTEGER REFERENCES utilizatori(id)
);

-- Achizitii: ce ne oferteaza furnizorii, la ce pret si cand.
--
-- DE CE un set propriu de tabele, si nu „oferte" (alea sunt ofertele NOASTRE
-- catre clienti) si nici „produse": lucrul pe care ti-l oferteaza cinci
-- furnizori nu e un produs din nomenclator, e o CERINTA — „folie stretch
-- jumbo 15 microni" — iar fiecare furnizor ii pune alt nume, alta unitate si
-- alta cantitate minima. Daca am fi tinut ofertele pe produs_id, jumatate
-- n-ar fi avut unde sa stea: marfa pe care inca n-ai cumparat-o niciodata nu
-- exista in nomenclator.
--
-- Legatura cu nomenclatorul ramane optionala (produs_id): cand articolul
-- chiar corespunde unui produs, se leaga si se poate compara pretul ofertat
-- cu pretul real de achizitie.
CREATE TABLE IF NOT EXISTS ach_categorii (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  ordine INTEGER NOT NULL DEFAULT 100,
  activ INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS ach_articole (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  categorie_id INTEGER REFERENCES ach_categorii(id),
  produs_id INTEGER REFERENCES produse(id),
  um TEXT DEFAULT 'kg',
  specificatie TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ach_articole_categorie ON ach_articole (categorie_id);

-- O oferta = un pret, de la un furnizor, la o data. Furnizorul poate fi un
-- partener din ERP sau doar un nume scris de mana: multi dintre cei care
-- oferteaza (fabrici din Grecia, Ungaria, Turcia) nu sunt inca parteneri, si
-- nu are rost sa-i inregistrezi pana nu cumperi de la ei.
CREATE TABLE IF NOT EXISTS ach_oferte (
  id SERIAL PRIMARY KEY,
  articol_id INTEGER NOT NULL REFERENCES ach_articole(id),
  furnizor_id INTEGER REFERENCES parteneri(id),
  furnizor_text TEXT,
  pret REAL NOT NULL,
  moneda TEXT NOT NULL DEFAULT 'EUR',
  um TEXT,
  cantitate_min REAL,
  conditii TEXT,
  termen_livrare TEXT,
  data_ofertei TEXT NOT NULL,
  valabil_pana TEXT,
  sursa TEXT NOT NULL DEFAULT 'manual',
  email_id TEXT,
  email_subiect TEXT,
  email_de_la TEXT,
  observatii TEXT,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ach_oferte_articol ON ach_oferte (articol_id);
CREATE INDEX IF NOT EXISTS idx_ach_oferte_data ON ach_oferte (data_ofertei);

-- Pretul de referinta din piata, pentru fiecare articol.
--
-- DE CE: o oferta nu inseamna nimic singura. 1,39 €/kg la folie stretch pare
-- bun sau prost numai daca stii cat costa materia prima si cat cere piata. De
-- aia fiecare articol poate avea o estimare de piata, cu sursa si data ei, iar
-- pagina articolului arata pe fata diferenta: oferta cea mai buna e cu atat la
-- suta sub sau peste piata.
--
-- Se tine ca ISTORIC, nu ca un camp pe articol: piata se misca (LLDPE a urcat
-- 7,3% intr-o singura luna in septembrie 2026), si vrei sa vezi ca o oferta
-- buna acum sase luni e scumpa azi. Se afiseaza intotdeauna cea mai recenta.
--
-- pret si pret_max fac o banda: rar exista o singura cifra corecta, de obicei
-- e un interval. Cand piata da o singura valoare, pret_max ramane gol.
CREATE TABLE IF NOT EXISTS ach_piata (
  id SERIAL PRIMARY KEY,
  articol_id INTEGER NOT NULL REFERENCES ach_articole(id),
  pret REAL NOT NULL,
  pret_max REAL,
  moneda TEXT NOT NULL DEFAULT 'EUR',
  um TEXT,
  data TEXT NOT NULL,
  sursa TEXT,
  url TEXT,
  metoda TEXT,
  nota TEXT,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ach_piata_articol ON ach_piata (articol_id);

-- Curatarea facturilor duplicate.
--
-- DE CE: importul a bagat acelasi document de doua-trei ori. Pe 20.09.2026
-- erau 14 numere de vanzare duplicate, 20 de exemplare in plus si 145.658 lei
-- creante care nu exista. Raportul de restante le arata pe toate, corect: nu
-- el greseste, baza are copiile.
--
-- Curatarea pastreaza exemplarul cel mai vechi al fiecarui numar si le pune pe
-- celelalte pe activ = 0. Ca si inchiderea istoricului, se poate da inapoi:
-- id-urile atinse raman scrise aici.
CREATE TABLE IF NOT EXISTS curatari_duplicate (
  id SERIAL PRIMARY KEY,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  facut_de INTEGER REFERENCES utilizatori(id),
  directie TEXT NOT NULL,
  nr_documente INTEGER NOT NULL DEFAULT 0,
  suma REAL NOT NULL DEFAULT 0,
  ids TEXT,
  anulata_la TEXT,
  anulata_de INTEGER REFERENCES utilizatori(id)
);

-- DE CE: importul a pus denumirea produsului in coloana „UM", la mii de
-- produse. Repararea e o singura apasare care atinge foarte multe randuri, si
-- pana acum nu se putea da inapoi. Aici se scrie ce era inainte, produs cu
-- produs, ca sa existe un drum de intoarcere.
--
-- vechi tine un JSON cu [id, unitatea veche, unitatea pusa]. La desfacere se
-- pune inapoi doar acolo unde unitatea curenta e inca cea pusa de buton: daca
-- un om a schimbat-o intre timp, ramane cum a pus el.
CREATE TABLE IF NOT EXISTS reparatii_um (
  id SERIAL PRIMARY KEY,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  facut_de INTEGER REFERENCES utilizatori(id),
  nr_produse INTEGER NOT NULL DEFAULT 0,
  vechi TEXT,
  anulata_la TEXT,
  anulata_de INTEGER REFERENCES utilizatori(id)
);

-- Bugetul de venituri si cheltuieli.
--
-- DE CE, in cuvintele lui Vali: "un buget de venituri si cheltuieli detaliat
-- cu posibilitate de alterare a campurilor bazat pe ce am deja in conta, cu
-- comparatie 2025 si 2026 si bugetat si realizat pe 2027, la coloanele mari
-- de cheltuieli din balanta sa pot sparge in mai multe conturi related cu
-- categoria".
--
-- Ideea care tine tot: LINIA DE BUGET E O CATEGORIE, nu un cont. Un om nu
-- bugeteaza "contul 628", bugeteaza "servicii". Dar cifrele reale vin din
-- balanta, care e pe conturi. De-aia categoria strange mai multe conturi, iar
-- legatura se poate muta: aduni trei conturi intr-o categorie sau spargi o
-- categorie mare in trei, fara sa atingi balanta.
--
-- Un cont apartine unei SINGURE categorii intr-un an. Altfel ar fi numarat de
-- doua ori, iar totalul bugetului ar fi mai mare decat realitatea fara ca
-- nimic sa para in neregula.
CREATE TABLE IF NOT EXISTS buget_categorii (
  id SERIAL PRIMARY KEY,
  an INTEGER NOT NULL,
  fel TEXT NOT NULL,
  nume TEXT NOT NULL,
  ordine INTEGER NOT NULL DEFAULT 100,
  bugetat REAL NOT NULL DEFAULT 0,
  nota TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_buget_categorii_an ON buget_categorii (an, fel, ordine);

CREATE TABLE IF NOT EXISTS buget_conturi (
  id SERIAL PRIMARY KEY,
  categorie_id INTEGER NOT NULL REFERENCES buget_categorii(id),
  cont TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_buget_conturi_unic ON buget_conturi (categorie_id, cont);

-- Bugetul pe luna si pe subcont.
--
-- DE CE: un buget anual pe categorie nu se poate urmari. Vali a cerut si
-- defalcarea pe subconturi, si bugetat/realizat la nivel de luna — adica exact
-- granularitatea la care se vede daca o luna a iesit din plan.
--
-- cont NULL = cifra scrisa pe categorie pentru luna aia. cont completat =
-- cifra scrisa pe un subcont anume. Regula intre ele e una singura si se
-- scrie pe pagina: suma subconturilor bate cifra de categorie, iar cifra de
-- categorie bate anualul impartit la 12. Fara regula asta ar exista trei
-- cifre care arata la fel de oficial si nimeni n-ar sti care intra in total.
CREATE INDEX IF NOT EXISTS idx_buget_conturi_cont ON buget_conturi (cont);

CREATE TABLE IF NOT EXISTS buget_valori (
  id SERIAL PRIMARY KEY,
  an INTEGER NOT NULL,
  luna INTEGER NOT NULL,
  categorie_id INTEGER NOT NULL REFERENCES buget_categorii(id),
  cont TEXT,
  suma REAL NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_buget_valori_unic ON buget_valori (an, luna, categorie_id, COALESCE(cont, ''));
CREATE INDEX IF NOT EXISTS idx_buget_valori_an ON buget_valori (an, categorie_id);

-- Inventarul fizic: numaram marfa si o punem fata in fata cu scripticul.
--
-- DE CE, in cuvintele lui Vali: "sa verificam fizic produsele din stoc la zi
-- cu realitatea, si sa putem ajusta fizic dupa ce vedem comparativ si ne da
-- exact ce diferente avem si ce valoare la pret de intrare a acelei marfi".
--
-- Doua idei stau la baza:
--
--   1. INVENTARUL E O SESIUNE, nu o apasare. Se deschide, se numara pe rand
--      (poate dura o zi), se vede comparativ, si abia apoi se aplica. Intre
--      timp NIMIC nu se schimba in stoc.
--
--   2. SCRIPTICUL SE FOTOGRAFIAZA LA DESCHIDERE. Daca l-am citi la aplicare,
--      o intrare facuta intre timp ar aparea drept diferenta de inventar si
--      am corecta o cifra care era corecta.
--
-- Aplicarea scrie miscari de tip "inventar" (vezi lib/stoc.js: un inventar
-- inlocuieste stocul, nu se aduna la el), fiecare purtand document_ref
-- "inventar:<id>". De-aia se poate si desface: se sterg exact acele miscari,
-- nimic altceva.
CREATE TABLE IF NOT EXISTS inventare (
  id SERIAL PRIMARY KEY,
  depozit_id INTEGER NOT NULL REFERENCES depozite(id),
  nume TEXT,
  stare TEXT NOT NULL DEFAULT 'deschis',
  deschis_de INTEGER REFERENCES utilizatori(id),
  deschis_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  aplicat_de INTEGER REFERENCES utilizatori(id),
  aplicat_la TEXT,
  desfacut_de INTEGER REFERENCES utilizatori(id),
  desfacut_la TEXT,
  observatii TEXT
);

-- O linie pe produs. "scriptic" e fotografia de la deschidere, "numarat" e ce
-- s-a gasit fizic si ramane NULL pana cand chiar numara cineva: zero gasit si
-- nenumarat inca sunt doua lucruri diferite, iar confundarea lor ar sterge
-- stocul produselor la care nu s-a ajuns.
CREATE TABLE IF NOT EXISTS inventare_linii (
  id SERIAL PRIMARY KEY,
  inventar_id INTEGER NOT NULL REFERENCES inventare(id),
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  scriptic REAL NOT NULL DEFAULT 0,
  numarat REAL,
  pret_intrare REAL,
  pret_din TEXT,
  numarat_de INTEGER REFERENCES utilizatori(id),
  numarat_la TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventare_linii_unic ON inventare_linii (inventar_id, produs_id);
CREATE INDEX IF NOT EXISTS idx_inventare_depozit ON inventare (depozit_id, stare);

-- Marketing: oamenii din spatele firmelor.
--
-- DE CE un tabel propriu si nu campul de email din parteneri: partenerul are UN
-- email, al firmei. Dar la Aquila vorbesti cu trei oameni, fiecare cu adresa
-- lui, iar de ziua unuia nu-i scrii pe adresa de facturare. Contactul e
-- persoana, iar partenerul e firma din care face parte.
--
-- firma_text exista pentru cazul in care persoana vine de la o firma care nu
-- e inca partener in ERP: un furnizor care ne-a ofertat o data, un lead. Nu
-- inventam un partener doar ca sa avem unde pune omul.
--
-- data_nastere e optionala si poate veni fara an, ca „--03-14": de multe ori
-- stii ziua, nu si anul, iar asta nu trebuie sa te impiedice s-o scrii.
--
-- confirmata spune daca data a fost pusa de un om sau dedusa de import. Numai
-- cele confirmate intra in trimiterea automata de la ora 13 — o felicitare
-- trimisa din greseala, pe o data culeasa strambde dintr-o factura, e mai rea
-- decat una netrimisa.
CREATE TABLE IF NOT EXISTS mk_contacte (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER REFERENCES parteneri(id),
  firma_text TEXT,
  nume TEXT NOT NULL,
  functie TEXT,
  email TEXT,
  telefon TEXT,
  data_nastere TEXT,
  nastere_confirmata INTEGER NOT NULL DEFAULT 0,
  sursa TEXT NOT NULL DEFAULT 'manual',
  observatii TEXT,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_mk_contacte_partener ON mk_contacte (partener_id);
CREATE INDEX IF NOT EXISTS idx_mk_contacte_nastere ON mk_contacte (data_nastere);

-- Nimic nu se pierde: orice modificare a unui contact se scrie aici, cu cine
-- si cand. Stergerea e doar a administratorului, si tot aici ramane urma.
-- La trimitere se foloseste intotdeauna valoarea curenta, adica cea mai noua.
CREATE TABLE IF NOT EXISTS mk_contacte_istoric (
  id SERIAL PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES mk_contacte(id),
  camp TEXT NOT NULL,
  valoare_veche TEXT,
  valoare_noua TEXT,
  schimbat_de INTEGER REFERENCES utilizatori(id),
  schimbat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_mk_istoric_contact ON mk_contacte_istoric (contact_id);

-- Felicitarile trimise. Raman toate, si cele trimise de om, si cele plecate
-- automat, ca sa se vada cine a scris si cand — si ca sa nu plece de doua ori
-- in aceeasi zi catre acelasi om.
CREATE TABLE IF NOT EXISTS mk_aniversari (
  id SERIAL PRIMARY KEY,
  contact_id INTEGER REFERENCES mk_contacte(id),
  ziua TEXT NOT NULL,
  email TEXT,
  de_la TEXT,
  subiect TEXT,
  mesaj TEXT,
  trimis_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  trimis_de INTEGER REFERENCES utilizatori(id),
  automat INTEGER NOT NULL DEFAULT 0,
  stare TEXT NOT NULL DEFAULT 'trimis',
  eroare TEXT
);
CREATE INDEX IF NOT EXISTS idx_mk_aniversari_zi ON mk_aniversari (ziua);

-- Emailuri trimise din CRM. Corpul se păstrează ca istoric, ca discuția cu
-- un client să nu depindă de căsuța poștală a unui singur agent.
-- Comenzi de producție ("comenzi în lucru") — flux separat de comenzile de
-- vânzare: agentul inițiază comanda cu data SOLICITATĂ de client, producția
-- răspunde cu data PROPUSĂ și pornește lucrul, iar statusul curge
-- nouă → în producție → finalizată → facturată (sau anulată).
CREATE TABLE IF NOT EXISTS comenzi_productie (
  id SERIAL PRIMARY KEY,
  numar TEXT,
  initiator TEXT,
  initiator_id INTEGER,
  partener_id INTEGER,
  client_text TEXT,
  tip_produs TEXT,
  cantitate TEXT,
  data_initiere TEXT,
  data_solicitata TEXT,
  data_propusa TEXT,
  start_productie TEXT,
  data_finalizare TEXT,
  status TEXT NOT NULL DEFAULT 'noua',
  observatii TEXT,
  reteta TEXT,
  sursa TEXT DEFAULT 'manual',
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Tranzacții bancare importate din extrasul de cont, pentru reconcilierea
-- automată cu facturile emise/primite. Suma e semnată: pozitiv = încasare,
-- negativ = plată.
CREATE TABLE IF NOT EXISTS tranzactii_banca (
  id SERIAL PRIMARY KEY,
  data TEXT NOT NULL,
  suma REAL NOT NULL,
  descriere TEXT,
  referinta TEXT,
  factura_id INTEGER REFERENCES facturi(id),
  status TEXT NOT NULL DEFAULT 'nepotrivita',
  potrivire_motiv TEXT,
  fisier TEXT,
  amprenta TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_tranz_amprenta ON tranzactii_banca (amprenta);

-- Balanțe SmartBill Conta încărcate ca istoric (snapshot pe perioadă) —
-- sursa indicatorilor bancari reali (capitaluri, îndatorare, lichiditate)
-- și a comparațiilor multi-an pe cifre contabile complete.
CREATE TABLE IF NOT EXISTS balante_snapshot (
  id SERIAL PRIMARY KEY,
  eticheta TEXT NOT NULL,
  data_de_la TEXT,
  data_pana TEXT NOT NULL,
  cont TEXT NOT NULL,
  denumire TEXT,
  si_d REAL DEFAULT 0, si_c REAL DEFAULT 0,
  r_d REAL DEFAULT 0, r_c REAL DEFAULT 0,
  ts_d REAL DEFAULT 0, ts_c REAL DEFAULT 0,
  sf_d REAL DEFAULT 0, sf_c REAL DEFAULT 0,
  fisier TEXT,
  incarcat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_balsnap_eticheta ON balante_snapshot (eticheta);

-- Intrări manuale de cash flow (forecast): chirii, rate, taxe, salarii,
-- încasări promise — ce nu reiese din facturile din sistem. Cele recurente
-- se repetă lunar în proiecție până la data de sfârșit (dacă e setată).
CREATE TABLE IF NOT EXISTS cashflow_manual (
  id SERIAL PRIMARY KEY,
  tip TEXT NOT NULL DEFAULT 'iesire',
  suma REAL NOT NULL,
  data TEXT NOT NULL,
  descriere TEXT NOT NULL,
  recurent_lunar INTEGER NOT NULL DEFAULT 0,
  pana_la TEXT,
  creat_de INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Firmele grupului. Cash Machine și Warehouse All lucrează cu ACEIAȘI
-- clienți și furnizori și își facturează una alteia — deci în rapoartele
-- de grup facturile dintre ele trebuie ELIMINATE (altfel același leu e
-- numărat de două ori: o dată ca venit la una, o dată ca și cost la
-- cealaltă). Partenerii rămân comuni, o singură listă pentru tot grupul.
CREATE TABLE IF NOT EXISTS firme (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  cui TEXT,
  culoare TEXT DEFAULT '#2f5d9c',
  in_grup INTEGER NOT NULL DEFAULT 1,
  implicita INTEGER NOT NULL DEFAULT 0
);

-- Costul lunar real al fiecărui om din echipă: salariu + contribuții +
-- mașină + carburant + altele. Ținut ca ISTORIC (fiecare rând e valabil de
-- la o dată încolo), ca să nu se strice rapoartele pe lunile trecute când
-- se mărește un salariu sau se schimbă mașina.
--
-- Costul pentru firmă = salariul BRUT + CAM (contribuția asiguratorie
-- pentru muncă, plătită de angajator peste brut) + costurile cu mașina.
-- CAS/CASS/impozitul se rețin DIN brut, deci nu se adună peste el — altfel
-- costul ar ieși umflat.
-- CRM: oferte, cu versionare.
--
-- O ofertă nu se corectează peste ea însăși: fiecare revizie e o linie nouă,
-- cu versiune+1, care arată spre rădăcină (radacina_id). Cea veche rămâne
-- pe „inlocuita", ca să se vadă exact ce i-ai trimis clientului și când —
-- altfel, la o discuție despre preț, nimeni nu mai știe ce s-a promis.
CREATE TABLE IF NOT EXISTS oferte (
  id SERIAL PRIMARY KEY,
  numar TEXT,
  versiune INTEGER NOT NULL DEFAULT 1,
  radacina_id INTEGER,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  oportunitate_id INTEGER REFERENCES oportunitati(id),
  agent_id INTEGER REFERENCES utilizatori(id),
  titlu TEXT,
  status TEXT NOT NULL DEFAULT 'ciorna',
  valabil_pana TEXT,
  observatii TEXT,
  motiv_respingere TEXT,
  trimisa_la TEXT,
  acceptata_la TEXT,
  contract_id INTEGER,
  comanda_id INTEGER REFERENCES comenzi(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_oferte_partener ON oferte (partener_id);
CREATE INDEX IF NOT EXISTS idx_oferte_radacina ON oferte (radacina_id);

CREATE TABLE IF NOT EXISTS oferte_linii (
  id SERIAL PRIMARY KEY,
  oferta_id INTEGER NOT NULL REFERENCES oferte(id),
  produs_id INTEGER REFERENCES produse(id),
  denumire TEXT NOT NULL,
  um TEXT DEFAULT 'buc',
  cantitate REAL NOT NULL DEFAULT 1,
  pret_unitar REAL NOT NULL DEFAULT 0,
  cota_tva REAL NOT NULL DEFAULT 21
);
CREATE INDEX IF NOT EXISTS idx_oferte_linii ON oferte_linii (oferta_id);

-- Contracte. Se pot naște dintr-o ofertă acceptată sau direct — de-aia
-- oferta_id e opțional. Din orice pas se poate sări direct la contract sau
-- la comandă: fluxul e o sugestie, nu o cușcă.
CREATE TABLE IF NOT EXISTS contracte (
  id SERIAL PRIMARY KEY,
  numar TEXT,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  oferta_id INTEGER REFERENCES oferte(id),
  agent_id INTEGER REFERENCES utilizatori(id),
  titlu TEXT,
  valoare REAL NOT NULL DEFAULT 0,
  data_semnare TEXT,
  data_start TEXT,
  data_final TEXT,
  status TEXT NOT NULL DEFAULT 'in_lucru',
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_contracte_partener ON contracte (partener_id);

-- Profitabilitatea pe produs, așa cum o calculează SmartBill Gestiune, cu
-- costul real al bunurilor vândute. O ținem separat de „produse" pentru că e
-- o fotografie pe o perioadă, nu o proprietate a produsului: același produs
-- are altă marjă de la o lună la alta.
CREATE TABLE IF NOT EXISTS profit_produs (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER,
  denumire TEXT NOT NULL,
  cod TEXT,
  gestiune TEXT,
  vanzari_brute REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  vanzari_nete REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  profit REAL NOT NULL DEFAULT 0,
  marja_pct REAL NOT NULL DEFAULT 0,
  perioada TEXT,
  actualizat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_profit_produs_den ON profit_produs (denumire);

-- Cutia poștală a punții de import. Datele citite din browser aterizează
-- aici, NU direct în tabelele reale: administratorul vede ce a sosit și
-- apasă „Aplică". Așa ruta de primire n-are nevoie de nicio parolă sau
-- token — nimic din ce intră nu atinge datele firmei fără aprobare.
CREATE TABLE IF NOT EXISTS punte_staging (
  id SERIAL PRIMARY KEY,
  tip TEXT NOT NULL,
  randuri INTEGER NOT NULL DEFAULT 0,
  octeti INTEGER NOT NULL DEFAULT 0,
  continut TEXT NOT NULL,
  sursa TEXT,
  primit_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  aplicat_la TEXT,
  rezultat TEXT
);
CREATE INDEX IF NOT EXISTS idx_punte_staging_primit ON punte_staging (primit_la);

-- Jurnalul sincronizarilor automate de noapte. Fara el, singura urma a unei
-- rulari erau logurile de acces ale serverului, in care o rulare care n-a
-- gasit nimic arata exact ca una care a esuat.
CREATE TABLE IF NOT EXISTS sync_rulari (
  id SERIAL PRIMARY KEY,
  pornit_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  stare TEXT NOT NULL DEFAULT 'ok',
  sursa TEXT,
  gasit INTEGER NOT NULL DEFAULT 0,
  importat INTEGER NOT NULL DEFAULT 0,
  nota TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_rulari_pornit ON sync_rulari (pornit_la);

CREATE TABLE IF NOT EXISTS punti_import (
  token TEXT PRIMARY KEY,
  creat_de INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  expira_la TEXT NOT NULL,
  folosit_de TEXT,
  randuri_primite INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alias_parteneri (
  id SERIAL PRIMARY KEY,
  alias TEXT NOT NULL,
  partener_id INTEGER NOT NULL,
  sursa TEXT DEFAULT 'manual',
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_alias_alias ON alias_parteneri (alias);

CREATE TABLE IF NOT EXISTS alocari_clienti (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL,
  utilizator_id INTEGER NOT NULL,
  procent REAL NOT NULL DEFAULT 100,
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_alocari_partener ON alocari_clienti (partener_id);
CREATE INDEX IF NOT EXISTS idx_alocari_utilizator ON alocari_clienti (utilizator_id);

CREATE TABLE IF NOT EXISTS costuri_personal (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER,
  angajat_id INTEGER,
  valabil_de_la TEXT NOT NULL,
  salariu_brut REAL NOT NULL DEFAULT 0,
  cam_procent REAL NOT NULL DEFAULT 2.25,
  cost_masina REAL NOT NULL DEFAULT 0,
  masina_detalii TEXT,
  cost_carburant REAL NOT NULL DEFAULT 0,
  alte_costuri REAL NOT NULL DEFAULT 0,
  alte_detalii TEXT,
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_costuri_pers ON costuri_personal (utilizator_id, valabil_de_la);

-- Data angajării, ca istoricul de cost să știe de când începe.

-- Sesiunile de login, ținute în BAZA DE DATE, nu în memoria procesului.
-- Cu sesiuni în memorie, fiecare redeploy sau restart al serviciului
-- deconecta toți utilizatorii — inacceptabil când 4 oameni intră zilnic.
CREATE TABLE IF NOT EXISTS sesiuni (
  token TEXT PRIMARY KEY,
  utilizator_id INTEGER NOT NULL,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  expira_la TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sesiuni_exp ON sesiuni (expira_la);

-- ========================= CONTABILITATE =========================
-- Planul de conturi. Se populează automat la prima pornire din
-- lib/plan-conturi.js, dar rămâne editabil (poți adăuga analitice proprii).
CREATE TABLE IF NOT EXISTS plan_conturi (
  simbol TEXT PRIMARY KEY,
  denumire TEXT NOT NULL,
  functiune TEXT NOT NULL DEFAULT 'B',
  clasa TEXT,
  grupa TEXT,
  activ INTEGER NOT NULL DEFAULT 1
);

-- Înregistrări contabile (o linie = o sumă pe un cont, pe debit sau credit).
-- Un document generează mai multe linii, legate prin acelaşi nota_id.
--
-- „sursa" spune de unde vine linia şi cine are voie s-o şteargă:
--   auto         — generată din documentele ERP (se regenerează integral)
--   sold_initial — soldurile de deschidere preluate din balanţa contabilului
--   manual       — notă contabilă introdusă de om (NU se atinge la regenerare)
CREATE TABLE IF NOT EXISTS inregistrari_contabile (
  id SERIAL PRIMARY KEY,
  nota_id TEXT NOT NULL,
  data TEXT NOT NULL,
  cont TEXT NOT NULL,
  debit REAL NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0,
  explicatie TEXT,
  document_tip TEXT,
  document_id INTEGER,
  partener_id INTEGER,
  sursa TEXT NOT NULL DEFAULT 'auto',
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

CREATE INDEX IF NOT EXISTS idx_inreg_data ON inregistrari_contabile (data);
CREATE INDEX IF NOT EXISTS idx_inreg_cont ON inregistrari_contabile (cont);
CREATE INDEX IF NOT EXISTS idx_inreg_sursa ON inregistrari_contabile (sursa);

-- Jurnal al regenerărilor, ca să ştii când a fost recalculată ultima dată
-- contabilitatea şi pe ce volum de documente.
CREATE TABLE IF NOT EXISTS contabilitate_rulari (
  id SERIAL PRIMARY KEY,
  rulat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  linii_generate INTEGER,
  documente INTEGER,
  durata_ms INTEGER,
  declansat_de TEXT
);

-- Notificări de recuperare a creanțelor (dunning). Se păstrează fiecare mesaj
-- trimis, ca să se vadă exact ce i s-a scris clientului și când -- la o
-- discuție despre restanțe, "v-am tot scris" nu ține loc de dovadă.
-- Setări simple, cheie-valoare, pentru lucrurile care nu merită tabel propriu
-- (de ex. de la ce dată încolo scadențarul trimite notificări automate).
-- Agenda din afara ERP-ului: întâlniri din Google Calendar, remindere și
-- task-uri programate. ERP-ul nu poate întreba singur Google-ul, așa că le
-- sincronizează Claude periodic, iar „actualizat_la" spune cât de proaspete sunt.
CREATE TABLE IF NOT EXISTS agenda_externa (
  id SERIAL PRIMARY KEY,
  sursa TEXT NOT NULL DEFAULT 'calendar',
  titlu TEXT NOT NULL,
  detalii TEXT,
  incepe_la TEXT,
  se_termina_la TEXT,
  link TEXT,
  cheie_externa TEXT,
  actualizat_la TEXT
);

-- Știri relevante pentru business, sincronizate periodic. Ținem și motivul
-- pentru care contează — un titlu fără „de ce mă privește" e zgomot.
CREATE TABLE IF NOT EXISTS stiri (
  id SERIAL PRIMARY KEY,
  titlu TEXT NOT NULL,
  sursa TEXT,
  url TEXT,
  rezumat TEXT,
  zona TEXT NOT NULL DEFAULT 'local',
  relevanta TEXT,
  publicat_la TEXT,
  adaugat_la TEXT
);

CREATE TABLE IF NOT EXISTS setari_app (
  cheie TEXT PRIMARY KEY,
  valoare TEXT,
  actualizat_la TEXT
);

CREATE TABLE IF NOT EXISTS notificari_facturi (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL REFERENCES facturi(id),
  partener_id INTEGER REFERENCES parteneri(id),
  tip TEXT NOT NULL DEFAULT 'intarziere',
  zile INTEGER,
  catre TEXT,
  subiect TEXT,
  corp TEXT,
  automat INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'trimis',
  eroare TEXT,
  utilizator_id INTEGER REFERENCES utilizatori(id),
  trimis_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS emailuri (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER REFERENCES utilizatori(id),
  partener_id INTEGER REFERENCES parteneri(id),
  lead_id INTEGER REFERENCES leaduri(id),
  oportunitate_id INTEGER REFERENCES oportunitati(id),
  catre TEXT NOT NULL,
  cc TEXT,
  subiect TEXT NOT NULL,
  corp TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'trimis',
  eroare TEXT,
  trimis_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Rezervare de stoc pentru o linie de comanda. Agentul poate tine marfa
-- deoparte, dar nu la nesfarsit: „expira_la" e ora la care rezervarea cade
-- singura, iar marfa redevine disponibila pentru toata lumea.
CREATE TABLE IF NOT EXISTS rezervari_stoc (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL,
  linie_id INTEGER,
  produs_id INTEGER NOT NULL,
  cantitate REAL NOT NULL DEFAULT 0,
  creata_la TEXT,
  expira_la TEXT,
  stare TEXT NOT NULL DEFAULT 'activa',
  creata_de TEXT
);

-- Ce lipseste din depozit si de unde se aduce: de la un tert (furnizor) sau
-- din productie proprie. Un rand se naste cand operatorul din depozit vede
-- ca stocul nu acopera comanda.
CREATE TABLE IF NOT EXISTS aprovizionari (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER,
  linie_id INTEGER,
  produs_id INTEGER NOT NULL,
  cantitate REAL NOT NULL DEFAULT 0,
  sursa TEXT NOT NULL DEFAULT 'tert',
  furnizor_id INTEGER,
  productie_id INTEGER,
  termen_cerut TEXT,
  termen_confirmat TEXT,
  status TEXT NOT NULL DEFAULT 'ceruta',
  cerut_de TEXT,
  creata_la TEXT,
  raspuns TEXT,
  observatii TEXT
);

-- Drumul invers: productia cere materie prima de la depozit. Depozitul
-- valideaza si da un termen, exact ca productia pentru comenzile lui.
CREATE TABLE IF NOT EXISTS cereri_materie_prima (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER,
  descriere TEXT,
  cantitate REAL NOT NULL DEFAULT 0,
  um TEXT DEFAULT 'kg',
  termen_cerut TEXT,
  termen_confirmat TEXT,
  status TEXT NOT NULL DEFAULT 'ceruta',
  cerut_de TEXT,
  productie_id INTEGER,
  creata_la TEXT,
  raspuns TEXT,
  observatii TEXT
);

-- Categorii si formule pentru calculatorul de pret. Formula e o expresie
-- simpla peste variabilele definite in „campuri", evaluata controlat.
CREATE TABLE IF NOT EXISTS calculator_categorii (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  descriere TEXT,
  campuri TEXT,
  formula_cost TEXT,
  um TEXT DEFAULT 'kg',
  activ INTEGER NOT NULL DEFAULT 1,
  actualizat_la TEXT
);

-- PRODUCTIE: utilajele din atelier. Capacitatea NU e o proprietate a
-- masinii, ci a perechii masina-produs: aceeasi masina scoate 40 de role pe
-- ora dintr-un produs si 6 din altul. De-aia sta in tabelul de mai jos, nu
-- aici. Aici stau doar lucrurile care tin de masina insasi: cati oameni ii
-- trebuie ca sa mearga si cate ore pe zi e disponibila.
CREATE TABLE IF NOT EXISTS utilaje (
  id SERIAL PRIMARY KEY,
  cod TEXT,
  denumire TEXT NOT NULL,
  descriere TEXT,
  locatie TEXT,
  operatori_necesari INTEGER NOT NULL DEFAULT 1,
  ore_pe_zi REAL NOT NULL DEFAULT 8,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Cat scoate un utilaj dintr-un produs intr-o ora. Cifra o scrie operatorul,
-- nu o deduce nimeni din facturi: e cunoasterea din atelier. „produs_text"
-- exista pentru cazul in care produsul comandat nu e inca in catalog, ca sa
-- se poata estima si atunci.
CREATE TABLE IF NOT EXISTS utilaje_capacitate (
  id SERIAL PRIMARY KEY,
  utilaj_id INTEGER NOT NULL REFERENCES utilaje(id),
  produs_id INTEGER,
  produs_text TEXT,
  cantitate_ora REAL NOT NULL DEFAULT 0,
  um TEXT,
  timp_pregatire REAL NOT NULL DEFAULT 0,
  observatii TEXT
);

-- Oamenii din productie. Legati de „angajati" acolo unde persoana e pe stat,
-- ca sa nu se tina numele in doua locuri, dar se poate scrie si un nume
-- liber (colaborator, om nou, schimb de noapte imprumutat).
CREATE TABLE IF NOT EXISTS resurse (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  angajat_id INTEGER,
  functie TEXT,
  schimb TEXT,
  ore_pe_zi REAL NOT NULL DEFAULT 8,
  activ INTEGER NOT NULL DEFAULT 1,
  observatii TEXT
);

-- Ce utilaj stie sa lucreze fiecare om. Fara asta, „cine poate lucra comanda
-- asta" n-are raspuns, iar planificarea e doar o lista de masini.
CREATE TABLE IF NOT EXISTS resurse_competente (
  id SERIAL PRIMARY KEY,
  resursa_id INTEGER NOT NULL REFERENCES resurse(id),
  utilaj_id INTEGER NOT NULL REFERENCES utilaje(id),
  nivel INTEGER NOT NULL DEFAULT 2
);

-- Alocarea unei comenzi de productie pe un utilaj, la o data si o ora, cu
-- oamenii pusi pe ea. O comanda poate avea mai multe alocari (doua zile pe
-- aceeasi masina, sau doua masini in paralel).
CREATE TABLE IF NOT EXISTS alocari_productie (
  id SERIAL PRIMARY KEY,
  comanda_productie_id INTEGER NOT NULL REFERENCES comenzi_productie(id),
  utilaj_id INTEGER REFERENCES utilaje(id),
  data TEXT NOT NULL,
  ora_start REAL NOT NULL DEFAULT 8,
  ore REAL NOT NULL DEFAULT 0,
  cantitate REAL,
  status TEXT NOT NULL DEFAULT 'planificata',
  observatii TEXT,
  creat_de TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS alocari_resurse (
  id SERIAL PRIMARY KEY,
  alocare_id INTEGER NOT NULL REFERENCES alocari_productie(id),
  resursa_id INTEGER NOT NULL REFERENCES resurse(id)
);

-- DEPOZIT CT-PARK: harta locurilor de palet.
--
-- Un rand de raft e impartit in campuri (deschiderile dintre montanti) si in
-- niveluri. Fiecare camp, la fiecare nivel, tine trei paleti unul langa
-- altul. Adresa unui loc e „R3-05-2-1": randul 3, campul 5, nivelul 2,
-- pozitia 1. Aia se scrie pe eticheta si aia se striga in hala.
CREATE TABLE IF NOT EXISTS ct_randuri (
  id SERIAL PRIMARY KEY,
  numar INTEGER NOT NULL,
  eticheta TEXT,
  niveluri INTEGER NOT NULL DEFAULT 4,
  campuri INTEGER NOT NULL DEFAULT 10,
  locuri_pe_camp INTEGER NOT NULL DEFAULT 3,
  latime_loc INTEGER NOT NULL DEFAULT 900,
  adancime_loc INTEGER NOT NULL DEFAULT 1100,
  inaltime_nivel INTEGER NOT NULL DEFAULT 1800,
  depozit_id INTEGER,
  activ INTEGER NOT NULL DEFAULT 1
);

-- Un loc de palet. „categorie" se pune pe zona de trei locuri dintr-un camp,
-- nu pe locul singur — asa a cerut depozitul: zona de trei paleti e unitatea
-- pe care o rezervi unei categorii de marfa.
CREATE TABLE IF NOT EXISTS ct_locuri (
  id SERIAL PRIMARY KEY,
  rand_id INTEGER NOT NULL REFERENCES ct_randuri(id),
  nivel INTEGER NOT NULL,
  camp INTEGER NOT NULL,
  pozitie INTEGER NOT NULL,
  adresa TEXT NOT NULL,
  categorie TEXT,
  blocat INTEGER NOT NULL DEFAULT 0
);

-- Un palet intrat in depozit. Marfa lata sta pe doua sau trei locuri: de-aia
-- legatura palet-loc e un tabel separat, nu o coloana.
CREATE TABLE IF NOT EXISTS ct_paleti (
  id SERIAL PRIMARY KEY,
  cod TEXT NOT NULL,
  produs_id INTEGER,
  produs_text TEXT,
  cantitate REAL,
  um TEXT,
  lot TEXT,
  categorie TEXT,
  data_intrare TEXT NOT NULL,
  data_iesire TEXT,
  observatii TEXT,
  creat_de TEXT
);

-- Iesirile de marfa din CT-Park.
--
-- Un palet nu pleaca "in gol": la iesire se spune obligatoriu unde se duce —
-- in productie, la fulfillment, sau pe o comanda anume. De-aia destinatia e
-- coloana, nu observatie.
--
-- Clientul, numarul comenzii si adresa de unde a plecat se scriu aici ca
-- fotografie, nu prin JOIN: peste sase luni comanda poate fi redenumita sau
-- stearsa, iar eticheta tiparita trebuie sa ramana adevarata.
CREATE TABLE IF NOT EXISTS ct_iesiri (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  destinatie TEXT NOT NULL,
  comanda_id INTEGER,
  client TEXT,
  comanda_numar TEXT,
  comanda_data TEXT,
  adresa TEXT,
  data TEXT NOT NULL,
  observatii TEXT,
  creat_de TEXT
);

CREATE TABLE IF NOT EXISTS ct_ocupari (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  loc_id INTEGER NOT NULL REFERENCES ct_locuri(id)
);

-- Nivelurile unui rand, cand nu sunt toate la fel.
--
-- Un rand are N niveluri, iar pana acum toate aveau aceeasi inaltime si
-- acelasi numar de paleti pe camp. In realitate nivelul de jos tine paleti
-- inalti, iar cel de sus cutii mici. Tabelul asta tine DOAR abaterile: un
-- nivel care nu are rand aici mosteneste cifrele randului, deci un depozit
-- configurat inainte merge mai departe fara nicio migrare de date.
CREATE TABLE IF NOT EXISTS ct_niveluri (
  id SERIAL PRIMARY KEY,
  rand_id INTEGER NOT NULL REFERENCES ct_randuri(id),
  nivel INTEGER NOT NULL,
  inaltime INTEGER,
  eticheta TEXT,
  locuri_pe_camp INTEGER
);

-- Portiuni de rand cu alt numar de niveluri.
--
-- ct_niveluri de mai sus rezolva „nivelul 1 e mai inalt decat nivelul 3" —
-- dar pe TOT randul. In hala nu e asa: acelasi rand are 3 niveluri pe o
-- bucata, 5 pe alta si 1 langa usa, fiindca rafturile s-au montat pe cat loc
-- era. Vali: „trebuie sa pot configura pe acelasi rand si 3 si 2 si 5 si 1
-- nivel pe orice interval adica nu sunt toate de 3".
--
-- Un sector e un interval de campuri, de la pana la, cu numarul lui de
-- niveluri. Ca si ct_niveluri, tabelul tine DOAR abaterile: un camp care nu
-- cade in niciun sector are cate niveluri are randul. Un depozit configurat
-- inainte merge mai departe fara nicio migrare.
--
-- Un sector poate cere MAI MULTE niveluri decat are randul. Atunci inaltimea
-- randului o da sectorul cel mai inalt, iar campurile fara sector raman la
-- cifra randului si se deseneaza mai scunde.
--
-- Acelasi lucru si pe latime: „trebuie sa pot pune si randuri cati paleti pe
-- interval acum ia 3 paleti peste tot trebuie sa pot pune si 2 si 1".
-- Deschiderea unui camp nu e la fel peste tot, deci nici cati paleti intra
-- in ea. Amandoua coloanele sunt optionale: un sector poate schimba doar
-- inaltimea, doar latimea, sau pe amandoua. Macar una trebuie completata,
-- altfel sectorul n-ar spune nimic — asta se verifica in cod, nu in schema.
CREATE TABLE IF NOT EXISTS ct_sectoare (
  id SERIAL PRIMARY KEY,
  rand_id INTEGER NOT NULL REFERENCES ct_randuri(id),
  camp_de_la INTEGER NOT NULL,
  camp_pana_la INTEGER NOT NULL,
  niveluri INTEGER,
  locuri_pe_camp INTEGER
);

-- Cererile de comision ale agentilor.
--
-- Comisionul nu se plateste singur: agentul il CERE, o data pe luna, in
-- fereastra de la 25 pana la sfarsitul lunii. Poate cere si mai putin decat
-- are — ce nu cere ramane si se reporteaza in luna urmatoare. De-aia tinem
-- cererile, nu un sold: soldul se recalculeaza mereu din incasari minus ce
-- s-a cerut, si nu poate iesi din sincron cu realitatea.
--
-- „baza" si „procent" sunt fotografia de la momentul cererii: daca se
-- schimba procentul agentului peste o luna, cererea veche ramane ce a fost.
CREATE TABLE IF NOT EXISTS comision_manual (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER NOT NULL REFERENCES utilizatori(id),
  factura_id INTEGER NOT NULL REFERENCES facturi(id),
  luna TEXT NOT NULL,
  baza REAL NOT NULL DEFAULT 0,
  motiv TEXT,
  adaugat_de INTEGER REFERENCES utilizatori(id),
  adaugat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  scos_de INTEGER REFERENCES utilizatori(id),
  scos_la TEXT,
  activ INTEGER NOT NULL DEFAULT 1
);

-- Factoringul: ce clienti sunt cesionati catre ce banca.
--
-- Factoringul inseamna ca banca ne da banii pe factura inainte sa plateasca
-- clientul, iar clientul plateste apoi direct bancii. Ca sa fie valabil,
-- factura TREBUIE sa poarte clauza de cesiune cu IBAN-ul bancii — fara ea,
-- clientul plateste in contul nostru si cesiunea nu se stinge.
--
-- Doua tabele fiindca sunt doua lucruri diferite: banca (una, cu IBAN-ul si
-- textul clauzei — se schimba rar si deodata pentru toti) si clientul
-- cesionat (multi, fiecare cu procentul lui de finantare si eventual cu un
-- numar de contract propriu, care se pune inaintea clauzei).
CREATE TABLE IF NOT EXISTS factoring_banci (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  iban TEXT,
  procent_implicit REAL NOT NULL DEFAULT 85,
  clauza TEXT NOT NULL DEFAULT '',
  activ INTEGER NOT NULL DEFAULT 1,
  actualizat_la TEXT
);

CREATE TABLE IF NOT EXISTS factoring_clienti (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  banca_id INTEGER REFERENCES factoring_banci(id),
  procent_finantare REAL NOT NULL DEFAULT 85,
  contract_nr TEXT,
  nota_proprie TEXT,
  observatii TEXT,
  activ INTEGER NOT NULL DEFAULT 1,
  adaugat_de INTEGER REFERENCES utilizatori(id),
  adaugat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  actualizat_la TEXT
);

CREATE TABLE IF NOT EXISTS cereri_comision (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER NOT NULL REFERENCES utilizatori(id),
  luna TEXT NOT NULL,
  baza REAL NOT NULL DEFAULT 0,
  procent REAL NOT NULL DEFAULT 0,
  disponibil REAL NOT NULL DEFAULT 0,
  suma_ceruta REAL NOT NULL DEFAULT 0,
  observatii TEXT,
  email_stare TEXT,
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Preturile concurentei, asa cum le afla oamenii din piata.
--
-- Doua fete ale aceluiasi lucru, tinute in acelasi tabel si despartite prin
-- coloana directie: la VANZARE e pretul cu care ne bate concurenta la client,
-- la ACHIZITIE e pretul pe care il ia altcineva de la furnizor. Un pret fara
-- data e o barfa, nu o informatie, de-aia data_ofertei e obligatorie si e
-- data la care stim ca pretul era valabil, nu data la care l-am scris.
--
-- Se adauga de pe ofertare (de vanzare sau de achizitie), dar poate sta si
-- singur: multe preturi se afla la telefon sau la targ, fara nicio oferta
-- deschisa. Nimic nu se sterge de tot, se dezactiveaza doar, fiindca un pret
-- vechi e exact ce trebuie ca sa vezi cum s-a miscat piata.
CREATE TABLE IF NOT EXISTS concurenta_preturi (
  id SERIAL PRIMARY KEY,
  directie TEXT NOT NULL DEFAULT 'vanzare',
  produs_id INTEGER REFERENCES produse(id),
  denumire TEXT NOT NULL,
  concurent TEXT NOT NULL,
  pret REAL NOT NULL,
  moneda TEXT NOT NULL DEFAULT 'RON',
  um TEXT,
  cantitate REAL,
  data_ofertei TEXT NOT NULL,
  sursa TEXT,
  oferta_id INTEGER REFERENCES oferte(id),
  ach_articol_id INTEGER REFERENCES ach_articole(id),
  partener_id INTEGER REFERENCES parteneri(id),
  observatii TEXT,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_conc_directie ON concurenta_preturi (directie, data_ofertei);
CREATE INDEX IF NOT EXISTS idx_conc_oferta ON concurenta_preturi (oferta_id);
CREATE INDEX IF NOT EXISTS idx_conc_articol ON concurenta_preturi (ach_articol_id);
CREATE INDEX IF NOT EXISTS idx_conc_produs ON concurenta_preturi (produs_id);

-- Emailul adus in ERP, ca munca sa aiba un singur loc.
--
-- Casutele conectate. „comun" inseamna o casuta pe care o vede toata lumea
-- care are dreptul la modulul de email (office@, de exemplu), „personal"
-- inseamna ca o vede doar omul ei si administratorul. Impartirea asta e tot
-- ce tine loc de confidentialitate, deci se pune la adaugarea casutei, nu
-- dupa ce au intrat mesajele.
--
-- history_id e cursorul Gmail: contorul de schimbari de la care se reia
-- citirea. Fara el, fiecare sincronizare ar reciti toata casuta sau, mai rau,
-- ar sari peste ce a intrat intre doua rulari.
CREATE TABLE IF NOT EXISTS email_conturi (
  id SERIAL PRIMARY KEY,
  adresa TEXT NOT NULL UNIQUE,
  eticheta TEXT,
  tip TEXT NOT NULL DEFAULT 'personal',
  utilizator_id INTEGER REFERENCES utilizatori(id),
  activ INTEGER NOT NULL DEFAULT 1,
  history_id TEXT,
  ultima_sincronizare TEXT,
  ultima_eroare TEXT,
  mesaje_aduse INTEGER NOT NULL DEFAULT 0,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Un mesaj. Corpul se pastreaza trunchiat: ERP-ul nu e arhiva de email, e
-- locul in care vezi CE s-a vorbit cu un partener si pe ce document. Gmail
-- ramane sursa pentru textul intreg, iar gmail_id e legatura catre el.
CREATE TABLE IF NOT EXISTS email_mesaje (
  id SERIAL PRIMARY KEY,
  cont_id INTEGER NOT NULL REFERENCES email_conturi(id),
  gmail_id TEXT NOT NULL,
  fir_id TEXT,
  data TEXT,
  de_la TEXT,
  de_la_nume TEXT,
  de_la_domeniu TEXT,
  catre TEXT,
  cc TEXT,
  subiect TEXT,
  snippet TEXT,
  corp TEXT,
  directie TEXT NOT NULL DEFAULT 'primit',
  etichete TEXT,
  nr_atasamente INTEGER NOT NULL DEFAULT 0,
  partener_id INTEGER REFERENCES parteneri(id),
  oferta_id INTEGER REFERENCES oferte(id),
  factura_id INTEGER REFERENCES facturi(id),
  legat_cum TEXT,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_mesaj_unic ON email_mesaje (cont_id, gmail_id);

-- Istoricul serviciului de culegere din emailuri (ruleaza noaptea, la 02:00).
-- Se tine ca sa se vada ce a facut si cand: un serviciu care lucreaza singur,
-- noaptea, si nu lasa urma, e un serviciu in care nimeni n-are incredere.
-- Ofertele citite din emailuri, inainte de a deveni oferte adevarate.
--
-- De ce nu intra direct in ach_oferte: pretul dintr-un email e text liber.
-- "12,50 lei/kg" poate fi pretul marfii, al transportului, sau o valoare
-- dintr-o discutie veche citata mai jos in fir. O oferta gresita intrata in
-- Procurement strica media pe articol si decizia de achizitie care se ia din
-- ea, fara ca nimeni sa observe. Asa ca ce nu se potriveste EXACT pe un
-- articol asteapta aici, cu un om care apasa un buton.
-- Harta domeniu -> partener. Inima legarii emailurilor de firme.
--
-- Problema, masurata pe datele reale: din 1.805 mesaje intrate, 1.789 erau
-- "de atribuit". Fisa partenerului are UN singur camp email, de obicei gol sau
-- adresa de facturare, iar oamenii scriu de pe adresele lor. Asa ca nici
-- potrivirea pe adresa, nici cea pe domeniu nu aveau de unde sa nimereasca.
--
-- Solutia nu e o regula mai destepta, ci memorie: cand un om atribuie un mesaj
-- unui partener, domeniul expeditorului ramane legat de acel partener. Toate
-- mesajele de pe domeniul ala - cele vechi si cele viitoare - se leaga singure.
-- Un clic per furnizor, o data in viata.
-- Expeditorii pe care nu-i mai aducem in ERP.
--
-- Inboxul firmei nu e numai munca: e si reclama, si newsletter, si robotul
-- care trimite acelasi raport in fiecare dimineata. Alea intra la fel de bine
-- ca un mesaj de la un client, umfla lista si fac "de atribuit" un teanc prin
-- care nu mai trece nimeni.
--
-- Nu se filtreaza dupa cuvinte si nu se ghiceste ce e reclama: omul care
-- vede mesajul apasa o data "nu mai aduce de aici", iar de-atunci expeditorul
-- ala nu mai intra. In timp lista se aseaza singura, fara ca cineva sa fi
-- scris vreo regula.
--
-- "fel" spune cat de larg blocam: o adresa anume, sau tot domeniul. Blocarea
-- e in ERP, nu in Gmail — mesajele raman la locul lor in casuta, doar ca
-- ERP-ul nu se mai uita la ele.
CREATE TABLE IF NOT EXISTS email_blocate (
  id SERIAL PRIMARY KEY,
  fel TEXT NOT NULL DEFAULT 'adresa',
  valoare TEXT NOT NULL,
  motiv TEXT,
  mesaje_scoase INTEGER NOT NULL DEFAULT 0,
  activ INTEGER NOT NULL DEFAULT 1,
  pus_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_blocate_unic ON email_blocate (fel, lower(valoare));

CREATE TABLE IF NOT EXISTS email_domenii (
  id SERIAL PRIMARY KEY,
  domeniu TEXT NOT NULL,
  partener_id INTEGER NOT NULL,
  -- de unde stim: "om" (cineva a atribuit un mesaj), "fisa" (domeniul din
  -- emailul partenerului), "nume" (numele firmei seamana cu domeniul, si un
  -- om a confirmat). Ultima NU se aplica niciodata singura.
  sursa TEXT NOT NULL DEFAULT 'om',
  pus_de INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_domenii_unic ON email_domenii (lower(domeniu));

CREATE TABLE IF NOT EXISTS email_oferte (
  id SERIAL PRIMARY KEY,
  mesaj_id INTEGER NOT NULL,
  partener_id INTEGER,
  furnizor_text TEXT,
  linie TEXT,
  text_produs TEXT,
  articol_id INTEGER,
  pret REAL,
  moneda TEXT DEFAULT 'RON',
  um TEXT,
  data_ofertei TEXT,
  stare TEXT NOT NULL DEFAULT 'de_confirmat',
  ach_oferta_id INTEGER,
  confirmat_de INTEGER,
  confirmat_la TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_email_oferte_stare ON email_oferte (stare);
CREATE INDEX IF NOT EXISTS idx_email_oferte_mesaj ON email_oferte (mesaj_id);

CREATE TABLE IF NOT EXISTS culegere_istoric (
  id SERIAL PRIMARY KEY,
  rulat_la TEXT,
  rezumat TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_data ON email_mesaje (data DESC);
CREATE INDEX IF NOT EXISTS idx_email_partener ON email_mesaje (partener_id);
CREATE INDEX IF NOT EXISTS idx_email_domeniu ON email_mesaje (de_la_domeniu);
CREATE INDEX IF NOT EXISTS idx_email_oferta ON email_mesaje (oferta_id);
CREATE INDEX IF NOT EXISTS idx_email_factura ON email_mesaje (factura_id);

-- Atasamentele. Fisierul sta in Drive, in baza raman doar identificatorul,
-- linkul si amprenta md5 — dupa ea se vede ca acelasi document trimis de
-- cinci ori e un singur fisier, nu cinci.
CREATE TABLE IF NOT EXISTS email_atasamente (
  id SERIAL PRIMARY KEY,
  mesaj_id INTEGER NOT NULL REFERENCES email_mesaje(id),
  nume TEXT NOT NULL,
  mime TEXT,
  marime INTEGER NOT NULL DEFAULT 0,
  md5 TEXT,
  drive_id TEXT,
  drive_link TEXT,
  duplicat INTEGER NOT NULL DEFAULT 0,
  eroare TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_email_atas_mesaj ON email_atasamente (mesaj_id);
CREATE INDEX IF NOT EXISTS idx_email_atas_md5 ON email_atasamente (md5);

-- Caracteristicile unui produs, definite una cate una pe fisa lui. Ele devin
-- campuri obligatorii la comanda noua in productie: cine ia produsul din
-- dropdown primeste exact intrebarile de care are nevoie productia, nu un
-- camp liber in care fiecare scrie altfel.
CREATE TABLE IF NOT EXISTS produse_caracteristici (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  denumire TEXT NOT NULL,
  tip TEXT NOT NULL DEFAULT 'text',
  unitate TEXT,
  valori TEXT,
  obligatoriu INTEGER NOT NULL DEFAULT 1,
  ordine INTEGER NOT NULL DEFAULT 0,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_prod_carac_produs ON produse_caracteristici (produs_id);

-- Produsele unei comenzi de productie. O comanda poate avea mai multe, fiecare
-- cu cantitatea si caracteristicile lui.
--
-- Coloanele plate de pe comanda (tip_produs, cantitate, um, caracteristici,
-- produs_id) NU se golesc: vreo douazeci de locuri le citesc direct -
-- comision, utilaje, rapoarte, punte, registrul de comenzi importat din Excel.
-- Ele stau umplute din prima linie, plus un rezumat al celorlalte, ca nimic
-- din ce merge azi sa nu se opreasca.
CREATE TABLE IF NOT EXISTS comenzi_productie_linii (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi_productie(id),
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  denumire TEXT,
  cantitate TEXT,
  um TEXT,
  observatii TEXT,
  ordine INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cmd_prod_linii_comanda ON comenzi_productie_linii (comanda_id);
CREATE INDEX IF NOT EXISTS idx_cmd_prod_linii_produs ON comenzi_productie_linii (produs_id);

-- Valorile completate la o comanda, pentru caracteristicile produsului ales.
-- Coloana linie_id arata pe care produs al comenzii; e NULL pentru comenzile
-- de dinainte de linii, care aveau un singur produs.
CREATE TABLE IF NOT EXISTS comenzi_productie_caracteristici (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi_productie(id),
  linie_id INTEGER,
  caracteristica_id INTEGER NOT NULL REFERENCES produse_caracteristici(id),
  denumire TEXT NOT NULL,
  valoare TEXT NOT NULL,
  unitate TEXT
);
CREATE INDEX IF NOT EXISTS idx_cmd_carac_comanda ON comenzi_productie_caracteristici (comanda_id);
CREATE INDEX IF NOT EXISTS idx_cmd_carac_linie ON comenzi_productie_caracteristici (linie_id);

-- Jurnalul unificarilor de coduri. Produsul inghitit NU se sterge niciodata,
-- doar se dezactiveaza si se leaga de cel pastrat, ca operatiunea sa poata fi
-- citita inapoi oricand si, la nevoie, desfacuta manual.
CREATE TABLE IF NOT EXISTS produse_fuziuni (
  id SERIAL PRIMARY KEY,
  pastrat_id INTEGER NOT NULL REFERENCES produse(id),
  inghitit_id INTEGER NOT NULL,
  inghitit_cod TEXT,
  inghitit_denumire TEXT,
  mutari TEXT,
  facut_de INTEGER REFERENCES utilizatori(id),
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_prod_fuz_pastrat ON produse_fuziuni (pastrat_id);

`;

// Coloane adăugate ulterior primei versiuni a schemei. "CREATE TABLE IF NOT
// EXISTS" de mai sus nu modifică un tabel deja existent pe o bază de date
// live — de-aia coloanele noi se adaugă separat, idempotent, cu ALTER TABLE
// ... ADD COLUMN IF NOT EXISTS (sigur de rulat de fiecare dată la pornire).
const ALTERARI = `
-- Legatura dintre un email si ce s-a nascut din el. Fara ele, serviciul ar
-- face al doilea task si a doua comanda la fiecare rulare.
ALTER TABLE email_mesaje ADD COLUMN IF NOT EXISTS fel TEXT;
ALTER TABLE email_mesaje ADD COLUMN IF NOT EXISTS task_id INTEGER;
ALTER TABLE email_mesaje ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
ALTER TABLE email_mesaje ADD COLUMN IF NOT EXISTS clasificat_la TEXT;
CREATE INDEX IF NOT EXISTS idx_email_fel ON email_mesaje (fel);
-- Scadenta taskurilor e o DATA, dar un raspuns "in 24 de ore" are si ora.
-- Data singura pierde pana la o zi intreaga din termen, exact la taskurile
-- unde termenul conteaza cel mai mult.
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS scadenta_la TEXT;
-- De unde vine o comanda si din ce email. O comanda nascuta dintr-un email
-- sta in ciorna pana o valideaza agentul, si atunci pleaca anuntul.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS sursa TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS email_mesaj_id INTEGER;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS creata_de INTEGER;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS directie TEXT NOT NULL DEFAULT 'vanzare';
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS sursa_import TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS moneda TEXT DEFAULT 'RON';
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS total_valuta REAL;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS document_extern TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS index_spv TEXT;
-- Corectiile facute pe facturi emise (un rand mutat pe alta factura, dupa SmartBill): cine, cand, de ce, ce.
CREATE TABLE IF NOT EXISTS facturi_corectii (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL,
  la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  de TEXT,
  motiv TEXT,
  ce TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_facturi_corectii_factura ON facturi_corectii (factura_id);
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS index_spv_la TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS index_spv_de TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS firma_id INTEGER;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS intercompany INTEGER NOT NULL DEFAULT 0;
-- Plata a cazut pe o factura inchisa ca istorie veche. Soldul ei era deja
-- scos din calcul, deci plata nu redeschide nimic — dar se vede ca banii au
-- intrat, si se poate decide separat daca produc comision.
ALTER TABLE plati ADD COLUMN IF NOT EXISTS pe_factura_inchisa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS agent_id INTEGER;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS agent_manual INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS factura_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS data_livrare_ceruta TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS data_livrare_promisa TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS validata_de INTEGER;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS validata_la TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS creata_de INTEGER;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS notificare_auto INTEGER NOT NULL DEFAULT 0;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS notificari_oprite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS oferta_id INTEGER;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS contract_id INTEGER;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS agent_id INTEGER;
ALTER TABLE interactiuni ADD COLUMN IF NOT EXISTS utilizator_id INTEGER;
ALTER TABLE interactiuni ADD COLUMN IF NOT EXISTS task_id INTEGER;
ALTER TABLE interactiuni ADD COLUMN IF NOT EXISTS rezultat TEXT;
ALTER TABLE leaduri ADD COLUMN IF NOT EXISTS persoana_contact TEXT;
ALTER TABLE leaduri ADD COLUMN IF NOT EXISTS mod_contact TEXT;
ALTER TABLE leaduri ADD COLUMN IF NOT EXISTS motiv_sugestie TEXT;
ALTER TABLE alocari_clienti ADD COLUMN IF NOT EXISTS valabil_de_la TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS firma_grup_id INTEGER;
ALTER TABLE firme ADD COLUMN IF NOT EXISTS operationala INTEGER NOT NULL DEFAULT 1;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS comision_procent REAL NOT NULL DEFAULT 2;
-- Avansul din comisionul viitor: aceeasi masa ca adaugarile manuale, dar cu
-- retinerea pusa deoparte, ca sa se vada cat a costat banul luat mai devreme.
ALTER TABLE comision_manual ADD COLUMN IF NOT EXISTS fel TEXT NOT NULL DEFAULT 'adaugat';
ALTER TABLE comision_manual ADD COLUMN IF NOT EXISTS baza_bruta REAL;
ALTER TABLE comision_manual ADD COLUMN IF NOT EXISTS retinere_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS cost_masina_lunar REAL NOT NULL DEFAULT 0;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS masina_detalii TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS card_carburant TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS angajat_din TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS parola_temporara INTEGER NOT NULL DEFAULT 0;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS firma_angajare_id INTEGER;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS persoana_contact TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS stare TEXT NOT NULL DEFAULT 'client_activ';
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS sursa TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS agent_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS reprezentant TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS caracteristici TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS um TEXT DEFAULT 'buc';
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS tip_ambalare TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS doc_emisa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS fisa_tehnica INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS data_livrare TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS data_nastere TEXT;
ALTER TABLE interactiuni ADD COLUMN IF NOT EXISTS utilizator_id INTEGER;
ALTER TABLE interactiuni ADD COLUMN IF NOT EXISTS lead_id INTEGER;
-- O interactiune poate fi legata de un lead care inca nu e partener (nu a fost
-- convertit in client). Coloana partener_id a fost creata obligatorie la inceput
-- cand interactiunile existau doar pe parteneri, iar asta bloca salvarea
-- interactiunilor pe lead-uri. O facem optionala.
ALTER TABLE interactiuni ALTER COLUMN partener_id DROP NOT NULL;
ALTER TABLE oportunitati ADD COLUMN IF NOT EXISTS atribuit_lui INTEGER;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS email_expeditor TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS email_semnatura TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS poza TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS activ INTEGER NOT NULL DEFAULT 1;
-- Ziua in care factura a fost inchisa ca istorie veche. Cat timp are valoare,
-- factura nu mai primeste plati la import si nu-si mai schimba statusul --
-- exact cerinta lui Vali: "daca in viitor apar incasari ptr facturi mai vechi
-- le ignori".
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS inchis_istoric TEXT;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS activ INTEGER NOT NULL DEFAULT 1;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS smtp_host TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS smtp_port INTEGER;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS smtp_user TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS smtp_parola_cifrata TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS smtp_securizare TEXT DEFAULT 'starttls';
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS firma_id INTEGER;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS salariu_net REAL DEFAULT 0;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS sediu TEXT;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS activ INTEGER NOT NULL DEFAULT 1;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS sursa TEXT;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS actualizat_la TEXT;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS cantitate_livrata REAL NOT NULL DEFAULT 0;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS stare TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS verificata_depozit_la TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS verificata_depozit_de TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS decizie_agent TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS motiv_anulare TEXT;

-- Cereri de preț (RFQ): agentul întreabă, achizițiile răspund.
--
-- De ce o singură tabelă și nu două (cerere + răspuns): o cerere primește un
-- răspuns. Dacă într-o zi achizițiile vor să țină trei oferte de la trei
-- furnizori pe aceeași cerere, atunci se naște a doua tabelă — nu înainte,
-- fiindcă acum ar însemna un JOIN și o grijă în plus pentru nimic.
--
-- CE NU VEDE AGENTUL: furnizor_id, furnizor_text, pret_achizitie,
-- moneda_achizitie, note_interne. Despărțirea nu e făcută aici, în bază, ci
-- în modules/rfq.js, într-un singur loc prin care trece tot ce se afișează.
-- Scrisă aici doar ca să fie citită de cine se uită la tabelă.
--
-- Coloana adaos e pe cerere, nu doar globala: implicit vine din setari_app
-- (rfq_adaos_implicit, 20), dar adminul poate pune altul pe o cerere anume.
-- La un produs de 50.000 de lei un adaos rotund de 20% e fie prea mic, fie
-- te scoate din piață, iar schimbarea celui global ar muta toate celelalte
-- cereri odată cu ea.
CREATE TABLE IF NOT EXISTS rfq (
  id SERIAL PRIMARY KEY,
  agent_id INTEGER REFERENCES utilizatori(id),
  partener_id INTEGER REFERENCES parteneri(id),
  denumire TEXT NOT NULL,
  descriere TEXT,
  categorie TEXT,
  cantitate REAL,
  um TEXT DEFAULT 'buc',
  pret_tinta REAL,
  moneda TEXT DEFAULT 'RON',
  termen_ofertare TEXT,
  termen_comanda TEXT,
  status TEXT NOT NULL DEFAULT 'noua',
  adaos REAL,
  furnizor_id INTEGER REFERENCES parteneri(id),
  furnizor_text TEXT,
  pret_achizitie REAL,
  moneda_achizitie TEXT,
  termen_livrare TEXT,
  valabil_pana TEXT,
  note_interne TEXT,
  motiv_refuz TEXT,
  preluat_de INTEGER REFERENCES utilizatori(id),
  raspuns_de INTEGER REFERENCES utilizatori(id),
  raspuns_la TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_rfq_status ON rfq (status);
CREATE INDEX IF NOT EXISTS idx_rfq_agent ON rfq (agent_id);
CREATE INDEX IF NOT EXISTS idx_rfq_categorie ON rfq (categorie);

-- Comenzi către furnizor, pentru materii prime.
--
-- Nu se confundă cu tabela aprovizionari: aceea e cererea internă a depozitului
-- („îmi lipsesc 300 kg"), fără preț și fără document. Asta e hârtia care
-- pleacă la furnizor, cu preț, cu termen și cu o adresă de email în spate.
--
-- data_solicitata e termenul cerut de noi, data_receptie ziua în care a
-- intrat marfa. Diferența dintre ele e singura măsură cinstită a unui
-- furnizor, de-aia stau amândouă pe comandă și nu doar într-un comentariu.
--
-- Prețul NU se ține separat ca „istoric": istoricul sunt chiar liniile
-- comenzilor vechi, citite pe produs. O a doua tabelă de prețuri ar începe
-- să mintă din prima zi în care cineva corectează o linie și uită de ea.
CREATE TABLE IF NOT EXISTS comenzi_furnizor (
  id SERIAL PRIMARY KEY,
  numar TEXT,
  furnizor_id INTEGER REFERENCES parteneri(id),
  data TEXT DEFAULT to_char(now(), 'YYYY-MM-DD'),
  data_solicitata TEXT,
  data_receptie TEXT,
  status TEXT NOT NULL DEFAULT 'ciorna',
  moneda TEXT NOT NULL DEFAULT 'RON',
  observatii TEXT,
  trimisa_la TEXT,
  trimisa_catre TEXT,
  creata_de INTEGER REFERENCES utilizatori(id),
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS comenzi_furnizor_linii (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi_furnizor(id),
  produs_id INTEGER REFERENCES produse(id),
  denumire TEXT NOT NULL,
  cantitate REAL NOT NULL DEFAULT 0,
  um TEXT,
  pret_unitar REAL,
  cantitate_primita REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cf_furnizor ON comenzi_furnizor (furnizor_id);
CREATE INDEX IF NOT EXISTS idx_cf_status ON comenzi_furnizor (status);
CREATE INDEX IF NOT EXISTS idx_cf_data ON comenzi_furnizor (data);
CREATE INDEX IF NOT EXISTS idx_cfl_comanda ON comenzi_furnizor_linii (comanda_id);
CREATE INDEX IF NOT EXISTS idx_cfl_produs ON comenzi_furnizor_linii (produs_id);

-- Livrarea parțială, întrebată la plasarea comenzii, nu după.
--
-- Până acum agentul afla că lipsește marfă abia după ce depozitul verifica
-- stocul, și abia atunci suna clientul să întrebe dacă merge parțial. Între
-- cele două momente comanda stătea, iar depozitul nu știa ce are voie să
-- trimită. Acum răspunsul vine odată cu comanda: 'da' sau 'nu'.
--
-- Fără DEFAULT, dinadins. Comenzile de dinainte rămân pe NULL, adică
-- „nimeni n-a întrebat" — care nu e același lucru cu „nu". Se tratează
-- prudent, ca un „nu" (nu pleacă marfă parțial fără răspuns), dar se vede
-- pe ecran că răspunsul lipsește, iar agentul îl poate da și ulterior.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_partiala TEXT;

-- Moneda comenzii și unitatea de măsură pe linie.
--
-- Până acum totul era presupus în lei și în unitatea din nomenclator. Prima
-- presupunere e greșită de câte ori clientul cumpără în euro; a doua, de câte
-- ori se comandă altfel decât e trecut pe produs (bobina în kg, deși produsul
-- stă în bucăți). Moneda stă pe comandă, nu pe linie: o comandă în două
-- monede n-are total, iar un total care nu se poate aduna n-ajută pe nimeni.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS moneda TEXT NOT NULL DEFAULT 'RON';
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS um TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS aprovizionare_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS produs_id INTEGER;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS activ INTEGER NOT NULL DEFAULT 1;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS fuzionat_in INTEGER;
ALTER TABLE comenzi_productie_caracteristici ADD COLUMN IF NOT EXISTS linie_id INTEGER;

-- Registrul de comenzi ținut până acum în Excel are trei coloane pe care
-- tabela nu le avea: „Facturat" și variantele scrise ale lui DoC / Fișă
-- tehnică. Le ținem ca text, exact cum sunt scrise în registru (DA, Da, NA,
-- NU), fiindcă „NA" nu e nici da, nici nu — iar bifele 0/1 de mai sus nu
-- au unde s-o pună.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS facturat TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS doc_emisa_txt TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS fisa_tehnica_txt TEXT;

-- Agentul comenzii. Vine din codul scris în registru („IR", „GT"), tradus o
-- singură dată în omul din Utilizatori. De aici încolo comanda știe al cui e:
-- intră în pâlnia lui și în raportul lui, fără să mai citească nimeni inițiale.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS agent_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_comenzi_productie_agent ON comenzi_productie (agent_id);

-- Codul agentului, așa cum e scris în registrul de comenzi. Inițialele se pot
-- ciocni (doi Mihai M.), deci codul se ține explicit pe om și se poate corecta
-- din fișa lui — nu se ghicește de fiecare dată din nume.
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS cod_agent TEXT;

-- Costul real al mărfii, luat din raportul „Profit pe produs" al
-- contabilității: cost ÷ vânzări nete, pe fiecare produs. Cu el, marja nu mai
-- depinde de un preț de achiziție static scris de mână, iar liniile fără preț
-- nu mai ies cu marjă 100%. Vezi lib/cost.js.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cost_rata REAL;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cost_rata_sursa TEXT;

-- FIFO in depozit. Paletul isi tine costul cu care a intrat, iar iesirea scrie
-- costul care a plecat efectiv din depozit. Fara cost la intrare, ordinea
-- „primul intrat, primul iesit" e doar o ordine, nu si o evaluare a consumului.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS pret_unitar REAL;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS pret_sursa TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS cost REAL;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS cost_temei TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS peste_rand TEXT;
-- De unde a venit paletul. Pana acum nu se scria nicaieri, iar la inventar
-- intrebarea "de la cine e marfa asta" nu avea raspuns fara sa cauti factura
-- de mana. Se tine si id-ul partenerului (cand e ales din nomenclator) si
-- textul scris liber, fiindca la intrare nu e mereu timp de cautat furnizorul.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS furnizor_id INTEGER;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS furnizor_text TEXT;
CREATE INDEX IF NOT EXISTS idx_ct_paleti_fifo ON ct_paleti (produs_id, data_intrare, id);

-- Costul unui produs finit, calculat din reteta lui: suma componentelor, la
-- cantitatea de pe o bucata. Se tine materializat pe produs ca sa poata fi
-- folosit direct in interogarile de marja. Vezi lib/cost.js.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cost_reteta REAL;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cost_reteta_lipsa INTEGER;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cost_reteta_la TEXT;

-- Nomenclatorul de produse, completat 19.10.2026: categorie, gestiune, costul
-- de productie, adaosul si pretul minim de vanzare.
--
-- De ce pretul de lista NU e o coloana: el se calculeaza din cost x (1 + adaos)
-- si se afiseaza calculat la fiecare deschidere a paginii. Daca l-am fi stocat,
-- ar fi ramas in urma la prima schimbare de cost sau de adaos, si nimeni n-ar
-- fi observat — un pret vechi arata exact ca unul proaspat. Ce se stocheaza e
-- numai ce decide omul: costul, adaosul, pretul minim si pretul de vanzare
-- efectiv.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS categorie TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS gestiune TEXT;
-- Costul de productie scris de mana, pentru ce facem noi si n-are inca reteta
-- in ERP. Cand exista reteta, ea are prioritate: e calculata din componente si
-- se reface singura la fiecare schimbare de pret la materii prime.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_productie REAL;
-- Adaosul pe produs, in procente, peste costul de baza. Gol inseamna "ia
-- adaosul implicit al firmei" (setari_app, cheia adaos_lista_implicit).
ALTER TABLE produse ADD COLUMN IF NOT EXISTS adaos_lista REAL;
-- Sub pretul asta nu se vinde. Deocamdata e un avertisment vizibil, nu o
-- interdictie tehnica — un buton care refuza fara explicatie se ocoleste.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_minim REAL;
CREATE INDEX IF NOT EXISTS idx_produse_categorie ON produse (categorie);
CREATE INDEX IF NOT EXISTS idx_produse_gestiune ON produse (gestiune);

-- Cota standard de TVA a trecut de la 19% la 21% pe 01.08.2025. Valoarea
-- implicita a coloanei a ramas 19 de la crearea tabelului, deci orice produs
-- nou intra gresit. Randurile existente NU se ating aici: sunt 4.000 si o
-- actualizare in masa, facuta in tacere la un deploy, e exact genul de lucru
-- care nu trebuie sa se intample singur. Pagina de produse numara cate au
-- ramas pe 19% si ofera un buton.
ALTER TABLE produse ALTER COLUMN cota_tva SET DEFAULT 21;
CREATE INDEX IF NOT EXISTS idx_retete_produs ON retete_componente (produs_id);

-- Produsul scris direct pe comanda, cand clientul cere ceva ce nu e inca in
-- nomenclator. Agentul il adauga de pe linia de comanda si merge mai departe,
-- dar produsul intra marcat provizoriu: e bun de comandat, n-are insa cod,
-- pret de achizitie sau unitate verificata. Lista lor se vede la
-- /produse/provizorii si o duc la capat achizitiile. Marcajul cade cand
-- cineva apasa "confirma" acolo, nu de la sine.
--
-- Nu folosim "activ" pentru asta: activ = 0 l-ar scoate din selectoare, adica
-- exact produsul pe care tocmai l-a cerut clientul n-ar mai putea fi comandat.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS provizoriu INTEGER NOT NULL DEFAULT 0;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS creat_de INTEGER;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS creat_la TEXT;
CREATE INDEX IF NOT EXISTS idx_produse_provizoriu ON produse (provizoriu);

-- Registrul de comenzi n-are prețuri — e o listă de producție, nu una de
-- vânzare. Ca o comandă să poată intra în comisionul potențial, agentul îi
-- poate scrie o valoare estimată. Câmpul stă pe comandă, nu în tabelul din
-- listă: lista trebuie să rămână identică cu Excelul din care vine.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS valoare_estimata REAL;

-- Indexuri pe cheile străine folosite cel mai des. Fără ele, fiecare pagină
-- care calculează „cât e factura" si „cât s-a incasat pe ea" face cate o
-- parcurgere completa a tabelelor facturi_linii si plati pentru fiecare
-- factura in parte. La 8.000 de facturi asta inseamna sute de milioane de
-- randuri citite si pagini care se incarca in minute, nu in secunde.
CREATE INDEX IF NOT EXISTS idx_facturi_linii_factura ON facturi_linii (factura_id);
CREATE INDEX IF NOT EXISTS idx_plati_factura ON plati (factura_id);
CREATE INDEX IF NOT EXISTS idx_facturi_partener ON facturi (partener_id);
CREATE INDEX IF NOT EXISTS idx_facturi_data ON facturi (data_emiterii);
CREATE INDEX IF NOT EXISTS idx_facturi_directie ON facturi (directie);
CREATE INDEX IF NOT EXISTS idx_facturi_agent ON facturi (agent_id);
CREATE INDEX IF NOT EXISTS idx_plati_data ON plati (data);
CREATE INDEX IF NOT EXISTS idx_utilaje_capacitate_utilaj ON utilaje_capacitate (utilaj_id);
CREATE INDEX IF NOT EXISTS idx_utilaje_capacitate_produs ON utilaje_capacitate (produs_id);
CREATE INDEX IF NOT EXISTS idx_resurse_competente_resursa ON resurse_competente (resursa_id);
CREATE INDEX IF NOT EXISTS idx_resurse_competente_utilaj ON resurse_competente (utilaj_id);
CREATE INDEX IF NOT EXISTS idx_alocari_productie_comanda ON alocari_productie (comanda_productie_id);
CREATE INDEX IF NOT EXISTS idx_alocari_productie_utilaj ON alocari_productie (utilaj_id);
CREATE INDEX IF NOT EXISTS idx_alocari_productie_data ON alocari_productie (data);
CREATE INDEX IF NOT EXISTS idx_alocari_resurse_alocare ON alocari_resurse (alocare_id);
CREATE INDEX IF NOT EXISTS idx_alocari_resurse_resursa ON alocari_resurse (resursa_id);
CREATE INDEX IF NOT EXISTS idx_ct_locuri_rand ON ct_locuri (rand_id);
CREATE INDEX IF NOT EXISTS idx_ct_sectoare_rand ON ct_sectoare (rand_id);
-- ct_sectoare a pornit cu o singura coloana, „niveluri", si NOT NULL pe ea.
-- A doua zi a aparut si latimea: cati paleti intra intr-un camp, tot pe
-- interval. Tabelul exista deja in productie, deci CREATE TABLE IF NOT
-- EXISTS de mai sus nu-l mai atinge — de-aia cele doua randuri de aici.
ALTER TABLE ct_sectoare ADD COLUMN IF NOT EXISTS locuri_pe_camp INTEGER;
ALTER TABLE ct_sectoare ALTER COLUMN niveluri DROP NOT NULL;

-- MODUL DE PROBA din fulfillment.
--
-- "La partea de scanner trebuie sa am posibilitatea sa scanez awb si sa fac
-- doar test si roll back apoi."
--
-- Se putea face si cu o baza separata, sau cu stergere manuala dupa. Am ales
-- o coloana, din doua motive. Intai, proba trebuie sa mearga pe datele
-- ADEVARATE: un test pe alta baza nu spune daca AWB-ul tau real se
-- recunoaste. Al doilea, anularea trebuie sa fie un buton, nu o curatenie
-- facuta cu mana prin tabele — altfel raman urme si peste o luna nimeni nu
-- mai stie care rand a fost proba.
--
-- Randurile de proba NU intra in stoc: toate socotelile cer test = 0. Deci
-- chiar daca cineva uita sa apese anularea, cifrele firmei raman curate.
ALTER TABLE ff_miscari ADD COLUMN IF NOT EXISTS test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ff_retururi ADD COLUMN IF NOT EXISTS test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ff_stare ADD COLUMN IF NOT EXISTS test INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_ct_locuri_adresa ON ct_locuri (adresa);
CREATE INDEX IF NOT EXISTS idx_ct_ocupari_palet ON ct_ocupari (palet_id);
CREATE INDEX IF NOT EXISTS idx_ct_ocupari_loc ON ct_ocupari (loc_id);
CREATE INDEX IF NOT EXISTS idx_ct_paleti_iesire ON ct_paleti (data_iesire);

-- Produsele de pe un palet.
--
-- ct_paleti a tinut pana acum un singur produs, in coloane: produs_id,
-- cantitate, um, lot. In hala un palet are mai multe produse, iar la o
-- comanda pleaca o parte din ele. De-aia produsele se muta aici, pe linii.
--
-- Coloanele vechi de pe ct_paleti NU se sterg: raman un rezumat recalculat
-- din liniile astea la fiecare miscare (vezi lib/ct-palet-linii.js, rezumat).
-- Asa harta depozitului, eticheta si fisa paletului merg mai departe
-- neatinse, iar paginile se muta pe linii una cate una, nu toate intr-o zi.
CREATE TABLE IF NOT EXISTS ct_palet_linii (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  produs_id INTEGER,
  produs_text TEXT,
  cantitate REAL NOT NULL DEFAULT 0,
  um TEXT,
  lot TEXT,
  pret_unitar REAL,
  pret_sursa TEXT
);
CREATE INDEX IF NOT EXISTS idx_ct_palet_linii_palet ON ct_palet_linii (palet_id);
CREATE INDEX IF NOT EXISTS idx_ct_palet_linii_produs ON ct_palet_linii (produs_id);

-- Fiecare palet care exista deja primeste o linie din coloanele lui vechi.
-- Garda NOT EXISTS face migrarea idempotenta: ruleaza la fiecare pornire,
-- dar scrie o singura data pe palet.
INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa)
SELECT p.id, p.produs_id, p.produs_text, COALESCE(p.cantitate, 0), p.um, p.lot, p.pret_unitar, p.pret_sursa
  FROM ct_paleti p
 WHERE NOT EXISTS (SELECT 1 FROM ct_palet_linii l WHERE l.palet_id = p.id);

-- Ce anume a plecat la o iesire.
--
-- ct_iesiri ramane antetul — unde s-a dus marfa, pe ce comanda, cand. Aici
-- stau cantitatile, pe produs. „cantitate_ramasa" e ce a numarat omul pe
-- palet dupa ce a scos marfa: se pastreaza ca dovada ca cele doua cifre s-au
-- inchis la momentul ala, nu doar ca au trecut de validare.
CREATE TABLE IF NOT EXISTS ct_iesiri_linii (
  id SERIAL PRIMARY KEY,
  iesire_id INTEGER NOT NULL REFERENCES ct_iesiri(id),
  palet_linie_id INTEGER,
  produs_id INTEGER,
  produs_text TEXT,
  cantitate REAL NOT NULL,
  cantitate_ramasa REAL,
  um TEXT,
  pret_unitar REAL
);
CREATE INDEX IF NOT EXISTS idx_ct_iesiri_linii_iesire ON ct_iesiri_linii (iesire_id);

-- O iesire partiala nu scoate paletul din depozit: locurile raman ocupate.
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS partiala INTEGER NOT NULL DEFAULT 0;

-- Amprenta randului din raportul de incasari din care a iesit plata.
--
-- Dedublarea veche se facea pe „factura + zi + suma". Nu tine: o incasare
-- poate lista mai multe facturi, iar suma se imparte intre ele proportional
-- cu soldul ramas. La al doilea import soldul e altul, deci si impartirea, si
-- aceeasi incasare intra a doua oara sub alte sume. Amprenta e a randului
-- SURSA (data + lista de facturi asa cum e scrisa + totalul incasarii), deci
-- nu se schimba oricat de des s-ar reimporta raportul.
ALTER TABLE plati ADD COLUMN IF NOT EXISTS amprenta TEXT;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS sectiuni TEXT;
CREATE INDEX IF NOT EXISTS idx_plati_amprenta ON plati (amprenta);
CREATE INDEX IF NOT EXISTS idx_ct_iesiri_palet ON ct_iesiri (palet_id);
CREATE INDEX IF NOT EXISTS idx_cereri_comision_om ON cereri_comision (utilizator_id, luna);

-- Oferta din care a plecat emailul. Oferta se trimite acum chiar din ERP, cu
-- textul ei in corpul mesajului, iar pe fisa ofertei trebuie sa se vada cand
-- a plecat si ce scria in ea — nu doar ca „s-a marcat trimisa".
ALTER TABLE emailuri ADD COLUMN IF NOT EXISTS oferta_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_emailuri_oferta ON emailuri (oferta_id);

-- Intalnirile si alte intrari puse de agent direct in calendar. Task-urile
-- aveau doar scadenta (o zi), fiindca pana acum erau lucruri de bifat, nu de
-- stat la ele. O intalnire are ora si durata, altfel nu stii daca te poti duce
-- si in alta parte in dimineata aia.
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS ora TEXT;
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS durata_minute INTEGER;
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS locatie TEXT;
CREATE INDEX IF NOT EXISTS idx_taskuri_zi ON taskuri (atribuit_lui, scadenta);

-- Cheia care tine la un loc randurile unei intrari de mai multe zile (un targ
-- de miercuri pana vineri = trei randuri). Raspunsul la invitatie se da o
-- singura data, pe tot grupul: nimeni nu confirma de trei ori acelasi targ.
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS grup_cheie TEXT;
CREATE INDEX IF NOT EXISTS idx_taskuri_grup ON taskuri (grup_cheie);

-- Cererile din formularul de pe cashmachine.ro (lib/cerere-site.js): cheia
-- cererii, ca aceeasi cerere sa nu faca doua taskuri si ca agentii sa le
-- primeasca pe rand.
ALTER TABLE taskuri ADD COLUMN IF NOT EXISTS cerere_site TEXT;
CREATE INDEX IF NOT EXISTS idx_taskuri_cerere_site ON taskuri (cerere_site) WHERE cerere_site IS NOT NULL;

-- Invitatii in calendar. Oricine poate pune o activitate in calendarul altuia
-- sau al mai multora, indiferent de rol — dar la celalalt apare NECONFIRMATA
-- pana cand o accepta el. Dupa confirmare se vede confirmata la toata lumea.
--
-- De ce tabela separata si nu inca o coloana pe taskuri: o intalnire are mai
-- multi participanti, fiecare cu raspunsul lui. Organizatorul ramane in
-- taskuri.atribuit_lui, deci intrarea e in calendarul lui din prima clipa.
CREATE TABLE IF NOT EXISTS taskuri_participanti (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES taskuri(id),
  utilizator_id INTEGER NOT NULL REFERENCES utilizatori(id),
  stare TEXT NOT NULL DEFAULT 'neconfirmat',
  invitat_de INTEGER REFERENCES utilizatori(id),
  raspuns_la TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_taskuri_participanti_unic ON taskuri_participanti (task_id, utilizator_id);
CREATE INDEX IF NOT EXISTS idx_taskuri_participanti_om ON taskuri_participanti (utilizator_id, stare);

-- Parteneri pe care ERP-ul nu-i mai arata nicaieri si pe care importul ii
-- sare de fiecare data. Nasc din date de test ramase in SmartBill (BSI A/S,
-- Rovenma) care umflau soldul de furnizori cu zeci de milioane.
--
-- De ce o REGULA intr-o tabela, si nu doar o bifa pe partener: bifa ar tine
-- pana la urmatorul import, cand acelasi nume ar reintra din raport ca
-- partener nou. Regula se potriveste pe nume normalizat sau pe CUI, deci
-- tine si pentru randuri care nu s-au nascut inca.
--
-- Si de ce nu-i stergem: daca au documente in spate, stergerea ar rupe
-- legaturile si n-ar mai exista cale inapoi. Asa se pot repune oricand.
CREATE TABLE IF NOT EXISTS parteneri_ignorati (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  cheie TEXT NOT NULL,
  cui TEXT,
  motiv TEXT,
  adaugat_de INTEGER REFERENCES utilizatori(id),
  adaugat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_parteneri_ignorati_cheie ON parteneri_ignorati (cheie);
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS ignorat INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_parteneri_ignorat ON parteneri (ignorat);

-- Marcam facturile scoase din calcul DE CATRE ignorare, ca sa le putem pune
-- la loc exact pe alea daca regula se ridica — nu si pe cele pe care le-a
-- scos cineva de mana, din alt motiv.
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS scos_de_ignorare INTEGER NOT NULL DEFAULT 0;

-- Cele doua care au pornit discutia. Se pot sterge din pagina, daca intr-o zi
-- devin parteneri adevarati.
INSERT INTO parteneri_ignorati (nume, cheie, motiv)
  SELECT 'BSI A/S', 'bsi a s', 'date de test ramase in SmartBill'
  WHERE NOT EXISTS (SELECT 1 FROM parteneri_ignorati WHERE cheie = 'bsi a s');
INSERT INTO parteneri_ignorati (nume, cheie, motiv)
  SELECT 'Rovenma Elektronik Sanayi', 'rovenma elektronik sanayi', 'date de test ramase in SmartBill'
  WHERE NOT EXISTS (SELECT 1 FROM parteneri_ignorati WHERE cheie = 'rovenma elektronik sanayi');
-- Comenzile zilnice de consumabile ale clientilor de curierat (azi: Sameday).
-- Vin pe mail noaptea, se tin pe zi, cu o linie per produs.
--
-- De ce pretul si costul stau PE LINIE, nu pe produs: fisierul Excel din care
-- a venit istoricul avea un singur rand de preturi, aplicat la tot. Cand
-- preturile au crescut, pe 03.06.2026, randurile vechi au ramas valori fixe
-- iar cele noi au devenit formule — adica jumatate de istoric inghetat si
-- jumatate viu. A doua crestere de pret ar rescrie retroactiv 2026 si ar lasa
-- 2025 pe loc. Cu pretul inghetat pe linie, o schimbare de pret de maine nu
-- mai atinge nicio zi din trecut.
CREATE TABLE IF NOT EXISTS consumabile_produse (
  id SERIAL PRIMARY KEY,
  cod TEXT NOT NULL UNIQUE,
  denumire TEXT NOT NULL,
  um TEXT NOT NULL DEFAULT 'buc',
  pret DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost DOUBLE PRECISION,
  nota_cost TEXT,
  ordine INTEGER NOT NULL DEFAULT 0,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS consumabile_zile (
  id SERIAL PRIMARY KEY,
  client TEXT NOT NULL DEFAULT 'Sameday',
  data TEXT NOT NULL,
  sursa TEXT NOT NULL DEFAULT 'manual',
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumabile_zile_unic ON consumabile_zile (client, data);
CREATE INDEX IF NOT EXISTS idx_consumabile_zile_data ON consumabile_zile (data);
CREATE TABLE IF NOT EXISTS consumabile_linii (
  id SERIAL PRIMARY KEY,
  zi_id INTEGER NOT NULL REFERENCES consumabile_zile(id) ON DELETE CASCADE,
  produs_id INTEGER NOT NULL REFERENCES consumabile_produse(id),
  cantitate DOUBLE PRECISION NOT NULL DEFAULT 0,
  pret DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost DOUBLE PRECISION
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumabile_linii_unic ON consumabile_linii (zi_id, produs_id);
CREATE INDEX IF NOT EXISTS idx_consumabile_linii_produs ON consumabile_linii (produs_id);

-- Legatura intre produsul de pe comanda si produsul din nomenclatorul ERP.
-- Fara ea costul trebuia scris de mana pe fiecare din cele 15 produse, si
-- rescris la fiecare scumpire. Cu ea, costul vine singur: din reteta daca il
-- facem noi, din ultima intrare de marfa daca il cumparam.
ALTER TABLE consumabile_produse ADD COLUMN IF NOT EXISTS produs_id INTEGER REFERENCES produse(id);
ALTER TABLE consumabile_produse ADD COLUMN IF NOT EXISTS cost_sursa TEXT;
ALTER TABLE consumabile_produse ADD COLUMN IF NOT EXISTS cost_la TEXT;

-- Scrierile alternative ale aceluiasi produs, cate una pe rand. Pe eticheta de
-- AWB numele nu e cel din Excel: "Banda adeziva FRAGIL" fata de "Banda adeziva,
-- acrilic, Fragil", "Cutie mare SD1 (460 x 410 x 373)" fata de "Cutie mare,
-- dimensiuni 460x410x373". Cand Sameday inventeaza o scriere noua, se adauga
-- aici, dintr-un formular, fara deploy.
ALTER TABLE consumabile_produse ADD COLUMN IF NOT EXISTS aliasuri TEXT;

-- CLIENTII DE PE AWB — adica clientii CURIERULUI, nu ai nostri.
--
-- Pe fiecare eticheta de AWB scrie firma care primeste marfa. Noi vindem catre
-- Sameday, Sameday revinde mai departe. Lista asta se tine ca sa stim cine
-- comanda cat si de unde, DAR si ca sa nu ajunga niciodata in sugestiile
-- agentilor: decizia lui Vali, 10.10.2026 — "asa e fair", nu ne ducem peste
-- curier la clientul lui cu produsele pe care el i le vinde.
--
-- Coloana cheie e numele normalizat (vezi lib/clienti-curierat.js): fara diacritice,
-- fara forma juridica, fara punctuatie. Pe ea se compara, nu pe nume.
CREATE TABLE IF NOT EXISTS consumabile_clienti (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  cheie TEXT NOT NULL UNIQUE,
  oras TEXT,
  judet TEXT,
  adresa TEXT,
  agentie TEXT,
  prima_comanda TEXT,
  ultima_comanda TEXT,
  trunchiat INTEGER NOT NULL DEFAULT 0,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_consumabile_clienti_nume ON consumabile_clienti (nume);

-- EXPEDITIILE unei zile. Un rand = o comanda, nu o eticheta.
--
-- Doua capcane stau aici, si amandoua au fost gasite comparand cifrele cu
-- Excelul, nu din priviri:
--
-- 1. Coloana data_awb e data scrisa pe eticheta, zi_id e ziua de raport, si
--    cele doua NU sunt egale: eticheta tiparita pe 09.10 duce comanda zilei de
--    08.10.
--
-- 2. ULTIMELE TREI CIFRE ALE AWB-ULUI SUNT NUMARUL COLETULUI, iar eticheta
--    fiecarui colet repeta comanda INTREAGA. NOVATECH PRO a primit intr-o zi
--    60 de etichete cu "300 Top hartie A4" pe fiecare: comanda e 300, nu
--    18.000. Numarate pe eticheta, cele trei zile verificate dadeau 384.503
--    lei in loc de 22.417 — de saptesprezece ori mai mult. Deci coloana "awb"
--    de aici tine AWB-ul FARA ultimele trei cifre (expeditia), iar "colete"
--    spune din cate bucati a fost facuta. Verificat pe 419 etichete / 197
--    expeditii din 07–09.10.2026: grupate asa, toate trei zilele dau exact
--    cifrele din Excel, iar in niciun grup articolele nu difera intre colete.
CREATE TABLE IF NOT EXISTS consumabile_awb (
  id SERIAL PRIMARY KEY,
  awb TEXT NOT NULL UNIQUE,
  zi_id INTEGER NOT NULL REFERENCES consumabile_zile(id) ON DELETE CASCADE,
  client_id INTEGER REFERENCES consumabile_clienti(id),
  data_awb TEXT,
  kg DOUBLE PRECISION,
  colete INTEGER NOT NULL DEFAULT 1,
  agentie TEXT,
  fisier TEXT
);
-- Si explicit, cu ALTER: un CREATE TABLE IF NOT EXISTS nu adauga coloane la un
-- tabel care exista deja, deci o baza care a prins o versiune mai veche a
-- tabelului ar ramane fara coloana si ar cadea la primul import.
ALTER TABLE consumabile_awb ADD COLUMN IF NOT EXISTS colete INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_consumabile_awb_zi ON consumabile_awb (zi_id);
CREATE INDEX IF NOT EXISTS idx_consumabile_awb_client ON consumabile_awb (client_id);

-- Liniile de pe AWB, detaliul din care se aduna ziua.
--
-- De ce tabel separat si nu o coloana awb_id pe consumabile_linii: acolo
-- exista indexul unic (zi_id, produs_id) care tine ziua la o singura linie per
-- produs, si pe el se sprijina si formularul de corectare manuala (ON CONFLICT
-- (zi_id, produs_id)). Daca puneam AWB-urile in acelasi tabel, indexul cadea si
-- cu el si editarea de mana. Asa, consumabile_linii ramane TOTALUL zilei — cifra
-- care trebuie sa dea egal cu factura — iar aici sta defalcarea pe AWB. Daca
-- cele doua nu se potrivesc, diferenta se vede, si asta e informatie, nu bug.
CREATE TABLE IF NOT EXISTS consumabile_awb_linii (
  id SERIAL PRIMARY KEY,
  awb_id INTEGER NOT NULL REFERENCES consumabile_awb(id) ON DELETE CASCADE,
  produs_id INTEGER NOT NULL REFERENCES consumabile_produse(id),
  cantitate DOUBLE PRECISION NOT NULL DEFAULT 0,
  pret DOUBLE PRECISION NOT NULL DEFAULT 0,
  cost DOUBLE PRECISION
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumabile_awb_linii_unic ON consumabile_awb_linii (awb_id, produs_id);
CREATE INDEX IF NOT EXISTS idx_consumabile_awb_linii_produs ON consumabile_awb_linii (produs_id);

-- FULFILLMENT ---------------------------------------------------------------
--
-- Alta gestiune, si fizic alt loc. Vali: "E complet diferit de ct-park, iese
-- din depozit in alta zona inclusiv fizic."
--
-- De-aia marfa care pleaca din CT-Park spre fulfillment NU e o mutare de
-- palet: paletul iese din depozit, iar in fulfillment intra o cantitate pe
-- produs. Doua gestiuni, doua socoteli, un transfer intre ele.
--
-- Stocul NU se tine ca o coloana cu cantitatea curenta, ci se aduna din
-- miscari. Motivul e acelasi pentru care factura nu tine un sold: o cifra
-- care se scrie peste ea insasi nu se poate explica. Cand cineva intreaba
-- "de unde au aparut 300 de topuri aici", raspunsul trebuie sa fie un rand
-- cu data si documentul, nu "asa scria".
CREATE TABLE IF NOT EXISTS ff_miscari (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL REFERENCES produse(id),
  cantitate DOUBLE PRECISION NOT NULL,
  fel TEXT NOT NULL,
  -- 'stoc_initial'    ce era deja acolo cand a pornit evidenta (cantitate > 0)
  -- 'intrare_depozit' marfa venita din CT-Park (cantitate > 0)
  -- 'consum_comanda'  marfa pusa pe o comanda expediata (cantitate < 0)
  -- 'retur'           marfa intoarsa de la client (cantitate > 0)
  -- 'corectie'        inventar, pierderi, greseli (oricare semn)
  --
  -- De ce 'stoc_initial' e un fel separat si nu o 'corectie': prima numarare
  -- nu e o greseala reparata, e punctul de la care incepe socoteala. Daca ar
  -- fi corectie, peste un an nimeni n-ar mai sti ce a fost inventar de
  -- pornire si ce a fost pierdere — si exact asta se intreaba la primul
  -- control de gestiune.
  referinta TEXT,
  awb TEXT,
  palet_id INTEGER,
  data TEXT NOT NULL,
  creat_de INTEGER REFERENCES utilizatori(id),
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_ff_miscari_produs ON ff_miscari (produs_id);
CREATE INDEX IF NOT EXISTS idx_ff_miscari_data ON ff_miscari (data);
CREATE INDEX IF NOT EXISTS idx_ff_miscari_awb ON ff_miscari (awb);

-- Starea unei expeditii in fulfillment, pe langa datele ei de pe AWB.
--
-- De ce tabel separat si nu coloane pe consumabile_awb: acolo sta ce scrie
-- pe eticheta — un fapt care nu se schimba. Aici sta ce facem noi cu ea, si
-- asta se schimba de mai multe ori pe zi. Amestecate, un import repetat ar
-- sterge starea, iar o comanda pregatita ar redeveni noua.
--
-- Comenzile neonorate NU se sterg si nu se muta: raman cu ziua lor, iar
-- Coloana "zi_lucru" spune in ce zi se lucreaza la ele acum. Asa se poate raspunde
-- la "de cate zile sta asta" fara sa fi tinut un istoric separat.
CREATE TABLE IF NOT EXISTS ff_stare (
  id SERIAL PRIMARY KEY,
  awb TEXT NOT NULL UNIQUE,
  zi TEXT NOT NULL,
  zi_lucru TEXT,
  stare TEXT NOT NULL DEFAULT 'noua',
  -- 'noua'       abia importata, neverificata
  -- 'acoperita'  are marfa in fulfillment pentru tot ce cere
  -- 'lipsa'      cel putin un produs nu ajunge; s-a cerut din depozit
  -- 'pregatita'  ambalata si scanata, gata de curier
  -- 'livrata'    plecata cu transportul zilei
  -- 'anulata'    nu se mai face
  scanat_la TEXT,
  scanat_de INTEGER REFERENCES utilizatori(id),
  cerere_id INTEGER,
  observatii TEXT,
  actualizat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_ff_stare_zi ON ff_stare (zi);
CREATE INDEX IF NOT EXISTS idx_ff_stare_stare ON ff_stare (stare);

-- RETURURILE care sosesc tot in fulfillment.
--
-- "Tot aici sosesc retururi, ar trebui sa le scanam si sa te intrebe ce face
-- cu acea marfa, iar operatorul alege sa o bage din nou in stoc fulfilment
-- sau sa o scoata din gestiune ca marfa deteriorata, caz in care ar trebui
-- sa ataseze o poza."
--
-- Un retur e un rand aici, nu direct o miscare de stoc. Motivul: intre
-- momentul in care coletul ajunge pe masa si momentul in care operatorul
-- decide ce e cu marfa trece timp — uneori ore, alteori o zi. In timpul ala
-- coletul EXISTA si trebuie sa se vada ca exista. Daca scanarea ar scrie
-- direct in stoc, marfa deteriorata ar intra in stocul bun si ar fi promisa
-- unei comenzi pe care n-o poate onora.
--
-- Poza nu e optionala la deteriorat, si nu din birocratie: marfa scoasa din
-- gestiune fara nicio dovada e exact randul pe care-l cauta un control, si
-- singurul moment in care poza se poate face e cand coletul e inca pe masa.
CREATE TABLE IF NOT EXISTS ff_retururi (
  id SERIAL PRIMARY KEY,
  awb TEXT,
  produs_id INTEGER REFERENCES produse(id),
  cantitate DOUBLE PRECISION,
  stare TEXT NOT NULL DEFAULT 'de_decis',
  -- 'de_decis'    scanat, asteapta decizia operatorului
  -- 'in_stoc'     bun, a intrat inapoi in stocul de fulfillment
  -- 'deteriorat'  scos din gestiune, cu poza
  motiv TEXT,
  poza TEXT,
  scanat_la TEXT NOT NULL,
  scanat_de INTEGER REFERENCES utilizatori(id),
  decis_la TEXT,
  decis_de INTEGER REFERENCES utilizatori(id),
  miscare_id INTEGER REFERENCES ff_miscari(id),
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_ff_retururi_stare ON ff_retururi (stare);
CREATE INDEX IF NOT EXISTS idx_ff_retururi_awb ON ff_retururi (awb);

-- Ziua de fulfillment, inchisa cu mana.
--
-- Inchiderea nu e automata dinadins: "cand se termina toate comenzile sau
-- cand nu mai e marfa". A doua jumatate e o decizie de om — sistemul nu
-- poate sti ca nu mai vine marfa azi. La inchidere se naste comanda de
-- transport in logistica, cu ce s-a pregatit.
CREATE TABLE IF NOT EXISTS ff_zile (
  id SERIAL PRIMARY KEY,
  zi TEXT NOT NULL UNIQUE,
  inchisa_la TEXT,
  inchisa_de INTEGER REFERENCES utilizatori(id),
  cursa_id INTEGER,
  comenzi_pregatite INTEGER NOT NULL DEFAULT 0,
  comenzi_ramase INTEGER NOT NULL DEFAULT 0,
  observatii TEXT
);

-- Ce s-a printat pe Zebra, si ce nu.
--
-- Etichetele AWB vin noaptea, imediat dupa 00:00, in cateva emailuri de la
-- Sameday, fiecare cu un awbs.pdf. Fisierele sunt deja in Drive, duse acolo
-- de jobul de inbox. Aici se tine un singur lucru: care dintre ele a fost
-- scos la imprimanta. Fara randul asta, dimineata nu se poate spune daca un
-- teanc de etichete a iesit o data, de doua ori, sau deloc — si toate trei
-- arata la fel pe ecran.
--
-- Se tine pe atasament, nu pe AWB: un fisier e un teanc, se printeaza intreg.
-- Impartirea pe pagini ar fi insemnat taiat PDF-ul in ERP, adica inca un loc
-- in care se pot pierde etichete.
-- CODUL UNIC AL PRODUSULUI, NASCUT DIN CARACTERISTICI
--
-- Pana acum codul se scria de mana. Doi oameni scriau acelasi produs in doua
-- feluri, produsul intra a doua oara in nomenclator cu alt cod, si de atunci
-- stocul lui era in doua locuri si pretul in doua locuri. Cererea lui Vali,
-- 26.10.2026: codul se genereaza din caracteristici, iar la produs nou
-- sistemul verifica singur daca mai exista.
--
-- Caracteristicile NU sunt scrise in cod: le defineste el in Configurari.
-- „Culoare" cu transparent/alb/negru, fiecare cu bucata ei de cod; bifeaza
-- care intra in cod si in ce ordine. Din Folie Stretch · Manuala · Alba ·
-- 10 microni · 200 m iese FSMA10200. Regula de generare sta in
-- lib/cod-produs.js, cu testul ei.
CREATE TABLE IF NOT EXISTS cod_caracteristici (
  id SERIAL PRIMARY KEY,
  familie_id INTEGER,
  nume TEXT NOT NULL,
  fel TEXT NOT NULL DEFAULT 'lista',
  um TEXT,
  in_cod INTEGER NOT NULL DEFAULT 1,
  ordine INTEGER NOT NULL DEFAULT 0,
  obligatoriu INTEGER NOT NULL DEFAULT 1,
  -- Cate cifre are numarul in cod, completate cu zerouri la stanga. Fara
  -- lungime fixa, grosime 1 + lungime 200 si grosime 12 + lungime 0 dau
  -- amandoua „1200" — doua produse diferite, acelasi cod.
  cifre INTEGER NOT NULL DEFAULT 0,
  min_val DOUBLE PRECISION,
  max_val DOUBLE PRECISION,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
-- Indexul de unicitate NU se face aici, ci in ALTERARI.
--
-- Motivul e o capcana de ordine care a si picat o data in productie:
-- „CREATE TABLE IF NOT EXISTS" nu adauga coloane la un tabel care exista deja,
-- deci pe o baza veche „familie_id" apare abia in ALTERARI. Un index scris
-- aici, care se sprijina pe coloana aia, crapa la pornire cu „column
-- familie_id does not exist" — pe baza noua merge, pe cea veche nu, si
-- diferenta se vede abia la deploy.

CREATE TABLE IF NOT EXISTS cod_valori (
  id SERIAL PRIMARY KEY,
  caracteristica_id INTEGER NOT NULL REFERENCES cod_caracteristici(id) ON DELETE CASCADE,
  valoare TEXT NOT NULL,
  cod TEXT NOT NULL,
  ordine INTEGER NOT NULL DEFAULT 0,
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_cod_valori_carac ON cod_valori (caracteristica_id);

-- Codul generat si alegerile din care a iesit. Se tin ca sa putem spune, la
-- un produs nou, „asta exista deja, uite-l" — si ca sa se vada, pe fisa
-- produsului vechi, din ce caracteristici e facut.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cod_generat TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_produse_cod_generat ON produse (cod_generat) WHERE cod_generat IS NOT NULL;

CREATE TABLE IF NOT EXISTS produse_cod_valori (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL REFERENCES produse(id) ON DELETE CASCADE,
  caracteristica_id INTEGER NOT NULL REFERENCES cod_caracteristici(id),
  nume TEXT NOT NULL,
  valoare TEXT NOT NULL,
  bucata TEXT
);
CREATE INDEX IF NOT EXISTS idx_produse_cod_valori_produs ON produse_cod_valori (produs_id);

CREATE TABLE IF NOT EXISTS ff_printari (
  id SERIAL PRIMARY KEY,
  atasament_id INTEGER NOT NULL UNIQUE REFERENCES email_atasamente(id),
  printat_la TEXT,
  printat_de INTEGER REFERENCES utilizatori(id),
  automat INTEGER NOT NULL DEFAULT 0,
  exemplare INTEGER NOT NULL DEFAULT 0,
  eroare TEXT
);
CREATE INDEX IF NOT EXISTS idx_ff_printari_atasament ON ff_printari (atasament_id);

-- LOGISTICA ----------------------------------------------------------------
--
-- Cine duce marfa de aici acolo, cu cat, si in cate zile.
--
-- Un transportator e ori o firma de afara, ori o masina de-a noastra. Stau
-- in acelasi tabel dinadins: la momentul alegerii sunt doua randuri intr-un
-- clasament, nu doua lumi diferite. Diferenta e ca firma de afara vine cu un
-- tarif negociat, iar masina noastra cu un cost pe care il calculam noi — si
-- pe care, daca nu-l completam, nu avem voie sa-l consideram zero.
CREATE TABLE IF NOT EXISTS transportatori (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  fel TEXT NOT NULL DEFAULT 'extern',
  partener_id INTEGER,
  persoana_contact TEXT,
  email TEXT,
  telefon TEXT,
  activ INTEGER NOT NULL DEFAULT 1,
  observatii TEXT,
  -- Numai pentru masinile noastre. Fara consum si pret carburant, vehiculul
  -- nu intra in comparatie: o masina de zero lei castiga orice clasament si
  -- pierzi bani la fiecare cursa.
  numar_inmatriculare TEXT,
  sofer TEXT,
  consum_l_100km DOUBLE PRECISION,
  pret_carburant DOUBLE PRECISION,
  cost_km_uzura DOUBLE PRECISION DEFAULT 0,
  cost_ora_sofer DOUBLE PRECISION,
  cost_zi_sofer DOUBLE PRECISION,
  diurna_zi DOUBLE PRECISION DEFAULT 0,
  taxe_cursa DOUBLE PRECISION DEFAULT 0,
  viteza_medie_kmh DOUBLE PRECISION DEFAULT 70,
  ore_incarcare DOUBLE PRECISION DEFAULT 2,
  ore_max_zi DOUBLE PRECISION DEFAULT 9,
  capacitate_kg DOUBLE PRECISION,
  capacitate_paleti DOUBLE PRECISION,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_transportatori_fel ON transportatori (fel, activ);

-- Oferta de transport, asa cum vine pe email: un document cu o perioada de
-- valabilitate. Perioada nu e decor — un tarif expirat pus intr-un clasament
-- de azi e o minciuna cu doua zecimale, asa ca se exclude si se spune.
CREATE TABLE IF NOT EXISTS transport_oferte (
  id SERIAL PRIMARY KEY,
  transportator_id INTEGER NOT NULL REFERENCES transportatori(id) ON DELETE CASCADE,
  nume TEXT,
  valabil_de_la TEXT,
  valabil_pana_la TEXT,
  moneda TEXT NOT NULL DEFAULT 'RON',
  suprataxa_combustibil_pct DOUBLE PRECISION DEFAULT 0,
  -- Documentul primit pe email, pastrat ca base64 in coloana: ofertele de
  -- transport sunt PDF-uri de cateva sute de kilobytes, iar discul de pe
  -- Render dispare la fiecare redeploy. Ce nu e in baza nu exista.
  fisier TEXT,
  fisier_nume TEXT,
  fisier_tip TEXT,
  observatii TEXT,
  incarcata_de TEXT,
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_transport_oferte_transportator ON transport_oferte (transportator_id);

-- Grila de tarife a unei oferte. Un tarif de transport vine in patru forme
-- — pret fix pe cursa, lei/palet, lei/kg, lei/km — si toate patru trebuie
-- puse pe acelasi rand ca sa se poata compara. Randul scris anume pentru o
-- localitate bate randul general: ala e pretul negociat, celalalt e lista.
CREATE TABLE IF NOT EXISTS transport_tarife (
  id SERIAL PRIMARY KEY,
  oferta_id INTEGER NOT NULL REFERENCES transport_oferte(id) ON DELETE CASCADE,
  fel TEXT NOT NULL DEFAULT 'palet',
  judet TEXT,
  localitate TEXT,
  km_de_la DOUBLE PRECISION,
  km_pana_la DOUBLE PRECISION,
  greutate_de_la DOUBLE PRECISION,
  greutate_pana_la DOUBLE PRECISION,
  paleti_de_la DOUBLE PRECISION,
  paleti_pana_la DOUBLE PRECISION,
  pret DOUBLE PRECISION NOT NULL DEFAULT 0,
  pret_minim DOUBLE PRECISION DEFAULT 0,
  zile_livrare DOUBLE PRECISION,
  capacitate_kg DOUBLE PRECISION,
  capacitate_paleti DOUBLE PRECISION,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_transport_tarife_oferta ON transport_tarife (oferta_id);

-- Distanta pana la o localitate. Se scrie o data, de mana, si de-atunci se
-- stie: fara ea, orice tarif pe km si orice calcul de masina proprie dau
-- „nu stiu", nu zero.
CREATE TABLE IF NOT EXISTS transport_distante (
  id SERIAL PRIMARY KEY,
  cheie TEXT NOT NULL,
  localitate TEXT NOT NULL,
  judet TEXT,
  km DOUBLE PRECISION NOT NULL,
  plecare TEXT,
  adaugat_de TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_distante_cheie ON transport_distante (cheie);

-- Cursa: o incarcatura care trebuie dusa undeva. Se naste cand marfa iese
-- din depozit sau din CT-Park si sta in starea „de alocat" pana cand cineva
-- alege transportatorul. Se tine minte si CE ALTCEVA se putea alege si la ce
-- pret — altfel, peste trei luni, nu se mai poate raspunde la intrebarea
-- „de ce am platit atat".
CREATE TABLE IF NOT EXISTS transport_curse (
  id SERIAL PRIMARY KEY,
  sursa TEXT NOT NULL DEFAULT 'depozit',
  comanda_id INTEGER,
  iesire_id INTEGER,
  client TEXT,
  adresa TEXT,
  localitate TEXT,
  judet TEXT,
  km DOUBLE PRECISION,
  greutate_kg DOUBLE PRECISION,
  paleti DOUBLE PRECISION,
  volum_mc DOUBLE PRECISION,
  data_ridicare TEXT,
  data_livrare_ceruta TEXT,
  data_livrare_estimata TEXT,
  data_livrare_reala TEXT,
  transportator_id INTEGER REFERENCES transportatori(id),
  oferta_id INTEGER,
  tarif_id INTEGER,
  cost_estimat DOUBLE PRECISION,
  cost_real DOUBLE PRECISION,
  moneda TEXT DEFAULT 'RON',
  retur_cu_marfa INTEGER NOT NULL DEFAULT 0,
  -- Cand alocarea nu e cea recomandata de clasament, motivul e obligatoriu.
  motiv_alegere TEXT,
  clasament_json TEXT,
  awb TEXT,
  stare TEXT NOT NULL DEFAULT 'de_alocat',
  observatii TEXT,
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  alocata_de TEXT,
  alocata_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_transport_curse_stare ON transport_curse (stare, id DESC);
CREATE INDEX IF NOT EXISTS idx_transport_curse_comanda ON transport_curse (comanda_id);
CREATE INDEX IF NOT EXISTS idx_transport_curse_transportator ON transport_curse (transportator_id);

-- Rezervarea unei masini proprii. O masina luata in ziua aia nu e o optiune
-- mai scumpa, e o optiune care nu exista — se scoate din clasament si se
-- spune pentru ce e luata, ca sa n-o aloce nimeni a doua oara.
CREATE TABLE IF NOT EXISTS transport_rezervari (
  id SERIAL PRIMARY KEY,
  transportator_id INTEGER NOT NULL REFERENCES transportatori(id) ON DELETE CASCADE,
  cursa_id INTEGER,
  de_la TEXT NOT NULL,
  pana_la TEXT,
  ce TEXT,
  stare TEXT NOT NULL DEFAULT 'activa',
  creata_de TEXT,
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_transport_rezervari_masina ON transport_rezervari (transportator_id, de_la);

-- UTILAJE: fisa tehnica ---------------------------------------------------
--
-- Tabelul „utilaje" avea sapte coloane si descria un utilaj ca pe un rand de
-- inventar: cod, denumire, cate ore merge. Fisa reala a lui Mihai are altceva
-- in ea — regim de lucru, timp pe schimb, operatori SI helperi separat,
-- consum, si 94 de parametri tehnici care decid DACA se poate face o comanda,
-- nu doar cat de repede.
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS scop TEXT;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS categorie TEXT;
-- NON-STOP sau CU PAUZE. De aici iese timpul pe schimb: 480 de minute la
-- utilajele care nu se opresc, 405 la restul (6 h 45 contact time din 8 ore).
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS regim_lucru TEXT;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS timp_disponibil_schimb_min REAL;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS schimburi_zi REAL;
-- Helperul nu e operator. La masina de cartoane sunt doi oameni, dar numai
-- unul o conduce — daca se numara la fel, planificarea de personal iese
-- gresita in ambele sensuri.
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS nr_helperi INTEGER;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS consum_kw REAL;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS consum_alt TEXT;
-- COMPLET / PARTIAL / STANDBY. Un utilaj cu date partiale se planifica altfel
-- decat unul masurat, iar unul in standby nu se planifica deloc.
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS status_date TEXT;
ALTER TABLE utilaje ADD COLUMN IF NOT EXISTS observatii TEXT;

-- Parametrii tehnici, in format lung: un rand = un parametru. Lung, nu lat,
-- fiindca extruderul are numar de straturi si snecuri, iar masina de pungi
-- are inaltime maxima — n-au nicio coloana comuna, si peste un an mai apare
-- un utilaj cu alti zece parametri.
--
-- „sursa" si „confirmat" nu sunt decor: un numar PRESUPUS si neconfirmat
-- arata la fel ca unul masurat pana cand cineva incearca sa produca pe el.
CREATE TABLE IF NOT EXISTS utilaje_parametri (
  id SERIAL PRIMARY KEY,
  utilaj_id INTEGER NOT NULL REFERENCES utilaje(id) ON DELETE CASCADE,
  parametru_cod TEXT NOT NULL,
  parametru TEXT,
  valoare_num REAL,
  valoare_text TEXT,
  unitate TEXT,
  sursa TEXT,
  confirmat TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_utilaje_parametri_unic ON utilaje_parametri (utilaj_id, parametru_cod);

-- Timpii morti, cu frecventa lor. Diferenta dintre PER_COMANDA si PER_ROLA e
-- toata planificarea: setup-ul se plateste o data, schimbarea rolei se
-- plateste la fiecare 48 de kg de jumbo.
CREATE TABLE IF NOT EXISTS utilaje_setup (
  id SERIAL PRIMARY KEY,
  utilaj_id INTEGER NOT NULL REFERENCES utilaje(id) ON DELETE CASCADE,
  eveniment_cod TEXT NOT NULL,
  descriere TEXT,
  durata_min REAL,
  frecventa TEXT,
  interval_valoare REAL,
  interval_unitate TEXT,
  sursa TEXT,
  confirmat TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_utilaje_setup_unic ON utilaje_setup (utilaj_id, eveniment_cod);

-- Regulile de alocare: care utilaj poate face ce, si ce nu se poate face
-- deloc. Stau scrise in clar, ca sa le poata citi omul care intreaba „de ce
-- nu merge punga asta", nu ingropate intr-un if din cod.
CREATE TABLE IF NOT EXISTS utilaje_reguli (
  id SERIAL PRIMARY KEY,
  regula_cod TEXT NOT NULL,
  tip TEXT,
  domeniu TEXT,
  conditie TEXT,
  actiune TEXT,
  utilaje TEXT,
  sursa TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_utilaje_reguli_cod ON utilaje_reguli (regula_cod);

CREATE TABLE IF NOT EXISTS utilaje_consumabile (
  id SERIAL PRIMARY KEY,
  utilaj_id INTEGER NOT NULL REFERENCES utilaje(id) ON DELETE CASCADE,
  tip TEXT,
  denumire TEXT NOT NULL,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_utilaje_consumabile_utilaj ON utilaje_consumabile (utilaj_id);

-- Stocul de cilindri de print. Lungimea pungii trebuie sa incapa de un numar
-- intreg de ori in circumferinta cilindrului, deci cilindrii pe care ii avem
-- decid ce formate se pot imprima.
CREATE TABLE IF NOT EXISTS cilindri_flexo (
  id SERIAL PRIMARY KEY,
  circumferinta_mm REAL NOT NULL,
  bucati INTEGER NOT NULL DEFAULT 0,
  max_culori INTEGER,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cilindri_flexo_circ ON cilindri_flexo (circumferinta_mm);

-- Ruta produs × utilaj, cu capacitatea pe schimb. Trei capacitati diferite,
-- dinadins: cea CALCULATA din viteza, cea DECLARATA (masurata in practica, si
-- care include deja pierderile curente) si cea de PLAN — declarata daca
-- exista, altfel calculata. Cine planifica trebuie sa vada din care e.
CREATE TABLE IF NOT EXISTS utilaje_rute (
  id SERIAL PRIMARY KEY,
  ruta_cod TEXT NOT NULL,
  produs_cod TEXT,
  produs_id INTEGER,
  utilaj_id INTEGER REFERENCES utilaje(id) ON DELETE CASCADE,
  descriere TEXT,
  unitate TEXT,
  timp_disponibil_min REAL,
  timp_mort_fix_min REAL,
  viteza_plan_unit_min REAL,
  viteza_max_unit_min REAL,
  rola1_unitati REAL, rola1_schimb_min REAL,
  rola2_unitati REAL, rola2_schimb_min REAL,
  rola3_unitati REAL, rola3_schimb_min REAL,
  min_schimbari_per_unit REAL,
  capacitate_calculata_schimb REAL,
  capacitate_declarata_schimb REAL,
  capacitate_plan_schimb REAL,
  masa_bucata_kg REAL,
  capacitate_plan_buc_schimb REAL,
  setup_comanda_min REAL,
  prioritate INTEGER,
  sursa TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_utilaje_rute_cod ON utilaje_rute (ruta_cod);
CREATE INDEX IF NOT EXISTS idx_utilaje_rute_utilaj ON utilaje_rute (utilaj_id);

-- FLUXURI TEHNOLOGICE ------------------------------------------------------
--
-- Prin ce utilaje trece un produs, in ce ordine. Pana acum drumul asta era
-- stiut doar de oameni: o punga imprimata trece prin extruder, poate prin
-- slitter, poate prin flexo, apoi prin masina de pungi. Cine n-a facut-o
-- niciodata nu are de unde sa stie, iar cand lipseste un pas se descopera la
-- livrare.
--
-- „tip_pas" separa OBLIGATORIU de OPTIONAL, iar conditia spune cand se aplica
-- pasul optional. Un pas pe doua utilaje alternative se scrie „UT10|UT11":
-- alegerea intre ele o fac regulile de alocare, nu fluxul.
CREATE TABLE IF NOT EXISTS fluxuri (
  id SERIAL PRIMARY KEY,
  cod TEXT NOT NULL,
  denumire TEXT,
  familie TEXT,
  observatii TEXT,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fluxuri_cod ON fluxuri (cod);

CREATE TABLE IF NOT EXISTS fluxuri_pasi (
  id SERIAL PRIMARY KEY,
  flux_id INTEGER NOT NULL REFERENCES fluxuri(id) ON DELETE CASCADE,
  pas_nr INTEGER NOT NULL,
  utilaj_cod TEXT,
  utilaj_id INTEGER,
  operatie TEXT,
  tip_pas TEXT NOT NULL DEFAULT 'OBLIGATORIU',
  conditie TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fluxuri_pasi_unic ON fluxuri_pasi (flux_id, pas_nr);

-- RECEPTIA MARFII ----------------------------------------------------------
--
-- Patru drumuri duc marfa in depozit, si nu sunt acelasi lucru:
--   furnizor         — am comandat, a venit. Lipsa e o reclamatie.
--   productie        — am facut-o noi. Lipsa e o pierdere de productie.
--   retur_tert       — clientul a trimis marfa inapoi. Poate fi stricata.
--   retur_fulfilment — s-a intors din CT-Park. La fel.
--
-- Pana acum exista un singur buton, „intra in stoc", care scria mișcarea si
-- gata: nu se stia cat s-a anuntat fata de cat a venit, nici unde s-a pus
-- marfa, nici in ce stare era un retur. Receptia e documentul care tine
-- diferenta aia — fara el, lipsa de la furnizor nu se vede nicaieri si nu se
-- poate reclama.
CREATE TABLE IF NOT EXISTS receptii (
  id SERIAL PRIMARY KEY,
  numar TEXT,
  sursa TEXT NOT NULL DEFAULT 'furnizor',
  partener_id INTEGER,
  depozit_id INTEGER,
  -- De unde vine, cand e legata de altceva din ERP.
  aprovizionare_id INTEGER,
  comanda_productie_id INTEGER,
  comanda_id INTEGER,
  iesire_id INTEGER,
  document_extern TEXT,
  data TEXT,
  stare TEXT NOT NULL DEFAULT 'asteptata',
  anuntata_de TEXT,
  primita_de TEXT,
  finalizata_la TEXT,
  observatii TEXT,
  creata_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_receptii_stare ON receptii (stare, id DESC);
CREATE INDEX IF NOT EXISTS idx_receptii_sursa ON receptii (sursa);
CREATE INDEX IF NOT EXISTS idx_receptii_aprovizionare ON receptii (aprovizionare_id);

-- Un rand = un produs. „cantitate_asteptata" e cat s-a anuntat,
-- „cantitate_primita" e cat a venit de fapt. Daca cele doua ar fi fost o
-- singura coloana, receptia n-ar mai fi verificat nimic, doar ar fi semnat.
CREATE TABLE IF NOT EXISTS receptii_linii (
  id SERIAL PRIMARY KEY,
  receptie_id INTEGER NOT NULL REFERENCES receptii(id) ON DELETE CASCADE,
  produs_id INTEGER,
  produs_text TEXT,
  cantitate_asteptata DOUBLE PRECISION NOT NULL DEFAULT 0,
  cantitate_primita DOUBLE PRECISION,
  um TEXT,
  lot TEXT,
  pret_unitar DOUBLE PRECISION,
  loc_id INTEGER,
  -- bun / deteriorat / desfacut / lipsa. Numai „bun" intra in stocul din
  -- care se vinde: un retur necontrolat se vinde a doua oara.
  conditie TEXT,
  stare TEXT NOT NULL DEFAULT 'de_primit',
  motiv TEXT,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_receptii_linii_receptie ON receptii_linii (receptie_id);
CREATE INDEX IF NOT EXISTS idx_receptii_linii_produs ON receptii_linii (produs_id);

-- Locurile din depozitul propriu. CT-Park are deja structura lui completa
-- (randuri, niveluri, campuri); depozitul nostru n-avea NICIUN loc definit,
-- deci la intrebarea „unde e marfa" raspunsul era „pe undeva". Aici e un
-- nomenclator simplu: un cod scris o data, de mana.
CREATE TABLE IF NOT EXISTS locuri_depozit (
  id SERIAL PRIMARY KEY,
  depozit_id INTEGER,
  cod TEXT NOT NULL,
  zona TEXT,
  raft TEXT,
  nivel TEXT,
  categorie TEXT,
  blocat INTEGER NOT NULL DEFAULT 0,
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_locuri_depozit_cod ON locuri_depozit (cod);
CREATE INDEX IF NOT EXISTS idx_locuri_depozit_depozit ON locuri_depozit (depozit_id);

-- Productia anunta ca a terminat si trimite marfa in depozit. Coloana spune
-- daca s-a trimis deja, ca sa nu se trimita de doua ori aceeasi comanda.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS trimisa_depozit_la TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS receptie_id INTEGER;

-- RESTUL FISEI TEHNICE: formate, norme, formule, intrebari deschise --------
--
-- Formatele de produs din fisa stau in tabelul LOR, nu in nomenclatorul de
-- produse. Doua motive, si al doilea conteaza mai mult:
--
--   1. codurile fisei (P-PG-300x400) nu sunt codurile din nomenclator, iar
--      turnate acolo ar face 22 de dubluri peste produse reale;
--   2. randurile astea nu descriu CE VINDEM, ci CUM SE FACE: latimea foliei
--      desfasurate, masa de folie pe bucata, ce cilindru flexo trebuie. Sunt
--      date de inginerie, si se schimba cand se schimba reteta, nu cand se
--      schimba pretul.
--
-- „produs_id" leaga randul de nomenclator cand cineva face potrivirea. Pana
-- atunci e gol, si asta se vede.
CREATE TABLE IF NOT EXISTS produse_fisa (
  id SERIAL PRIMARY KEY,
  produs_cod TEXT NOT NULL,
  produs_id INTEGER,
  familie TEXT,
  denumire TEXT,
  latime_mm DOUBLE PRECISION,
  inaltime_mm DOUBLE PRECISION,
  clapa_mm DOUBLE PRECISION,
  grosime_um DOUBLE PRECISION,
  densitate_g_cm3 DOUBLE PRECISION,
  folie_pliata TEXT,
  latime_folie_desfasurata_mm DOUBLE PRECISION,
  latime_la_print_mm DOUBLE PRECISION,
  masa_folie_g_buc DOUBLE PRECISION,
  buc_per_cutie DOUBLE PRECISION,
  cilindru_flexo_mm DOUBLE PRECISION,
  buc_per_rotatie DOUBLE PRECISION,
  max_culori_print DOUBLE PRECISION,
  imprimabil TEXT,
  utilaje_permise TEXT,
  observatii TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_produse_fisa_cod ON produse_fisa (produs_cod);
CREATE INDEX IF NOT EXISTS idx_produse_fisa_produs ON produse_fisa (produs_id);

-- Cate materiale intra intr-o bucata. E o reteta, dar scrisa pe codurile
-- fisei, nu pe cele din nomenclator — de-aia nu intra peste „retete".
CREATE TABLE IF NOT EXISTS norme_consum (
  id SERIAL PRIMARY KEY,
  produs_cod TEXT NOT NULL,
  material TEXT NOT NULL,
  tip TEXT,
  cantitate DOUBLE PRECISION,
  unitate TEXT,
  per TEXT,
  sursa TEXT,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_norme_consum_produs ON norme_consum (produs_cod);

-- Formulele dupa care s-au calculat cifrele din fisa, scrise in clar. Fara
-- ele, peste un an, „de unde iese 880 kg pe schimb" n-are raspuns.
CREATE TABLE IF NOT EXISTS formule_productie (
  id SERIAL PRIMARY KEY,
  cod TEXT NOT NULL,
  denumire TEXT,
  expresie TEXT,
  folosita_in TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_formule_productie_cod ON formule_productie (cod);

-- Ce nu se stie inca. Lista asta e jumatatea cinstita a fisei: un numar care
-- lipseste si e scris ca lipsind e mult mai putin periculos decat unul
-- inventat ca sa nu ramana casuta goala.
CREATE TABLE IF NOT EXISTS intrebari_deschise (
  id SERIAL PRIMARY KEY,
  cod TEXT NOT NULL,
  referinta TEXT,
  descriere TEXT,
  rezolvata INTEGER NOT NULL DEFAULT 0,
  raspuns TEXT,
  rezolvata_de TEXT,
  rezolvata_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_intrebari_deschise_cod ON intrebari_deschise (cod);

-- HARTA DEPOZITULUI --------------------------------------------------------
--
-- Locurile aveau rand/nivel ca TEXT, bune de scris dar nu de desenat: ca sa
-- arati o harta trebuie sa poti ordona randurile si nivelurile ca numere si
-- sa stii al catelea loc e pe nivel. De-aia coloanele astea trei.
ALTER TABLE locuri_depozit ADD COLUMN IF NOT EXISTS rand_nr INTEGER;
ALTER TABLE locuri_depozit ADD COLUMN IF NOT EXISTS nivel_nr INTEGER;
ALTER TABLE locuri_depozit ADD COLUMN IF NOT EXISTS pozitie_nr INTEGER;

-- Ce sta pe fiecare loc. Pana acum singura urma a locului era coloana
-- „loc_id" de pe randul de receptie: se stia unde A INTRAT marfa, nu unde
-- ESTE. Diferenta se vede prima data cand cineva intreaba „ce am pe randul
-- 3" si raspunsul e o lista de receptii din care trebuie scazut manual tot
-- ce a plecat intre timp.
CREATE TABLE IF NOT EXISTS stoc_locuri (
  id SERIAL PRIMARY KEY,
  loc_id INTEGER NOT NULL REFERENCES locuri_depozit(id) ON DELETE CASCADE,
  produs_id INTEGER,
  produs_text TEXT,
  cantitate DOUBLE PRECISION NOT NULL DEFAULT 0,
  um TEXT,
  lot TEXT,
  receptie_id INTEGER,
  receptie_linie_id INTEGER,
  intrat_la TEXT,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_stoc_locuri_loc ON stoc_locuri (loc_id);
CREATE INDEX IF NOT EXISTS idx_stoc_locuri_produs ON stoc_locuri (produs_id);

-- Un palet lat sta pe doua sau trei locuri. De-aia legatura rand-de-receptie
-- ↔ loc e un tabel separat, nu o coloana — exact ca la CT-Park, unde lectia
-- asta a fost deja invatata o data.
CREATE TABLE IF NOT EXISTS receptii_linii_locuri (
  id SERIAL PRIMARY KEY,
  linie_id INTEGER NOT NULL REFERENCES receptii_linii(id) ON DELETE CASCADE,
  loc_id INTEGER NOT NULL REFERENCES locuri_depozit(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_receptii_linii_locuri_unic ON receptii_linii_locuri (linie_id, loc_id);

-- Locurile alese pe harta inainte de a exista vreun rand. Se tin pe receptie
-- ca randurile adaugate dupa aceea sa le primeasca singure — altfel omul
-- le-ar alege a doua oara, dintr-o lista derulanta, dupa ce tocmai le-a
-- aratat cu degetul pe harta.
ALTER TABLE receptii ADD COLUMN IF NOT EXISTS locuri_alese TEXT;

-- FISA INSOTITOARE DE LOT --------------------------------------------------
--
-- Hartia care merge cu lotul prin hala, de la magazie pana la expeditie. Pe ea
-- se scrie de mana ce a iesit la fiecare post, si tot pe ea sta codul de bare
-- pe care operatorul il scaneaza cand incepe lucrul. Ce aduce nou in baza de
-- date sunt doua lucruri:
--
--   1. PARAMETRII MASURATI LA POST. Fluxul spunea pana acum doar prin ce
--      utilaje trece produsul. Fisa are nevoie si de CE SE MASOARA acolo:
--      la extruder grosimea si latimea, la flexo cliseul si numarul de
--      culori. Scrisi pe pasul de flux, nu in codul fisei, ca sa-i poata
--      schimba Vali din pagina Fluxuri fara sa astepte o versiune noua.
--      Formatul e „Nume|UM;Nume|UM" — simplu de scris intr-o casuta.
--
--   2. CARE FLUX SE APLICA UNEI COMENZI. Se mosteneste de la produs, dar
--      se poate schimba pe comanda: o comanda de proba merge altfel decat
--      seria. Gol inseamna „ghiceste dupa familie" — nu inseamna „niciun
--      pas", fiindca o fisa fara operatii n-ar ajuta pe nimeni.
ALTER TABLE fluxuri_pasi ADD COLUMN IF NOT EXISTS parametri TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS flux_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS flux_id INTEGER;

-- Parametrii de pornire, pusi o singura data peste pasii care existau deja.
-- Conditia „parametri IS NULL" face ca o editare a lui Vali sa nu fie
-- rescrisa la urmatoarea pornire a serverului.
UPDATE fluxuri_pasi SET parametri = 'Grosime|µm;Lățime folie|mm;Tratament corona;Culoare folie;Temperatură|°C'
 WHERE parametri IS NULL AND operatie ILIKE '%extrudare%';
UPDATE fluxuri_pasi SET parametri = 'Lățime după debitare|mm;Diametru rolă|mm'
 WHERE parametri IS NULL AND (operatie ILIKE '%debitare la lățime%' OR operatie ILIKE '%debitare la latime%');
UPDATE fluxuri_pasi SET parametri = 'Clișeu;Nr. culori;Grafică/machetă;Pantone;Viteză|m/min'
 WHERE parametri IS NULL AND (operatie ILIKE '%imprimare%' OR operatie ILIKE '%flexo%');
UPDATE fluxuri_pasi SET parametri = 'Lățime pungă|mm;Lungime fără clapetă|mm;Clapetă|mm;Tip închidere;Buc./cutie'
 WHERE parametri IS NULL AND (operatie ILIKE '%confecționare pungi%' OR operatie ILIKE '%confectionare pungi%');
UPDATE fluxuri_pasi SET parametri = 'Lățime sac|mm;Lungime sac|mm;Buc./rolă'
 WHERE parametri IS NULL AND (operatie ILIKE '%confecționare saci%' OR operatie ILIKE '%confectionare saci%');
UPDATE fluxuri_pasi SET parametri = 'Grosime laminat|µm;Gramaj hot melt|g/m²;Lățime bandă|mm'
 WHERE parametri IS NULL AND operatie ILIKE '%laminare%';

-- PROGRAMUL DE LUCRU AL OAMENILOR ------------------------------------------
--
-- Pana acum ERP-ul stia CE UTILAJE stie fiecare om, dar nu si CAND vine la
-- lucru. Se vedea la alocare: lista arata toti cei calificati, deci si pe cel
-- care in ziua aia e pe tura de noapte, si pe cel care sambata nu vine deloc.
-- Alocarea iesea curata pe hartie si imposibila in hala.
--
-- Un rand = un om, o zi, un schimb. Unic pe (om, zi), fiindca nimeni nu face
-- doua schimburi in aceeasi zi — iar daca se intampla totusi, e o exceptie
-- care merita scrisa de mana, nu una care intra tacut din import.
--
-- „post" e ce scrie planul ca face omul in ziua aia (Extruder, Pungi 2, AWB
-- op. 2). Nu inlocuieste alocarea pe comanda: alocarea spune CE comanda, asta
-- spune UNDE sta omul. Cand se bat cap in cap, se vede imediat.
CREATE TABLE IF NOT EXISTS resurse_program (
  id SERIAL PRIMARY KEY,
  resursa_id INTEGER NOT NULL REFERENCES resurse(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  schimb TEXT NOT NULL,
  post TEXT,
  observatii TEXT,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resurse_program_unic ON resurse_program (resursa_id, data);
CREATE INDEX IF NOT EXISTS idx_resurse_program_data ON resurse_program (data);

-- FAMILII DE PRODUSE PENTRU CODUL UNIC --------------------------------------
--
-- Prima configurare a codului a avut o singura lista de caracteristici,
-- fiindca se facea pentru folia stretch. A doua familie arata imediat de ce nu
-- merge asa: „Grosime" inseamna altceva la folie decat la cutia de carton, iar
-- „Culoare" trebuie sa existe la amandoua, cu alte valori.
--
-- Deci caracteristicile se leaga de o familie, iar numele devine unic pe
-- familie, nu pe toata baza. Caracteristicile vechi (cele de stretch) raman cu
-- familie_id NULL pana le muta cineva — nu le stricam retroactiv, fiindca din
-- ele au iesit coduri care sunt deja pe produse.
CREATE TABLE IF NOT EXISTS cod_familii (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  prefix TEXT,
  exemplu TEXT,
  nota TEXT,
  ordine INTEGER NOT NULL DEFAULT 0,
  activ INTEGER NOT NULL DEFAULT 1,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cod_familii_nume ON cod_familii (lower(nume));

ALTER TABLE cod_caracteristici ADD COLUMN IF NOT EXISTS familie_id INTEGER;
DROP INDEX IF EXISTS idx_cod_carac_nume;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cod_carac_fam_nume ON cod_caracteristici (COALESCE(familie_id, 0), lower(nume));
CREATE INDEX IF NOT EXISTS idx_cod_carac_familie ON cod_caracteristici (familie_id);

-- Pe ce familie s-a nascut produsul. Fara ea, un produs vechi n-ar sti dupa
-- ce reguli i s-a scris codul, iar la editare s-ar regenera din alta familie.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cod_familie_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cod_familie_id INTEGER;

-- Ce s-a schimbat pe o comanda, cand si de catre cine.
--
-- Cererea lui Vali, 27.10.2026: ownerul clientului poate modifica orice
-- comanda a lui, dar sa ramana scris ce s-a umblat.
--
-- Coloana utilizator_nume se scrie ca o fotografie, nu doar ca legatura: peste doi
-- ani omul poate fi plecat din firma si sters din utilizatori, iar un istoric
-- care spune „modificat de (nimeni)" nu apara pe nimeni. De-aia numele se
-- copiaza in clipa scrierii si nu se mai atinge.
CREATE TABLE IF NOT EXISTS comenzi_istoric (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi(id) ON DELETE CASCADE,
  utilizator_id INTEGER REFERENCES utilizatori(id),
  utilizator_nume TEXT,
  ce TEXT NOT NULL,
  vechi TEXT,
  nou TEXT,
  la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_comenzi_istoric_comanda ON comenzi_istoric (comanda_id, id);

-- Cursul oficial BNR, pe zile.
--
-- Se tine istoric, nu doar ultima valoare: o comanda in euro scrisa pe 15
-- octombrie trebuie sa pastreze cursul din 15 octombrie. Daca am recalcula-o
-- la cursul de azi, suma in lei s-ar schimba singura in fiecare dimineata si
-- n-ar mai corespunde cu nimic din contabilitate.
CREATE TABLE IF NOT EXISTS cursuri_bnr (
  data TEXT NOT NULL,
  moneda TEXT NOT NULL,
  valoare DOUBLE PRECISION NOT NULL,
  luat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  PRIMARY KEY (data, moneda)
);
CREATE INDEX IF NOT EXISTS idx_cursuri_bnr_moneda ON cursuri_bnr (moneda, data DESC);

-- Cursul inghetat pe comanda, in clipa in care a fost scrisa sau modificata.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS curs_bnr DOUBLE PRECISION;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS curs_bnr_data TEXT;

-- Pretul unitar cu patru zecimale.
--
-- REAL in Postgres e float pe patru octeti: tine vreo sapte cifre
-- semnificative. La un pret de 0,4235 ajunge, dar coloana se largeste oricum
-- la double, fiindca aceeasi coloana tine si preturi de ordinul miilor, iar
-- acolo a patra zecimala s-ar fi pierdut in tacere.
ALTER TABLE comenzi_linii ALTER COLUMN pret_unitar TYPE DOUBLE PRECISION;

-- Fisierul de planificare lunara al productiei.
--
-- Nu tine datele planului, ci DOCUMENTUL: foaia dupa care lucreaza productia
-- in luna respectiva. Planificarea pe ore din ERP ramane cum e, facuta din
-- alocari; asta e locul unde sta fisierul, ca sa nu mai circule pe WhatsApp
-- in patru versiuni si sa nu mai intrebe nimeni care e cea buna.
--
-- Fiecare urcare e un rand nou, nu o suprascriere: un plan lunar se schimba
-- in timpul lunii, iar intrebarea "ce scria in plan pe 3, cand am promis
-- clientului" trebuie sa aiba raspuns. Randul cu id-ul cel mai mare dintr-o
-- luna e versiunea curenta; restul sunt istoria ei.
--
-- continut_base64 e plasa de siguranta: fisierul pleaca in Drive, dar daca
-- Drive n-a raspuns il tinem aici, ca sa nu se piarda urcarea. Se spune pe
-- fata in pagina cand s-a intamplat asta (vezi nota).
CREATE TABLE IF NOT EXISTS planuri_lunare (
  id SERIAL PRIMARY KEY,
  luna TEXT NOT NULL,
  nume_fisier TEXT NOT NULL,
  mime TEXT,
  marime INTEGER DEFAULT 0,
  drive_id TEXT,
  link TEXT,
  continut_base64 TEXT,
  nota TEXT,
  observatii TEXT,
  incarcat_de INTEGER REFERENCES utilizatori(id),
  incarcat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  activ INTEGER DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_planuri_lunare_luna ON planuri_lunare (luna, id DESC);

-- Facturi mutate pe firma seriei lor, cu tot ce trebuie ca mutarea sa se
-- poata anula.
--
-- Sincronizarea din SmartBill a pus o vreme facturi Cash Machine pe Warehouse
-- All (citea numele firmei din tabelul de clienti, nu din antet). Butonul din
-- Verificari date le muta inapoi. detalii tine, pentru fiecare factura, firma
-- de unde a plecat si cea unde a ajuns: anularea pune la loc doar facturile
-- care sunt inca acolo unde le-a pus mutarea, ca sa nu calce o decizie mai
-- noua luata intre timp.
-- Tara, judetul si localitatea clientului, separat de adresa.
--
-- SmartBill nu primeste o factura fara tara clientului ("(400) tara trebuie
-- specificata" — FCT-1, 29.10.2026), iar pentru e-Factura judetul unui client
-- din Romania e obligatoriu. Pana acum partenerul avea doar adresa intreaga,
-- ca un singur sir de text. Coloanele se umplu singure la prima trimitere,
-- din adresa importata din SmartBill ("..., Loc.Dobridor, Jud. Dolj, Tara
-- Romania"); unde adresa nu spune limpede, ERP-ul le cere o data, intr-un
-- formular, si le tine aici.
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS tara TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS judet TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS localitate TEXT;

CREATE TABLE IF NOT EXISTS mutari_firma (
  id SERIAL PRIMARY KEY,
  facut_de INTEGER REFERENCES utilizatori(id),
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  nr_facturi INTEGER DEFAULT 0,
  suma DOUBLE PRECISION DEFAULT 0,
  detalii TEXT,
  anulata_la TEXT,
  anulata_de INTEGER
);

-- Lista de comenzi arata, pe fiecare rand, data confirmata de productie
-- (cererea lui Vali, 30.10.2026). Pentru fiecare comanda se cauta comenzile
-- de productie si cererile catre productie legate de ea; fara index, fiecare
-- rand al listei ar citi toate tabelele astea de la cap.
CREATE INDEX IF NOT EXISTS idx_comenzi_productie_comanda ON comenzi_productie (comanda_id);
CREATE INDEX IF NOT EXISTS idx_aprovizionari_comanda ON aprovizionari (comanda_id);

-- Marfa adaugata pe un palet care sta deja in raft (cererea lui Vali,
-- 30.10.2026: „sa pot adauga sau lua din ea cand dau click pe ea"). Scoaterea
-- are deja urma ei in ct_iesiri / ct_iesiri_linii; adaugarea o are aici: cine,
-- cand, cat, cu ce pret. Fara ea, cantitatea de pe palet ar creste fara sa se
-- stie de unde.
CREATE TABLE IF NOT EXISTS ct_palet_adaugari (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  palet_linie_id INTEGER,
  produs_id INTEGER,
  produs_text TEXT,
  cantitate REAL NOT NULL,
  um TEXT,
  pret_unitar REAL,
  data TEXT NOT NULL,
  creat_de TEXT,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS idx_ct_palet_adaugari_palet ON ct_palet_adaugari (palet_id);

-- Pretul pus sau schimbat pe un palet dupa intrare (Vali, 11.11.2026: „sa pot
-- pune pret de intrare de aici / modifica la care nu au"): cine, cand, din cat
-- in cat. pret_vechi NULL = paletul n-avea pret. Regula e in
-- modules/ct-park.js, punePret.
CREATE TABLE IF NOT EXISTS ct_palet_preturi (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  palet_linie_id INTEGER,
  pret_vechi REAL,
  pret_nou REAL NOT NULL,
  sursa_veche TEXT,
  creat_de TEXT,
  creat_la TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ct_palet_preturi_palet ON ct_palet_preturi (palet_id);

-- Marfa de pe un palet, corectata dupa intrare (Vali, 11.11.2026: „In depozit,
-- daca se greseste cantitatea sa se poata edita ulterior, se pastreaza data si
-- cine a modificat" si „Administratorii sa poata edita si denumire produs, sa
-- aleaga practic altul, dar tot asa se salveaza cine si ce a modificat").
-- Un rand pentru fiecare lucru schimbat: camp = cantitate | um | marfa, ce era,
-- ce e, cine, cand si, daca a scris, de ce. Regula e in modules/ct-park.js,
-- corecteazaMarfa.
CREATE TABLE IF NOT EXISTS ct_palet_corectii (
  id SERIAL PRIMARY KEY,
  palet_id INTEGER NOT NULL REFERENCES ct_paleti(id),
  palet_linie_id INTEGER,
  camp TEXT NOT NULL,
  vechi TEXT,
  nou TEXT,
  cantitate_veche DOUBLE PRECISION,
  cantitate_noua DOUBLE PRECISION,
  produs_vechi_id INTEGER,
  produs_nou_id INTEGER,
  motiv TEXT,
  creat_de TEXT,
  creat_la TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ct_palet_corectii_palet ON ct_palet_corectii (palet_id);

-- Pozele unei receptii (Vali, 11.11.2026: „La receptie sa se poata adauga o
-- poza cu produs, cu aviz etc., momentan va fi optionala, poza o vei urca in
-- Drive"). Poza sta in Drive; aici e doar randul: a cui receptie, ce e in poza
-- (marfa, aviz, factura, cmr, altceva), cine a pus-o, cand, si legatura.
-- drive_id e gol doar cand Drive n-a raspuns si poza a ramas, ca data-URL, in
-- coloana link. Regula e in lib/receptie-poze.js.
CREATE TABLE IF NOT EXISTS receptii_poze (
  id SERIAL PRIMARY KEY,
  receptie_id INTEGER NOT NULL REFERENCES receptii(id),
  fel TEXT,
  nota TEXT,
  link TEXT NOT NULL,
  drive_id TEXT,
  nume TEXT,
  marime INTEGER,
  creat_de TEXT,
  creat_la TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_receptii_poze_receptie ON receptii_poze (receptie_id);

-- Culoarea fiecarei marfi pe harta depozitului (Vali, 30.10.2026: „culori cat
-- mai diferite intre ele"). cheie = codul produsului (C:...) sau denumirea
-- (N:...); idx = locul in paleta din modules/ct-park.js. Se tine aici ca o
-- marfa sa-si pastreze culoarea de la o zi la alta, iar doua marfi din depozit
-- sa nu aiba aceeasi culoare cat timp ajung culorile paletei.
CREATE TABLE IF NOT EXISTS ct_culori_marfa (
  id SERIAL PRIMARY KEY,
  cheie TEXT NOT NULL UNIQUE,
  idx INTEGER NOT NULL,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);

-- Pe câte bucăți e scrisă producția unui produs în SmartBill.
--
-- Plicurile AWB C5 CM se produc în SmartBill „la mia”: un bon de producție
-- spune 1 unitate, adică 1.000 de plicuri. Rețeta reconstruită din bonuri
-- ieșea deci pe 1.000 de bucăți, citită pe una: 40,43 mp de hârtie pe plic.
-- Vali, 01.11.2026, a cerut-o împărțită la 1.000 și ca importul să n-o strice
-- iar. NULL înseamnă 1, cum a fost mereu.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS reteta_baza REAL;

-- Avizele de însoțire a mărfii emise din ERP (Vali, 03.11.2026): automat la
-- ieșirea din depozit pe o comandă de client și manual din Avize. Fără
-- prețuri: produse, cantități, client și numărul comenzii. Seria și numărul
-- continuă de la avizele din SmartBill (CHMA 1388), dintr-un singur contor,
-- aviz_serie / aviz_urmator din setari_app. Clientul și furnizorul se copiază
-- pe aviz la emitere, ca o fișă schimbată mai târziu să nu rescrie hârtia.
-- Un aviz greșit nu se șterge: se anulează, iar numărul lui rămâne folosit.
CREATE TABLE IF NOT EXISTS avize (
  id SERIAL PRIMARY KEY,
  serie TEXT NOT NULL,
  numar INTEGER NOT NULL,
  data TEXT NOT NULL,
  partener_id INTEGER REFERENCES parteneri(id),
  comanda_id INTEGER,
  comanda_numar TEXT,
  client_nume TEXT,
  client_cui TEXT,
  client_adresa TEXT,
  furnizor TEXT,
  sursa TEXT NOT NULL DEFAULT 'manual',
  delegat TEXT,
  mijloc_transport TEXT,
  observatii TEXT,
  creat_de TEXT,
  creat_de_id INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  anulat INTEGER NOT NULL DEFAULT 0,
  motiv_anulare TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_avize_serie_numar ON avize (serie, numar);
CREATE TABLE IF NOT EXISTS avize_linii (
  id SERIAL PRIMARY KEY,
  aviz_id INTEGER NOT NULL REFERENCES avize(id) ON DELETE CASCADE,
  produs_id INTEGER,
  denumire TEXT NOT NULL,
  cod TEXT,
  um TEXT,
  cantitate REAL NOT NULL,
  paleti TEXT
);
CREATE INDEX IF NOT EXISTS idx_avize_linii_aviz ON avize_linii (aviz_id);
-- Comanda din care vine rândul (Vali, 16.12.2026: un aviz poate duce părți din mai multe
-- comenzi ale clientului). NULL = comanda avizului (avize.comanda_id), ca la avizele vechi.
ALTER TABLE avize_linii ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_avize_linii_comanda ON avize_linii (comanda_id);
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS aviz_id INTEGER;
INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('aviz_serie', 'CHMA', to_char(now(), 'YYYY-MM-DD')) ON CONFLICT (cheie) DO NOTHING;
INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('aviz_urmator', '1389', to_char(now(), 'YYYY-MM-DD')) ON CONFLICT (cheie) DO NOTHING;

-- Nr. de ordine în Registrul Comerțului al partenerului (Vali, 03.11.2026:
-- „fă și Reg. Com. pe client … inclusiv pentru facturi"). Se completează din
-- ANAF după CUI (Parteneri → „Completează Reg. Com. din ANAF") sau de mână în
-- fișă. Apare pe aviz și pleacă la SmartBill pe factură (regCom). Avizul își
-- păstrează copia de la emitere, ca restul datelor clientului.
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS reg_com TEXT;
ALTER TABLE avize ADD COLUMN IF NOT EXISTS client_regcom TEXT;

-- Unitatea de măsură pe care o dă o valoare din configurator. Vali,
-- 03.11.2026, la hârtie: „cutie sau top, care înseamnă 5 topuri per cutie".
-- Produsul făcut din „Cutie (5 topuri)" iese cu UM cutie, cel din „Top" cu
-- UM top, orice ar scrie în căsuța de UM. Goală la toate celelalte valori.
ALTER TABLE cod_valori ADD COLUMN IF NOT EXISTS um TEXT;

-- Bandă adezivă: personalizată sau nu (Vali, 03.11.2026: „la personalizat e
-- custom și câte culori sau fragil"). Ultima în cod; „Nepersonalizată" n-are
-- bucată, deci benzile de până acum își păstrează codul (BALT4890045) și nu
-- apar a doua oară în nomenclator. Se pune O SINGURĂ DATĂ — marcajul din
-- setari_app: dacă Vali o schimbă sau o șterge din Configurări, nu se mai
-- întoarce la pornirea următoare. Pe o bază goală n-are ce găsi; acolo o
-- pune START (lib/cod-familii.js).
WITH marcaj AS (
  INSERT INTO setari_app (cheie, valoare, actualizat_la)
  VALUES ('cod_banda_personalizare', '1', to_char(now(), 'YYYY-MM-DD'))
  ON CONFLICT (cheie) DO NOTHING
  RETURNING 1
), car AS (
  INSERT INTO cod_caracteristici (familie_id, nume, fel, um, in_cod, ordine, obligatoriu, cifre)
  SELECT f.id, 'Personalizare', 'lista', NULL, 1,
         COALESCE((SELECT MAX(c.ordine) FROM cod_caracteristici c WHERE c.familie_id = f.id), 0) + 1, 1, 0
    FROM cod_familii f, marcaj
   WHERE f.nume = 'Bandă adezivă'
     AND NOT EXISTS (SELECT 1 FROM cod_caracteristici c WHERE c.familie_id = f.id AND lower(c.nume) = 'personalizare')
  RETURNING id
)
INSERT INTO cod_valori (caracteristica_id, valoare, cod, ordine)
SELECT car.id, v.valoare, v.cod, v.ordine
  FROM car, (VALUES
    ('Nepersonalizată', '', 1),
    ('Personalizată FRAGIL', 'F', 2),
    ('Personalizată custom 1 culoare', 'C1', 3),
    ('Personalizată custom 2 culori', 'C2', 4),
    ('Personalizată custom 3 culori', 'C3', 5),
    ('Personalizată custom 4 culori', 'C4', 6)
  ) AS v(valoare, cod, ordine);

-- Hârtia, familie nouă în configurator (Vali, 03.11.2026: „în lista
-- derulantă să fie cutie sau top, care înseamnă 5 topuri per cutie"). Tot o
-- singură dată, și doar pe o bază care are deja familii: pe una goală o pune
-- START, iar o familie băgată aici înaintea lor ar fi oprit seed-ul să le mai
-- pună pe celelalte opt.
WITH marcaj AS (
  INSERT INTO setari_app (cheie, valoare, actualizat_la)
  VALUES ('cod_familia_hartie', '1', to_char(now(), 'YYYY-MM-DD'))
  ON CONFLICT (cheie) DO NOTHING
  RETURNING 1
), fam AS (
  INSERT INTO cod_familii (nume, exemplu, ordine)
  SELECT 'Hârtie', 'HCA4080C', COALESCE((SELECT MAX(ordine) FROM cod_familii), 0) + 1
    FROM marcaj
   WHERE EXISTS (SELECT 1 FROM cod_familii)
  ON CONFLICT DO NOTHING
  RETURNING id
), car AS (
  INSERT INTO cod_caracteristici (familie_id, nume, fel, um, in_cod, ordine, obligatoriu, cifre, min_val, max_val)
  SELECT fam.id, x.nume, x.fel, x.um, 1, x.ordine, 1, x.cifre, x.min_val, x.max_val
    FROM fam, (VALUES
      ('Tip', 'lista', NULL::text, 1, 0, NULL::double precision, NULL::double precision),
      ('Format', 'lista', NULL::text, 2, 0, NULL::double precision, NULL::double precision),
      ('Gramaj', 'numar', 'g/m²', 3, 3, 60::double precision, 300::double precision),
      ('Ambalare', 'lista', NULL::text, 4, 0, NULL::double precision, NULL::double precision)
    ) AS x(nume, fel, um, ordine, cifre, min_val, max_val)
  RETURNING id, nume
)
INSERT INTO cod_valori (caracteristica_id, valoare, cod, ordine, um)
SELECT car.id, v.valoare, v.cod, v.ordine, v.um
  FROM car JOIN (VALUES
    ('Tip', 'Hârtie copiator', 'HC', 1, NULL::text),
    ('Format', 'A4', 'A4', 1, NULL::text),
    ('Format', 'A3', 'A3', 2, NULL::text),
    ('Ambalare', 'Cutie (5 topuri)', 'C', 1, 'cutie'),
    ('Ambalare', 'Top', 'T', 2, 'top')
  ) AS v(car, valoare, cod, ordine, um) ON v.car = car.nume;

-- FLUXUL COMPLET AL COMENZII (05.11.2026, lib/stadiu-comanda.js) ----------
-- Starile noi ale comenzii (productie_finalizata, gata_livrare, in_livrare)
-- stau in coloana status existenta, care e TEXT, deci nu cer nimic aici.
-- Cine si cand a pregatit comanda in depozit („Gata de livrare"), si cand a
-- plecat / a ajuns cursa de transport — ca istoria sa nu fie doar o stare.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS gata_livrare_la TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS gata_livrare_de TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS pornita_la TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS pornita_de TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS livrata_de TEXT;
CREATE INDEX IF NOT EXISTS idx_receptii_comanda_productie ON receptii (comanda_productie_id);

-- COMANDA CATRE FURNIZOR: CURSUL PUS DE NOI SI ISTORICUL (05.11.2026) ------
-- Cererea lui Vali: „sa poti adauga moneda si schimb la curs pus de noi, sa
-- se calculeze si in RON automat si in EUR daca moneda standard e RON …
-- modificare ulterioara … ramane in istoric cine a modificat ce si cand".
--
-- curs     = cati lei face o unitate din moneda comenzii (gol la RON);
-- curs_eur = cati lei face un euro, din care iese echivalentul in euro.
-- Se scriu PE COMANDA: cursul negociat cu banca nu e al BNR-ului, iar o
-- comanda veche nu are voie sa-si schimbe valoarea in lei cand se misca
-- euro. Comenzile de dinainte raman pe gol si se socotesc la BNR-ul zilei lor.
ALTER TABLE comenzi_furnizor ADD COLUMN IF NOT EXISTS curs DOUBLE PRECISION;
ALTER TABLE comenzi_furnizor ADD COLUMN IF NOT EXISTS curs_eur DOUBLE PRECISION;
ALTER TABLE comenzi_furnizor ADD COLUMN IF NOT EXISTS modificata_la TEXT;
ALTER TABLE comenzi_furnizor ADD COLUMN IF NOT EXISTS modificata_de INTEGER;
-- Numele omului se copiaza in rand, nu ramane doar legatura: peste doi ani
-- poate fi plecat din firma, iar „modificat de (nimeni)" nu apara pe nimeni.
-- Ora se scrie din aplicatie, in ora Romaniei, nu se lasa pe ceasul bazei.
CREATE TABLE IF NOT EXISTS comenzi_furnizor_istoric (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi_furnizor(id) ON DELETE CASCADE,
  utilizator_id INTEGER REFERENCES utilizatori(id),
  utilizator_nume TEXT,
  ce TEXT NOT NULL,
  vechi TEXT,
  nou TEXT,
  la TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cf_istoric_comanda ON comenzi_furnizor_istoric (comanda_id, id);

-- COMANDA ZILEI SAMEDAY (05.11.2026) ------------------------------------------
-- Ziua urcata in raportul de consumabile isi face singura comanda clientului.
-- O zi = o comanda: legatura sta aici, iar indexul unic opreste aceeasi
-- comanda sa fie legata de doua zile (doua urcari in aceeasi secunda).
ALTER TABLE consumabile_zile ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumabile_zile_comanda ON consumabile_zile (comanda_id) WHERE comanda_id IS NOT NULL;

-- TEXT LIBER IN CODUL PRODUSULUI (05.11.2026) ------------------------------------
-- O caracteristica „text" (furnizor, denumire) da codului primele 2-3 litere.
-- Literele nu sunt unice, deci produsul se recunoaste dupa tot ce s-a scris
-- (semnatura), iar codul primeste un numar de ordine (WBVFOL01). Indexul unic
-- opreste doua ferestre sa scrie acelasi produs de doua ori.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cod_semnatura TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_produse_cod_semnatura ON produse (cod_familie_id, cod_semnatura) WHERE cod_semnatura IS NOT NULL;
-- Ce caracteristica intra in denumirea produsului. Furnizorul intra in cod,
-- dar „WBV GmbH Folie aluminiu" nu e numele unui produs: e „Folie aluminiu".
ALTER TABLE cod_caracteristici ADD COLUMN IF NOT EXISTS in_denumire INTEGER NOT NULL DEFAULT 1;
-- Furnizorul produsului, cand textul scris la „Furnizor" e o firma din Parteneri.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS furnizor_id INTEGER;

-- MODALITATEA DE LIVRARE (05.11.2026) ----------------------------------------------
-- Cursa nu o duce mereu un transportator din clasament: o ridica clientul, o
-- duce agentul, camionul sau duba noastra, ori altfel (text liber).
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS modalitate TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS modalitate_text TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS agent_id INTEGER;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS vehicul TEXT;

-- RECEPTIA DUCE MARFA IN CT-PARK (05.11.2026) ----------------------------------------
-- Paletul stie din ce receptie a venit: asa receptia spune cat mai e de pus
-- pe raft, iar „direct la livrare" nu se poate face de doua ori pe aceeasi marfa.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS receptie_id INTEGER;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS receptie_linie_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_ct_paleti_receptie_linie ON ct_paleti (receptie_linie_id);

-- FURNIZORUL PE COMANDA (06.11.2026) ---------------------------------------------------
-- Furnizorul se alege pe linia comenzii doar cand produsul e pe stoc (din
-- furnizorii paletilor). Altfel linia merge fara el si il alege productia
-- cand aloca materialul; de acolo ajunge pe linie si pe paletii produsi.
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS furnizor_id INTEGER;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS furnizor_text TEXT;
-- stoc (ales de agent) / productie / aprovizionare (comandat de depozit)
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS furnizor_sursa TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS furnizor_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS furnizor_text TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS furnizor_ales_la TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS furnizor_ales_de TEXT;

-- REZERVARILE AGENTILOR PE STOC (09.11.2026) ---------------------------------
-- Vali: „la fiecare produs agentii sa poata rezerva ptr 3 zile un anume produs,
-- obligatoriu cu nume client pe el, cantitate etc." Regulile sunt in
-- lib/rezervari-agenti.js. Nu e rezervari_stoc: aceea tine marfa pe o comanda
-- care exista deja (comanda_id NOT NULL); aici comanda abia urmeaza.
--
-- stare: activa | fructificata (a venit comanda) | expirata (3 zile fara
-- comanda) | eliberata (inainte de termen, cu motiv) | anulata (retrasa de
-- ERP: doua rezervari simultane pe ultimele bucati).
-- comanda_maxima: cea mai mare comanda din baza in clipa rezervarii. Doar o
-- comanda cu id mai mare o poate fructifica.
CREATE TABLE IF NOT EXISTS rezervari_agenti (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL,
  partener_id INTEGER NOT NULL,
  cantitate REAL NOT NULL,
  um TEXT,
  observatii TEXT,
  utilizator_id INTEGER,
  utilizator_nume TEXT,
  creata_la TEXT NOT NULL,
  expira_la TEXT NOT NULL,
  comanda_maxima INTEGER NOT NULL DEFAULT 0,
  stare TEXT NOT NULL DEFAULT 'activa',
  comanda_id INTEGER,
  inchisa_la TEXT,
  inchisa_de TEXT,
  motiv TEXT
);
CREATE INDEX IF NOT EXISTS idx_rezervari_agenti_stare ON rezervari_agenti (stare, produs_id);
CREATE INDEX IF NOT EXISTS idx_rezervari_agenti_partener ON rezervari_agenti (partener_id, produs_id);

-- BRANDINGUL COMENZII (09.11.2026) --------------------------------------------
-- Vali: „la comenzi sa se aleaga si cu branding Cash Machine sau
-- nepersonalizate". cash_machine | nepersonalizat; gol = nespecificat
-- (comenzile vechi si cele nascute din oferta, calculator, Sameday, email).
-- Regula e in lib/branding.js.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS branding TEXT;

-- MARFA GATA DIN PRODUCTIE, DE ALOCAT IN CT-PARK (09.11.2026) ----------------
-- Vali: „produsele gata din productie trebuie sa intre in depozit, iar in
-- Intrare marfa sa fie lista cu produse gata, de unde le bagi pe rafturi sau
-- le dai direct in fulfillment sau direct la livrare" si „astea intrate in
-- stoc e stoc CT-Park si ar trebui alocate pe rafturi". Paletul pus dintr-o
-- cerere a depozitului o tine minte, ca lista sa stie cat mai e de alocat.
-- ct_inchis_*: cererea veche („intrata in stoc" doar in tabela veche) pe care
-- depozitul o scoate din lista fara palet — e deja pe raft sau a plecat.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS aprovizionare_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_ct_paleti_aprovizionare ON ct_paleti (aprovizionare_id);
ALTER TABLE aprovizionari ADD COLUMN IF NOT EXISTS ct_inchis_la TEXT;
ALTER TABLE aprovizionari ADD COLUMN IF NOT EXISTS ct_inchis_de TEXT;
ALTER TABLE aprovizionari ADD COLUMN IF NOT EXISTS ct_motiv TEXT;
-- Randul de receptie scos din lista "Gata din productie - de alocat" (marfa e
-- deja pe raft, pusa de mana, sau a plecat altfel). Nu mai e "de pus" nici in
-- stocul din CT-Park (lib/gata-productie.js, LINIE_DESCHISA).
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS ct_inchis_la TEXT;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS ct_inchis_de TEXT;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS ct_motiv TEXT;
-- Paletul facut din "Gata din productie" pentru o iesire directa (la client pe
-- comanda sau in fulfillment), fara loc pe raft: unde pleaca, pana pleaca.
-- Vali, 09.11.2026: "o parte la client, o parte in depozit si alta in
-- fulfillment... orice combinatie".
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS iesire_plan TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS iesire_comanda_id INTEGER;
-- Paletul pregătit să plece direct în producție: pentru ce comandă de producție (Vali, 17.12.2026).
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS iesire_productie_id INTEGER;

-- Ce are de tiparit depozitul dupa o miscare facuta cu scanerul: etichetele
-- paletilor facuti la receptie, avizul si comanda clientului la iesire.
-- Terminalul din mana nu are imprimanta; calculatorul de langa imprimanta
-- tine deschisa pagina "De tiparit" si le scoate singur (modules/ct-scaner.js).
-- Vali, 10.11.2026: "la receptie marfa sa te asiguri ca se genereaza etichete
-- pentru fiecare palet" si "pe iesire alegi comanda si se imprima si comanda
-- client". fel = 'etichete' (100 x 150, Zebra) sau 'a4'.
CREATE TABLE IF NOT EXISTS ct_tipar (
  id SERIAL PRIMARY KEY,
  fel TEXT NOT NULL,
  titlu TEXT NOT NULL,
  url TEXT NOT NULL,
  creat_la TEXT NOT NULL,
  creat_de TEXT,
  tiparit_la TEXT,
  tiparit_de TEXT,
  eroare TEXT
);
CREATE INDEX IF NOT EXISTS idx_ct_tipar_asteapta ON ct_tipar (tiparit_la, id);

-- FINALIZARE PARTIALA IN PRODUCTIE (10.11.2026) ------------------------------
-- Vali: „sa am si optiune de finalizare partiala, caz in care se duce spre
-- alocare partea indicata din marfa comandata, insa ramane in productie pana
-- la finalizarea completa". Partea gata pleaca in depozit pe o receptie din
-- productie marcata „partiala"; randul ei tine minte linia comenzii de
-- productie, ca la finalizarea completa sa plece doar restul
-- (lib/stadiu-comanda.js, finalizeazaPartial si trimiteInDepozit).
ALTER TABLE receptii ADD COLUMN IF NOT EXISTS partiala INTEGER NOT NULL DEFAULT 0;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS productie_linie_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_receptii_productie ON receptii (comanda_productie_id);

-- MATERIA PRIMA ALEASA PE COMANDA DE PRODUCTIE (10.11.2026) -------------------
-- Vali, cu poza comenzii de productie: „si sa poata alege si materia prima tot
-- de aici" — din caseta in care se alege furnizorul materialului. Produsul din
-- catalog sau, daca nu e in catalog, textul scris de om (lib/furnizor-comanda.js).
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS materie_produs_id INTEGER;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS materie_text TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS materie_aleasa_la TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS materie_aleasa_de TEXT;
-- Mai multe materii prime pe aceeasi comanda de productie (Vali, 07.12.2026).
-- Prima ramane pe comanda (coloanele materie_* de mai sus, ca tot ce o citea
-- deja sa mearga la fel); urmatoarele stau aici, cate un rand. Cantitatea e
-- text liber, optional: „70%", „500 kg". Vezi lib/furnizor-comanda.js.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS materie_cantitate TEXT;
CREATE TABLE IF NOT EXISTS comenzi_productie_materii (
  id SERIAL PRIMARY KEY,
  comanda_productie_id INTEGER NOT NULL,
  produs_id INTEGER,
  text TEXT,
  cantitate TEXT,
  aleasa_la TEXT,
  aleasa_de TEXT
);
CREATE INDEX IF NOT EXISTS comenzi_productie_materii_cp ON comenzi_productie_materii (comanda_productie_id);
-- Utilajul ales pe fiecare etapa a fluxului comenzii de productie (Vali,
-- 07.12.2026: intai fluxul, apoi utilajul fiecarei etape, apoi alocarea).
-- Alocarea tine minte etapa pe care s-a facut. Vezi lib/flux-etape.js.
CREATE TABLE IF NOT EXISTS comenzi_productie_pasi (
  id SERIAL PRIMARY KEY,
  comanda_productie_id INTEGER NOT NULL,
  pas_nr INTEGER NOT NULL,
  utilaj_id INTEGER,
  ales_de TEXT,
  ales_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS comenzi_productie_pasi_unic ON comenzi_productie_pasi (comanda_productie_id, pas_nr);
ALTER TABLE alocari_productie ADD COLUMN IF NOT EXISTS pas_nr INTEGER;

-- Lucrul pe etape, in hala (Vali, 07.12.2026; lib/etape-lucru.js): comanda
-- trimisa in productie, etapele preluate si inchise pe monitorul cu touch.
-- O "tura" = o preluare a unei etape, de la "Preiau" pana la inchidere.
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS trimisa_productie_la TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS trimisa_productie_de TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS finalizata_etape_la TEXT;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cutii_rezultate INTEGER;
CREATE TABLE IF NOT EXISTS productie_etape_lucru (
  id SERIAL PRIMARY KEY,
  comanda_productie_id INTEGER NOT NULL,
  pas_nr INTEGER NOT NULL,
  operatie TEXT,
  utilaj_id INTEGER,
  operatori TEXT,
  operatori_ids TEXT,
  preluat_la TEXT NOT NULL,
  preluat_cont TEXT,
  inchis_la TEXT,
  inchis_cont TEXT,
  fel TEXT,
  cantitate_intrata REAL,
  cantitate_rezultata REAL,
  cantitate_deseu REAL,
  motiv_deseu TEXT,
  inchidere TEXT,
  motiv_partial TEXT,
  materie_lipsa TEXT,
  cutii INTEGER,
  observatii TEXT
);
CREATE INDEX IF NOT EXISTS productie_etape_lucru_cp ON productie_etape_lucru (comanda_productie_id, pas_nr);
CREATE UNIQUE INDEX IF NOT EXISTS productie_etape_lucru_deschisa ON productie_etape_lucru (comanda_productie_id, pas_nr) WHERE inchis_la IS NULL;

-- Cutiile scanate la scoaterea din productie spre depozit (Vali, 07.12.2026:
-- "sa le poata scana direct eticheta cu eticheta"). O scanare = o cutie;
-- la "Trimite in depozit" pleaca pe o receptie din productie.
CREATE TABLE IF NOT EXISTS productie_cutii_scanate (
  id SERIAL PRIMARY KEY,
  comanda_productie_id INTEGER NOT NULL,
  cod TEXT,
  linie_cheie TEXT,
  scanat_la TEXT NOT NULL,
  scanat_cont TEXT,
  receptie_id INTEGER,
  trimis_la TEXT
);
CREATE INDEX IF NOT EXISTS productie_cutii_scanate_cp ON productie_cutii_scanate (comanda_productie_id);

-- Bugetul pe luni: bugetat fata de realizat, cash flow, ipoteze (Vali,
-- 08.12.2026; lib/buget-luni.js). tip = variabil / fix, pe liniile de cheltuieli.
ALTER TABLE buget_categorii ADD COLUMN IF NOT EXISTS tip TEXT;
CREATE TABLE IF NOT EXISTS buget_ipoteze (
  id SERIAL PRIMARY KEY,
  an INTEGER NOT NULL,
  cheie TEXT NOT NULL,
  valoare TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS buget_ipoteze_unic ON buget_ipoteze (an, cheie);

-- Organigrama si fisele de post (Vali, 08.12.2026; lib/organigrama.js).
-- O pozitie = un om intr-un loc din arbore; parinte_id gol = varful.
CREATE TABLE IF NOT EXISTS organigrama_pozitii (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  functie TEXT,
  firma_id INTEGER,
  angajat_id INTEGER,
  parinte_id INTEGER,
  ordine INTEGER NOT NULL DEFAULT 100,
  extern INTEGER NOT NULL DEFAULT 0,
  fp_scop TEXT,
  fp_responsabilitati TEXT,
  fp_sarcini TEXT,
  fp_autoritate TEXT,
  fp_cerinte TEXT,
  fp_indicatori TEXT,
  fp_conditii TEXT,
  fp_inlocuire TEXT,
  fisa_actualizata_la TEXT,
  fisa_actualizata_de TEXT,
  creat_la TEXT
);
CREATE INDEX IF NOT EXISTS organigrama_pozitii_parinte ON organigrama_pozitii (parinte_id);

-- Achizitiile administrative cu preaprobare fata de buget (Vali, 08.12.2026;
-- lib/achizitii-admin.js). nivel 1 = aproba in limita bugetului, nivel 2 = si peste.
CREATE TABLE IF NOT EXISTS achizitii_admin_cereri (
  id SERIAL PRIMARY KEY,
  ce TEXT NOT NULL,
  fel TEXT NOT NULL DEFAULT 'produs',
  detalii TEXT,
  furnizor TEXT,
  suma REAL NOT NULL DEFAULT 0,
  periodicitate TEXT NOT NULL DEFAULT 'fixa',
  an INTEGER NOT NULL,
  luna_start INTEGER NOT NULL,
  luni INTEGER NOT NULL DEFAULT 1,
  categorie_id INTEGER NOT NULL,
  stare TEXT NOT NULL DEFAULT 'ceruta',
  cerut_de_id INTEGER,
  cerut_de TEXT,
  cerut_la TEXT,
  aprobat1_de TEXT,
  aprobat1_de_id INTEGER,
  aprobat1_la TEXT,
  aprobat2_de TEXT,
  aprobat2_de_id INTEGER,
  aprobat2_la TEXT,
  peste_buget_cu REAL,
  respins_de TEXT,
  respins_la TEXT,
  motiv_respingere TEXT
);
CREATE INDEX IF NOT EXISTS achizitii_admin_cereri_cat ON achizitii_admin_cereri (an, categorie_id, stare);
CREATE TABLE IF NOT EXISTS achizitii_admin_aprobatori (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER NOT NULL,
  nivel INTEGER NOT NULL
);

-- Factura tine minte din ce linie de comanda vine fiecare rand si pe ce stare
-- era comanda inainte, ca stergerea sau anularea ei sa poata redeschide comanda
-- (Vali, 08.12.2026; lib/facturare-comenzi.js, desfa).
ALTER TABLE facturi_linii ADD COLUMN IF NOT EXISTS comanda_linie_id INTEGER;
ALTER TABLE facturi_comenzi ADD COLUMN IF NOT EXISTS status_inainte TEXT;

-- Ajustările de comision făcute de agent pe factură (lib/comision-ajustari.js,
-- Vali, 09.12.2026): cât din factură intră la comision (factor 0..1) și plata
-- „OP urcat de agent", cu dovada din Drive.
CREATE TABLE IF NOT EXISTS comision_ajustari (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL REFERENCES facturi(id),
  fel TEXT NOT NULL,
  factor REAL NOT NULL DEFAULT 1,
  baza REAL,
  net_factura REAL,
  linii TEXT,
  motiv TEXT,
  pus_de INTEGER REFERENCES utilizatori(id),
  pus_la TEXT,
  scos_de INTEGER REFERENCES utilizatori(id),
  scos_la TEXT,
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_comision_ajustari_factura ON comision_ajustari (factura_id) WHERE activ = 1;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS dovada_link TEXT;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS dovada_drive_id TEXT;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS pusa_de INTEGER;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS pusa_la TEXT;
ALTER TABLE plati ADD COLUMN IF NOT EXISTS confirmata_la TEXT;

-- Avizul poartă adresa de livrare și persoana de contact (Vali, 09.12.2026).
ALTER TABLE avize ADD COLUMN IF NOT EXISTS livrare_adresa TEXT;
ALTER TABLE avize ADD COLUMN IF NOT EXISTS livrare_contact TEXT;
ALTER TABLE avize ADD COLUMN IF NOT EXISTS livrare_telefon TEXT;
ALTER TABLE avize ADD COLUMN IF NOT EXISTS livrare_pusa_la TEXT;

-- Anularea comenzii cu marfa ieșită și nelivrată (lib/anulare-comanda.js, Vali,
-- 09.12.2026): ieșirea întoarsă rămâne scrisă, dar nu mai e numărată nicăieri.
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS intoarsa_la TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS intoarsa_de TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS intoarsa_motiv TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS rest_anulat_la TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS rest_anulat_de TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS anulare_motiv TEXT;

-- Modificarea recepției, cu istoric (lib/receptie-modificari.js; Vali, 10.12.2026).
CREATE TABLE IF NOT EXISTS receptii_istoric (
  id SERIAL PRIMARY KEY, receptie_id INTEGER NOT NULL, linie_id INTEGER, ce TEXT, vechi TEXT, nou TEXT, motiv TEXT,
  cine TEXT, cine_id INTEGER, cand TEXT
);
CREATE INDEX IF NOT EXISTS idx_receptii_istoric_receptie ON receptii_istoric (receptie_id);

-- Deșeul ca lot, cu preț (lib/deseu-lot.js; Vali, 10.12.2026).
ALTER TABLE productie_etape_lucru ADD COLUMN IF NOT EXISTS deseu_pret DOUBLE PRECISION;
ALTER TABLE productie_etape_lucru ADD COLUMN IF NOT EXISTS deseu_um TEXT;
ALTER TABLE productie_etape_lucru ADD COLUMN IF NOT EXISTS deseu_produs_id INTEGER;
ALTER TABLE productie_etape_lucru ADD COLUMN IF NOT EXISTS deseu_palet_id INTEGER;

-- Costul pe loturi al comenzii de producție (lib/cost-loturi.js; Vali, 10.12.2026).
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cost_loturi DOUBLE PRECISION;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cost_loturi_unitar DOUBLE PRECISION;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cost_loturi_cantitate DOUBLE PRECISION;
ALTER TABLE comenzi_productie ADD COLUMN IF NOT EXISTS cost_loturi_la TEXT;

-- Loturi și FIFO (lib/loturi.js; Vali, 10.12.2026): ieșirea spre producție
-- ține comanda de producție în care a intrat lotul.
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS comanda_productie_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_ct_iesiri_productie ON ct_iesiri (comanda_productie_id);

-- Bonul de consum intern emis de pe comandă (lib/bon-consum.js; Vali, 10.12.2026).
CREATE TABLE IF NOT EXISTS bonuri_consum (
  id SERIAL PRIMARY KEY, numar TEXT, comanda_id INTEGER, comanda_numar TEXT, client TEXT, motiv TEXT, solicitant TEXT,
  observatii TEXT, emis_de TEXT, emis_de_id INTEGER, emis_la TEXT, anulat_la TEXT, anulat_de TEXT
);
CREATE TABLE IF NOT EXISTS bonuri_consum_linii (
  id SERIAL PRIMARY KEY, bon_id INTEGER NOT NULL, produs_id INTEGER, denumire TEXT, cod TEXT, cantitate DOUBLE PRECISION, um TEXT
);
CREATE INDEX IF NOT EXISTS idx_bonuri_consum_comanda ON bonuri_consum (comanda_id);

-- Marfa neconformă (lib/neconform.js; Vali, 09.12.2026): marcajul stă pe palet.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_motiv TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_la TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_de TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_poza TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_sursa TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS neconform_din_iesire INTEGER;

-- Retururile la recepție: marfa bună intră în depozit (NULL) sau în stocul de
-- fulfillment ('fulfillment') — Vali, 09.12.2026; modules/receptie.js.
ALTER TABLE receptii ADD COLUMN IF NOT EXISTS destinatie_stoc TEXT;

-- Depozit → Schimbă codul mărfii (lib/schimba-cod.js; Vali, 09.12.2026).
CREATE TABLE IF NOT EXISTS ct_schimbari_cod (
  id SERIAL PRIMARY KEY, palet_id INTEGER, din_produs_id INTEGER, in_produs_id INTEGER,
  cantitate DOUBLE PRECISION, um TEXT, cine TEXT, cand TEXT
);

-- Ce conturi folosește contabilitatea în SmartBill Conta, învățat din notele lunilor trecute (lib/smartbill-conta.js, invata; Vali, 14.12.2026).
CREATE TABLE IF NOT EXISTS conta_model (
  firma_cif TEXT NOT NULL, fel TEXT NOT NULL, cheie TEXT NOT NULL, cont TEXT NOT NULL, n INTEGER DEFAULT 0, suma REAL DEFAULT 0, invatat_la TEXT,
  PRIMARY KEY (firma_cif, fel, cheie, cont)
);

-- Planul de conturi din SmartBill Conta, cu analiticele, ținut la zi prin API (lib/smartbill-conta.js; Vali, 14.12.2026).
CREATE TABLE IF NOT EXISTS conta_conturi (
  firma_cif TEXT NOT NULL, simbol TEXT NOT NULL, denumire TEXT, sintetic INTEGER DEFAULT 0, partener_cif TEXT, id_conta TEXT, adus_la TEXT,
  PRIMARY KEY (firma_cif, simbol)
);
CREATE INDEX IF NOT EXISTS idx_conta_conturi_partener ON conta_conturi (firma_cif, partener_cif);

-- Note contabile pentru stoc și producție (lib/note-contabile.js; Vali, 14.12.2026).
CREATE TABLE IF NOT EXISTS note_contabile (
  id SERIAL PRIMARY KEY, firma_id INTEGER, data TEXT NOT NULL, operatiune TEXT NOT NULL,
  sursa_tip TEXT NOT NULL, sursa_id INTEGER NOT NULL DEFAULT 0, rol TEXT NOT NULL DEFAULT '',
  document TEXT, cont_debit TEXT NOT NULL, cont_credit TEXT NOT NULL, suma REAL NOT NULL DEFAULT 0,
  explicatie TEXT, partener_id INTEGER, stare TEXT NOT NULL DEFAULT 'propusa',
  generat_la TEXT, modificat_de TEXT, modificat_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_note_contabile_sursa ON note_contabile (sursa_tip, sursa_id, rol) WHERE sursa_tip <> 'manual';
CREATE INDEX IF NOT EXISTS idx_note_contabile_data ON note_contabile (data);
ALTER TABLE note_contabile ADD COLUMN IF NOT EXISTS factura_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_note_contabile_factura ON note_contabile (factura_id);
CREATE TABLE IF NOT EXISTS note_reguli (
  cheie TEXT PRIMARY KEY, cont_debit TEXT NOT NULL, cont_credit TEXT NOT NULL, modificat_de TEXT, modificat_la TEXT
);
-- 14.12.2026 — trimiterea notelor în SmartBill Conta (lib/conta-trimitere.js). Notele pleacă strânse pe zi, operațiune și conturi;
-- fiecare grupă ține minte ce s-a trimis ultima oară; un lot e o apăsare pe „Trimite în Conta" / „Update în Conta".
CREATE TABLE IF NOT EXISTS conta_grupe_trimise (
  firma_id INTEGER NOT NULL, luna TEXT NOT NULL, cheie TEXT NOT NULL, amprenta TEXT NOT NULL, conta_ref TEXT,
  suma DOUBLE PRECISION, note_nr INTEGER, trimisa_la TEXT, trimisa_de TEXT, lot_id INTEGER,
  PRIMARY KEY (firma_id, luna, cheie)
);
CREATE TABLE IF NOT EXISTS conta_loturi (
  id SERIAL PRIMARY KEY, firma_id INTEGER NOT NULL, luna TEXT NOT NULL, operatiuni TEXT, total INTEGER NOT NULL DEFAULT 0,
  facute INTEGER NOT NULL DEFAULT 0, erori INTEGER NOT NULL DEFAULT 0, stare TEXT NOT NULL DEFAULT 'in_asteptare',
  mesaj TEXT, pornit_de TEXT, pornit_la TEXT, terminat_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_conta_loturi_luna ON conta_loturi (firma_id, luna);
CREATE TABLE IF NOT EXISTS conta_lot_note (
  id SERIAL PRIMARY KEY, lot_id INTEGER NOT NULL, cheie TEXT NOT NULL, note_nr INTEGER NOT NULL DEFAULT 1, note_ids TEXT, actiune TEXT NOT NULL, amprenta TEXT NOT NULL,
  data TEXT, document TEXT, cont_debit TEXT, cont_credit TEXT, suma DOUBLE PRECISION, explicatie TEXT,
  conta_ref_vechi TEXT, conta_ref TEXT, stare TEXT NOT NULL DEFAULT 'la_rand', mesaj TEXT, facut_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_conta_lot_note_lot ON conta_lot_note (lot_id);
CREATE TABLE IF NOT EXISTS conta_luni (
  firma_id INTEGER NOT NULL, luna TEXT NOT NULL, deschisa INTEGER NOT NULL DEFAULT 1, vazuta_la TEXT, vazuta_de TEXT,
  PRIMARY KEY (firma_id, luna)
);
-- 22.12.2026 — luna inchisa din ERP (Vali: „inchide luna in Conta la note, iar dupa asta nimic nu se mai modifica in
-- Conta luna respectiva; deschiderea o pot face doar eu"). Separat de „deschisa", care e ce s-a vazut in SmartBill Conta.
ALTER TABLE conta_luni ADD COLUMN IF NOT EXISTS blocata INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conta_luni ADD COLUMN IF NOT EXISTS blocata_de TEXT;
ALTER TABLE conta_luni ADD COLUMN IF NOT EXISTS blocata_la TEXT;
ALTER TABLE conta_luni ADD COLUMN IF NOT EXISTS deblocata_de TEXT;
ALTER TABLE conta_luni ADD COLUMN IF NOT EXISTS deblocata_la TEXT;
-- 14.12.2026 — prețul de intrare REAL al produsului, din paleții intrați în depozit (lib/cost.js, recalculeazaIntrari).
-- Din el se socotesc rețetele, costul de producție și marjele (Vali: „doar din intrările de pe facturi din depozit, recepții").
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_intrare DOUBLE PRECISION;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_intrare_la TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_intrare_sursa TEXT;
-- 14.12.2026 — produsul notei: după el se strâng notele, în pagină și la trimiterea în Conta (lib/note-contabile.js).
ALTER TABLE note_contabile ADD COLUMN IF NOT EXISTS produs TEXT;
-- 15.12.2026 — sumele mari (peste 300.000 lei) stau la verificat până le validează un om, una câte una (Vali).
ALTER TABLE note_contabile ADD COLUMN IF NOT EXISTS mare_verificata_de TEXT;
-- 15.12.2026 — extrasul de cont BRD din PDF (lib/extras-brd.js): tranzacția își ține contul, firma, tipul operațiunii
-- și partenerul așa cum sunt în extras, pentru notele de bancă. CNP-urile nu se păstrează.
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS cont TEXT;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS firma_id INTEGER;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS tip TEXT;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS data_valuta TEXT;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS partener_nume TEXT;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS partener_cui TEXT;
ALTER TABLE tranzactii_banca ADD COLUMN IF NOT EXISTS partener_iban TEXT;

-- 15.12.2026 — istoricul extraselor de cont urcate (lib/extrase-istoric.js): un rând pe cont și perioadă, cu soldurile
-- și legătura spre fișierul din Drive. Din el se vede ce perioade sunt urcate și ce lipsește.
CREATE TABLE IF NOT EXISTS extrase_banca (
  id SERIAL PRIMARY KEY,
  firma_id INTEGER,
  titular TEXT,
  banca TEXT,
  cont TEXT,
  valuta TEXT,
  de_la TEXT NOT NULL,
  pana_la TEXT NOT NULL,
  sold_initial DOUBLE PRECISION,
  sold_final DOUBLE PRECISION,
  tranzactii INTEGER NOT NULL DEFAULT 0,
  importate INTEGER NOT NULL DEFAULT 0,
  sarite INTEGER NOT NULL DEFAULT 0,
  fisier TEXT,
  drive_link TEXT,
  drive_id TEXT,
  drive_motiv TEXT,
  urcat_de INTEGER,
  urcat_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_extrase_banca_cont ON extrase_banca (cont, de_la);
-- 15.12.2026 — notele de bancă (lib/banca-note.js): ce cont din SmartBill Conta (5121.x / 5124.x) ține de fiecare IBAN,
-- învățat din ce validează omul.
CREATE TABLE IF NOT EXISTS banca_conturi_conta (
  iban TEXT PRIMARY KEY, simbol TEXT NOT NULL, pus_de TEXT, pus_la TEXT
);

-- 22.12.2026 — ce invata Banca din ce face omul (lib/banca-invatate.js): conturile notei validate de mana si
-- partenerul legat de mana, pe cheia tranzactiei „la fel", ca urmatoarele sa fie propuse la fel.
CREATE TABLE IF NOT EXISTS banca_invatate (
  cheie TEXT PRIMARY KEY, fel TEXT NOT NULL, firma_id INTEGER, debit TEXT, credit TEXT, operatiune TEXT,
  partener_id INTEGER, exemplu TEXT, pus_de TEXT, pus_la TEXT, folosiri INTEGER NOT NULL DEFAULT 0
);

-- 15.12.2026 — statele de salarii aduse din SmartBill Conta (lib/salarii-conta.js). Un rând pe firmă și lună, cu
-- totalurile statului; salariații ajung în tabela salarii. Aici nu stă niciun CNP.
CREATE TABLE IF NOT EXISTS salarii_state_conta (
  id SERIAL PRIMARY KEY,
  firma_id INTEGER NOT NULL,
  luna TEXT NOT NULL,
  zile INTEGER,
  salariati INTEGER,
  cost_total REAL,
  nete REAL,
  cas REAL,
  cass REAL,
  impozit REAL,
  cas_angajator REAL,
  cam REAL,
  definitiv INTEGER NOT NULL DEFAULT 0,
  pe_angajati INTEGER NOT NULL DEFAULT 0,
  nepotriviti TEXT,
  importat_la TEXT,
  importat_de TEXT,
  UNIQUE (firma_id, luna)
);

-- 15.12.2026 — facturarea unei perioade din raportul Sameday (lib/facturare-perioada.js): raportul de consum
-- trimis la verificat, răspunsul și factura ciornă. Un rând pe perioadă.
CREATE TABLE IF NOT EXISTS facturare_perioade (
  id SERIAL PRIMARY KEY,
  client TEXT NOT NULL DEFAULT 'Sameday',
  de_la TEXT NOT NULL,
  pana_la TEXT NOT NULL,
  raport_la TEXT,
  raport_de INTEGER,
  raport_zi TEXT,
  raport_total DOUBLE PRECISION,
  raport_drive TEXT,
  email_la TEXT,
  email_catre TEXT,
  email_subiect TEXT,
  email_de INTEGER,
  email_mesaj_max INTEGER,
  raspuns_la TEXT,
  raspuns_de TEXT,
  raspuns_text TEXT,
  factura_id INTEGER,
  factura_la TEXT,
  factura_de INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (client, de_la)
);
-- Cât din rândul facturii vine din comenzi; gol pe rândurile de dinainte. Rândul modificat de mână pe ciornă
-- își schimbă cantitatea, iar desfacerea ciornei dă înapoi comenzilor ce au dat ele, nu ce a scris omul.
ALTER TABLE facturi_linii ADD COLUMN IF NOT EXISTS cantitate_comenzi DOUBLE PRECISION;
-- Factura făcută din raportul de consum al unei perioade (începutul perioadei, „2026-12-01"). La validare nu i
-- se cere ieșirea din depozit pe fiecare comandă zilnică: livrarea o dovedește raportul confirmat de client.
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS din_raport_consum TEXT;

-- 15.12.2026 — prețul de intrare obligatoriu la recepție (lib/pret-intrare.js): de unde e prețul rândului
-- (comanda / factura / calculat / manual), cine l-a acceptat și când; și facturile sosite cu alt preț.
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS pret_din TEXT;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS pret_acceptat_de TEXT;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS pret_acceptat_la TEXT;
CREATE TABLE IF NOT EXISTS pret_intrare_diferente (
  id SERIAL PRIMARY KEY,
  receptie_id INTEGER NOT NULL,
  receptie_linie_id INTEGER NOT NULL,
  factura_id INTEGER NOT NULL,
  factura_linie_id INTEGER,
  produs TEXT,
  cantitate DOUBLE PRECISION,
  um TEXT,
  pret_receptie DOUBLE PRECISION,
  pret_din TEXT,
  pret_factura DOUBLE PRECISION,
  stare TEXT NOT NULL DEFAULT 'de_ales',
  ales TEXT,
  ales_de TEXT,
  ales_la TEXT,
  gasita_la TEXT,
  UNIQUE (receptie_linie_id, factura_id)
);

-- 14.12.2026 — regula din oficiu scoasă de om (lib/note-contabile.js, stergeRegula): operațiunea nu mai face note pe felul ăla de marfă.
ALTER TABLE note_reguli ADD COLUMN IF NOT EXISTS stearsa INTEGER NOT NULL DEFAULT 0;

-- Ambalarea pe comandă și etichetele de palet (lib/ambalare-paleti.js; Vali, 09.12.2026).
CREATE TABLE IF NOT EXISTS ambalari_paleti (
  id SERIAL PRIMARY KEY, comanda_id INTEGER, comanda_linie_id INTEGER, comanda_productie_id INTEGER,
  produs TEXT, client TEXT, comanda_numar TEXT, cantitate DOUBLE PRECISION, um TEXT, mod_ambalare TEXT,
  buc_pe_cutie DOUBLE PRECISION, cutii_pe_palet INTEGER, cutii_total INTEGER, paleti INTEGER, observatii TEXT,
  creat_de TEXT, creat_la TEXT, modificat_la TEXT, tiparit_la TEXT, tipariri INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ambalari_paleti_comanda ON ambalari_paleti (comanda_id);
CREATE INDEX IF NOT EXISTS idx_ambalari_paleti_productie ON ambalari_paleti (comanda_productie_id);

-- Comenzile de mostre (lib/comanda-mostre.js; Vali, 09.12.2026): fără factură,
-- ieșite din depozit cu aviz, pe bon de consum.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS mostre INTEGER NOT NULL DEFAULT 0;

-- Comenzile pentru stoc (lib/comanda-stoc.js; Vali, 09.12.2026): fără client,
-- nu se facturează; marfa intră în depozit ca produs finit sau materie primă.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS pentru_stoc INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS stoc_ca TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS pe_stoc_la TEXT;

-- Categoria simplă din depozit (produse finite, produse intermediare,
-- consumabile, materie primă), ținută și pe produs: paletul nou o moștenește,
-- iar „Stoc la zi" o arată și când paleții n-au una (lib/stoc-categorii.js).
ALTER TABLE produse ADD COLUMN IF NOT EXISTS categorie_depozit TEXT;
CREATE TABLE IF NOT EXISTS produse_categorii_jurnal (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL,
  camp TEXT NOT NULL,
  vechi TEXT,
  nou TEXT,
  paleti INTEGER NOT NULL DEFAULT 0,
  de TEXT,
  la TEXT
);
CREATE INDEX IF NOT EXISTS idx_produse_categorii_jurnal_produs ON produse_categorii_jurnal (produs_id);

-- CU CAT A INTRAT PALETUL (10.11.2026) ----------------------------------------
-- „Cat s-a pus pe paleti dintr-un rand de receptie" se socotea din cantitatea
-- de ACUM a paletului. Dupa o iesire partiala paletul are mai putin, deci
-- randul receptiei reaparea in Intrare marfa, pe scaner si in Stoc la zi cu
-- marfa plecata ca „de alocat": 1000 kg puse pe palet, 300 scoase in productie
-- -> „300 kg de alocat" si 300 kg in plus la stoc. De-aia paletul tine minte
-- cu cat a intrat; coloana se scrie la intrare si nu se mai schimba.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS cantitate_intrare DOUBLE PRECISION;
-- Palet golit pe alt palet din raft cu același produs (Vali, 16.12.2026;
-- lib/ct-scaner.js contopeste): iese din depozit, marfa e pe contopit_in.
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS contopit_in INTEGER;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS contopit_la TEXT;
ALTER TABLE ct_paleti ADD COLUMN IF NOT EXISTS contopit_de TEXT;
-- Paletii de dinainte, o singura data (cat timp niciun palet n-are valoarea):
-- cat au acum, plus ce a plecat din ei prin iesiri partiale (iesirea care
-- goleste paletul ii lasa cantitatea neatinsa), minus ce s-a adaugat pe ei
-- dupa intrare.
UPDATE ct_paleti p SET cantitate_intrare = GREATEST(0, COALESCE(p.cantitate, 0)
       + COALESCE((SELECT SUM(il.cantitate) FROM ct_iesiri_linii il JOIN ct_iesiri i ON i.id = il.iesire_id
                    WHERE i.palet_id = p.id AND COALESCE(i.partiala, 0) = 1), 0)
       - COALESCE((SELECT SUM(a.cantitate) FROM ct_palet_adaugari a WHERE a.palet_id = p.id), 0))
 WHERE p.cantitate_intrare IS NULL AND COALESCE(p.cantitate, 0) > 0
   AND NOT EXISTS (SELECT 1 FROM ct_paleti z WHERE z.cantitate_intrare IS NOT NULL);

-- IESIREA PENTRU CONSUM INTERN (10.11.2026) ------------------------------------
-- Vali: „trebuie pusa si varianta cand scoti pentru depozit, pentru consum
-- intern, caz in care spui un motiv pentru ce ai scos si persoana care a
-- solicitat." Pe iesire raman pentru ce s-a scos marfa si cine a cerut-o.
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS consum_motiv TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS consum_solicitant TEXT;

-- PREZENTAREA MARFII LA RECEPTIE (13.11.2026) --------------------------------
-- Vali: „la receptie marfa sa se scrie si prezentarea marfii, nr de paleti si
-- buc pe paleti, iar apoi marfa sa astepte alocarea pe rafturi in depozit, ca si
-- marfa venita din productie, in aceeasi lista." Pe randul receptiei: cati
-- paleti au venit si cat e pe un palet plin; ultimul poate fi mai gol
-- (lib/prezentare.js). Din ea se fac paletii si etichetele dintr-o apasare.
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS paleti_nr INTEGER;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS paleti_pe DOUBLE PRECISION;
-- Receptia facuta din Procurement, pe o comanda la furnizor. Pana acum
-- „Receptie" de acolo scria doar cantitatea primita pe comanda, iar marfa nu
-- ajungea in depozit (modules/comenzi-furnizor.js, inDepozit).
ALTER TABLE receptii ADD COLUMN IF NOT EXISTS comanda_furnizor_id INTEGER;
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS comanda_furnizor_linie_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_receptii_comanda_furnizor ON receptii (comanda_furnizor_id);

-- ETICHETELE DE PRODUS, PE LOTURI (13.11.2026) ------------------------------
-- Vali: „un generator de etichete de produs ... alegi la final cate sa printezi
-- cu acel nr de lot, ulterior mai poti printa suplimentar" si „sa tina minte
-- fiecare lot de etichete imprimate, data si cine le-a imprimat".
-- Un lot = un produs + un numar de lot, cu campurile alese si ce scrie pe
-- eticheta (JSON). Fiecare tiparire e un rand separat: numerele etichetelor,
-- cine, cand, ce s-a scris altfel atunci si de ce (modules/etichete-produs.js).
CREATE TABLE IF NOT EXISTS etichete_loturi (
  id SERIAL PRIMARY KEY,
  lot TEXT NOT NULL,
  produs_id INTEGER,
  comanda_productie_id INTEGER,
  format TEXT NOT NULL DEFAULT '100x150',
  campuri TEXT NOT NULL,
  continut TEXT NOT NULL,
  tiparite INTEGER NOT NULL DEFAULT 0,
  creat_de_id INTEGER,
  creat_de TEXT,
  creat_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_etichete_loturi_lot_produs ON etichete_loturi (UPPER(lot), produs_id);
CREATE INDEX IF NOT EXISTS idx_etichete_loturi_productie ON etichete_loturi (comanda_productie_id);
CREATE TABLE IF NOT EXISTS etichete_tiparite (
  id SERIAL PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES etichete_loturi(id) ON DELETE CASCADE,
  fel TEXT NOT NULL,
  de_la INTEGER NOT NULL,
  pana_la INTEGER NOT NULL,
  modificari TEXT,
  motiv TEXT,
  tiparit_de_id INTEGER,
  tiparit_de TEXT,
  tiparit_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_etichete_tiparite_lot ON etichete_tiparite (lot_id, id);
-- 16.11.2026 — etichetele pe comanda clientului. Vali: „să poți genera și
-- etichetele pentru o comandă: selectezi comanda și faci etichete pentru ea."
-- Lotul ține minte comanda clientului, ca pagina comenzii să arate ce linii au
-- deja etichete. Loturile făcute din comenzile de producție ale unei comenzi de
-- client o primesc și ele (o dată; după, se scrie la facerea lotului).
ALTER TABLE etichete_loturi ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_etichete_loturi_comanda ON etichete_loturi (comanda_id);
UPDATE etichete_loturi l SET comanda_id = cp.comanda_id
  FROM comenzi_productie cp
 WHERE cp.id = l.comanda_productie_id AND l.comanda_id IS NULL AND cp.comanda_id IS NOT NULL;

-- 16.11.2026 — unitatea cererii de aprovizionare (lib/um-cerere.js). Vali, cu
-- comanda #107: „Dacă a cerut kg, în comandă de ce apare în producție 160
-- rolă?" Cererea se scrie în unitatea liniei din comanda clientului; până
-- acum n-o ținea, iar comanda de producție lua unitatea din nomenclator.
ALTER TABLE aprovizionari ADD COLUMN IF NOT EXISTS um TEXT;
-- Comenzile de producție care primiseră astfel altă unitate decât comanda
-- clientului, găsite pe 16.11.2026, toate încă neplecate în depozit: se trec pe
-- unitatea liniei din comanda clientului. O singură dată — doar cât au încă
-- unitatea greșită de atunci (perechile id, unitate de mai jos) și nicio
-- recepție. Cele două finalizate (20261028-009, 20261026-011) rămân cum au
-- intrat pe stoc.
UPDATE comenzi_productie_linii pl SET um = TRIM(cl.um)
  FROM comenzi_productie cp
  JOIN aprovizionari a ON a.id = cp.aprovizionare_id
  JOIN comenzi_linii cl ON cl.id = a.linie_id
 WHERE pl.comanda_id = cp.id
   AND pl.produs_id = a.produs_id
   AND cp.receptie_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM receptii r WHERE r.comanda_productie_id = cp.id AND r.stare <> 'anulata')
   AND NULLIF(TRIM(cl.um), '') IS NOT NULL
   AND (cp.id, LOWER(TRIM(COALESCE(pl.um, '')))) IN ((1570, 'rola'), (1572, 'rola'), (1574, 'buc'), (1576, 'buc'), (1578, 'rola'), (1579, 'buc'), (1546, 'buc'));
UPDATE comenzi_productie cp SET um = TRIM(cl.um)
  FROM aprovizionari a
  JOIN comenzi_linii cl ON cl.id = a.linie_id
 WHERE a.id = cp.aprovizionare_id
   AND cp.receptie_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM receptii r WHERE r.comanda_productie_id = cp.id AND r.stare <> 'anulata')
   AND NULLIF(TRIM(cl.um), '') IS NOT NULL
   AND (cp.id, LOWER(TRIM(COALESCE(cp.um, '')))) IN ((1570, 'rola'), (1572, 'rola'), (1574, 'buc'), (1576, 'buc'), (1578, 'rola'), (1579, 'buc'), (1546, 'buc'));

-- 17.11.2026 — termenul de plată (lib/termen-plata.js). Vali: „Vreau la orice
-- client sau furnizor să se poată defini termen de plată. Orice comandă preia
-- implicit termenul de plată al partenerului, dar se poate modifica punctual
-- la fiecare comandă; facturile emise și transmise către SmartBill să preia
-- automat și acest termen de plată." Număr de zile; NULL = nedefinit.
-- Comanda îl copiază la plasare, deci o schimbare pe fișă nu mută comenzile
-- deja făcute. Comenzile vechi rămân NULL și iau termenul fișei la facturare.
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS termen_plata_zile INTEGER;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS termen_plata_zile INTEGER;
ALTER TABLE comenzi_furnizor ADD COLUMN IF NOT EXISTS termen_plata_zile INTEGER;

-- 17.11.2026 — cursul pus de om pe comanda de client (lib/curs-comanda.js).
-- Vali: „prețurile se introduc în RON sau EUR, se păstrează cursul introdus
-- sau BNR; odată plasat, așa rămâne." curs_bnr ține cursul comenzii, oricare
-- ar fi el; curs_manual = 1 spune că l-a scris un om, nu BNR-ul zilei.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS curs_manual INTEGER NOT NULL DEFAULT 0;

-- 17.11.2026 — factura emisă din ERP și trimisă în SmartBill poartă numărul ei
-- fiscal (cel primit din SmartBill) ca document: după el o recunoaște
-- sincronizarea, ca să n-o mai aducă a doua oară (Vali: „Fact de la Maia Foods
-- nu trebuie dublată"), și după el se leagă încasările. De acum îl scrie
-- trimiterea (modules/facturi.js, scrieTrimisa); aici îl primesc cele trimise
-- înainte. Atinge doar facturile făcute în ERP care n-au încă un document.
UPDATE facturi SET document_extern = TRIM(smartbill_serie) || TRIM(smartbill_numar)
 WHERE directie = 'vanzare' AND sursa_import IS NULL
   AND COALESCE(TRIM(document_extern), '') = ''
   AND COALESCE(TRIM(smartbill_serie), '') <> '' AND COALESCE(TRIM(smartbill_numar), '') <> '';

-- 17.11.2026 — prețul scris în valută la marfa intrată în stoc
-- (lib/pret-valuta.js). Prețul rândului rămâne în lei; aici se ține minte din
-- ce s-a făcut: „1,25 EUR × 5,0912 (BNR din 17.11.2026)". Paleții făcuți din
-- rând o poartă mai departe în sursa prețului lor.
ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS pret_nota TEXT;

-- 17.11.2026 — starea de încasare adusă din SmartBill (modules/punte.js,
-- ingestFacturi). Sincronizarea trece singură o factură pe „plătită", „plătită
-- parțial" sau „anulată" când așa o ține SmartBill (Vali: „Primele 2 facturi
-- sunt încasate în SmartBill" — erau stornate). Fiecare asemenea schimbare
-- rămâne scrisă aici, cu ce era înainte: se poate citi (Facturi → „Stări aduse
-- din SmartBill") și, la nevoie, întoarce de mână.
CREATE TABLE IF NOT EXISTS facturi_stare_istoric (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL,
  din TEXT,
  in_ce TEXT NOT NULL,
  motiv TEXT,
  la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_facturi_stare_istoric_factura ON facturi_stare_istoric (factura_id);

-- 17.11.2026 — oferta în lei, euro sau dolari, cu cursul fixat pe ea, la fel
-- ca la comanda de client (lib/curs-comanda.js): curs_bnr ține cursul ofertei,
-- oricare ar fi el; curs_manual = 1 spune că l-a scris un om.
ALTER TABLE oferte ADD COLUMN IF NOT EXISTS moneda TEXT NOT NULL DEFAULT 'RON';
ALTER TABLE oferte ADD COLUMN IF NOT EXISTS curs_bnr DOUBLE PRECISION;
ALTER TABLE oferte ADD COLUMN IF NOT EXISTS curs_bnr_data TEXT;
ALTER TABLE oferte ADD COLUMN IF NOT EXISTS curs_manual INTEGER NOT NULL DEFAULT 0;
-- Prețul liniei de ofertă ține patru zecimale: 0,0345 € pe bucată e un preț.
ALTER TABLE oferte_linii ALTER COLUMN pret_unitar TYPE DOUBLE PRECISION;

-- 17.11.2026 — unificarea codurilor de produs (modules/unificare-coduri.js).
-- Ce a hotărât un om despre o pereche „produs vechi → produs care rămâne":
-- propusă de mână, respinsă („nu e același produs", nu se mai propune) sau
-- unificată. Unificarea propriu-zisă e scrisă, ca până acum, în produse_fuziuni.
CREATE TABLE IF NOT EXISTS produse_asocieri (
  id SERIAL PRIMARY KEY,
  vechi_id INTEGER NOT NULL,
  nou_id INTEGER NOT NULL,
  stare TEXT NOT NULL DEFAULT 'propusa',
  fel TEXT NOT NULL DEFAULT 'de_mana',
  nota TEXT,
  facut_de INTEGER,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_produse_asocieri_pereche ON produse_asocieri (vechi_id, nou_id);
-- Produsul cu cod vechi care e bun așa (transport, un serviciu, marfă fără
-- familie): nu mai apare în lista celor de unificat.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS cod_vechi_exceptat INTEGER NOT NULL DEFAULT 0;

-- Eticheta „cod vechi" și parcarea (Vali, 17.11.2026: „produsele vechi fără
-- stoc să le marcăm […] dacă nu mai sunt folosite o lună de zile le parchezi
-- undeva și nici nu le mai sugerezi"). Vezi lib/cod-vechi.js.
--   parcat_la:   ziua parcării; gol = neparcat. parcat_fel: 'auto' sau 'mana'.
--   neparcat_la: ziua în care un om l-a scos din parcare (ține loc de folosire).
--   nascut_la:   ziua în care a fost făcut produsul. Coloana se adaugă FĂRĂ
--                valoare implicită, ca produsele de dinainte să rămână goale,
--                și abia apoi primește una: doar cele făcute de acum o au.
-- Unitatea protejată (Vali, 17.11.2026: „Comanda trebuie să conțină și o bifă
-- dacă factura va fi sau nu pe unitate protejată. Dacă va fi, va avea serie cu
-- UPA; dacă nu, seria normală"). Bifa stă pe comandă și trece pe factura
-- făcută din ea. Vezi lib/upa.js.
-- Din ce s-au făcut prețurile produsului, când au fost scrise în valută și
-- trecute în lei: „Preț vânzare: 2 EUR × 5,0912 (BNR din 17.11.2026)".
ALTER TABLE produse ADD COLUMN IF NOT EXISTS pret_nota TEXT;
-- Greutatea netă, greutatea brută și modul de ambalare (Vali, 18.11.2026:
-- „pe produse vreau și câmpurile greutate netă, brută și mod ambalare, la
-- liber, dar sugerează automat ce s-a introdus deja"). Text liber, nu număr:
-- se scrie cum vine („12,5 kg", „450 g/rolă", „6 role/cutie").
ALTER TABLE produse ADD COLUMN IF NOT EXISTS greutate_neta TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS greutate_bruta TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS mod_ambalare TEXT;
-- Moneda pe fiecare articol al comenzii (Vali, 19.11.2026; lib/moneda-linie.js).
-- pret_unitar rămâne în LEI; aici se ține ce a scris omul: moneda, prețul în
-- valută și cursul la care a fost trecut în lei.
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS moneda TEXT;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS pret_valuta REAL;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS curs REAL;
-- Cu toate zecimalele: un preț în valută sau un curs scris de om nu are voie
-- să se întoarcă din bază altfel decât a fost scris.
ALTER TABLE comenzi_linii ALTER COLUMN pret_valuta TYPE DOUBLE PRECISION;
ALTER TABLE comenzi_linii ALTER COLUMN curs TYPE DOUBLE PRECISION;
-- Modificările cerute pe o comandă preluată în producție (Vali, 19.11.2026):
-- se aplică doar cu acordul producției. Tabela e și istoricul: cine a cerut,
-- cine a validat, data și ora. Vezi lib/acord-productie.js.
CREATE TABLE IF NOT EXISTS comenzi_cereri_modificare (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER NOT NULL REFERENCES comenzi(id) ON DELETE CASCADE,
  stare TEXT NOT NULL DEFAULT 'asteapta',
  solicitat_de_id INTEGER,
  solicitat_de_nume TEXT,
  solicitat_la TEXT,
  corp TEXT NOT NULL,
  schimbari TEXT,
  motiv TEXT,
  validat_de_id INTEGER,
  validat_de_nume TEXT,
  validat_la TEXT,
  raspuns TEXT
);
CREATE INDEX IF NOT EXISTS idx_cereri_modificare_comanda ON comenzi_cereri_modificare (comanda_id, id);
CREATE INDEX IF NOT EXISTS idx_cereri_modificare_stare ON comenzi_cereri_modificare (stare);
-- Firma care emite avizul sau proforma (Vali, 19.11.2026): 'cm' = Cash
-- Machine, 'wa' = Warehouse All. Gol pe documentele de dinainte = Cash Machine.
ALTER TABLE avize ADD COLUMN IF NOT EXISTS firma TEXT;
-- Avizul se poate modifica dupa ce a fost creat (Vali, 21.12.2026); fiecare schimbare ramane scrisa: cine, cand, ce.
CREATE TABLE IF NOT EXISTS avize_modificari (
  id SERIAL PRIMARY KEY,
  aviz_id INTEGER NOT NULL REFERENCES avize(id) ON DELETE CASCADE,
  la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  de TEXT,
  ce TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_avize_modificari_aviz ON avize_modificari (aviz_id);
ALTER TABLE proforme ADD COLUMN IF NOT EXISTS firma TEXT;
-- Adaosul pe categorie de produse (Vali, 18.11.2026: „adaos să fie pus pe
-- categorie de produse"). Treptele: adaosul propriu al produsului, apoi al
-- categoriei lui, apoi cel implicit al firmei (modules/produse.js).
CREATE TABLE IF NOT EXISTS adaos_categorii (
  categorie TEXT PRIMARY KEY,
  adaos REAL NOT NULL,
  actualizat_la TEXT
);
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS upa INTEGER NOT NULL DEFAULT 0;
-- Cum se face livrarea (Vali, 18.11.2026; lib/livrare-mod.js): 'agent', 'client',
-- 'intern', 'tert', 'pallex', 'sameday'. Gol la comenzile de dinainte.
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_mod TEXT;
-- Costul transportului pe comandă (Vali, 16.12.2026; lib/transport-comanda.js):
-- din cotația Pall-Ex / Sameday, lei fără TVA; se scade din marjă. Refacturat =
-- rând separat pe factură, cost + 3%, o singură dată (transport_factura_id).
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS transport_cost DOUBLE PRECISION;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS transport_refacturat INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS transport_cost_de TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS transport_cost_la TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS transport_factura_id INTEGER;
-- AWB-ul curierului, făcut de la aviz (Pall-Ex: numărul partidei din Nexus).
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS curier TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS aviz_id INTEGER;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS awb_de TEXT;
ALTER TABLE transport_curse ADD COLUMN IF NOT EXISTS awb_la TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS upa INTEGER NOT NULL DEFAULT 0;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS parcat_la TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS parcat_fel TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS neparcat_la TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS nascut_la TEXT;
ALTER TABLE produse ALTER COLUMN nascut_la SET DEFAULT to_char(now(), 'YYYY-MM-DD');
-- Adresa de livrare a partenerului (Vali, 23.11.2026). Goală = aceeași cu
-- adresa partenerului. Vezi lib/adresa-livrare.js.
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS adresa_livrare TEXT;
-- „Livrare la" pe comandă (Vali, 23.11.2026; lib/livrare-la.js): adresa de
-- livrare, persoana de contact, telefonul și emailul, ca text copiat la
-- plasarea comenzii din ale partenerului (sau scris de om).
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_adresa TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_contact TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_telefon TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS livrare_email TEXT;
-- Mai multe adrese de livrare pe același client (Vali, 26.11.2026). Cea de pe
-- fișă (parteneri.adresa_livrare) rămâne cea obișnuită; aici stau celelalte.
-- O adresă scoasă rămâne cu activ = 0. Vezi lib/adrese-livrare.js.
CREATE TABLE IF NOT EXISTS parteneri_adrese_livrare (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL REFERENCES parteneri(id),
  denumire TEXT,
  adresa TEXT NOT NULL,
  creat_la TEXT,
  creat_de INTEGER,
  activ INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS parteneri_adrese_livrare_partener ON parteneri_adrese_livrare (partener_id);
-- Persoana de contact pentru livrare, pe fiecare adresa de livrare (Vali,
-- 07.12.2026): pe adresa obisnuita de pe fisa si pe fiecare dintre celelalte.
-- La comanda, adresa aleasa isi aduce omul si telefonul. Vezi lib/adrese-livrare.js.
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS livrare_contact TEXT;
ALTER TABLE parteneri ADD COLUMN IF NOT EXISTS livrare_telefon TEXT;
ALTER TABLE parteneri_adrese_livrare ADD COLUMN IF NOT EXISTS contact TEXT;
ALTER TABLE parteneri_adrese_livrare ADD COLUMN IF NOT EXISTS telefon TEXT;
-- Istoricul rețetelor (Vali, 27.11.2026; lib/retete.js): fiecare componentă
-- adăugată, modificată sau scoasă, cu ce era și ce a rămas, cine, când și de
-- unde (om, SmartBill, import, copiere). Rândurile nu se șterg.
CREATE TABLE IF NOT EXISTS retete_istoric (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL,
  componenta_id INTEGER,
  componenta_nume TEXT,
  fel TEXT NOT NULL,
  cantitate_veche DOUBLE PRECISION,
  cantitate_noua DOUBLE PRECISION,
  sursa TEXT NOT NULL DEFAULT 'om',
  nota TEXT,
  utilizator_id INTEGER,
  utilizator_nume TEXT,
  la TEXT
);
CREATE INDEX IF NOT EXISTS retete_istoric_produs ON retete_istoric (produs_id);
-- Variante de materie primă pe un rând de rețetă (Vali, 16.12.2026; lib/retete-variante.js).
-- cantitate NULL = aceeași cu a componentei de bază.
CREATE TABLE IF NOT EXISTS retete_variante (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL,
  componenta_id INTEGER NOT NULL,
  varianta_id INTEGER NOT NULL,
  cantitate DOUBLE PRECISION,
  creat_la TEXT,
  creat_de TEXT
);
CREATE INDEX IF NOT EXISTS retete_variante_produs ON retete_variante (produs_id);
-- Materia generică în rețete (Vali, 17.12.2026; lib/materie-generica.js): produsul generic (e_generic = 1) ține
-- locul membrilor lui (generic_id pe fiecare); depozitul scoate FIFO dintre ei, oricare ar fi producătorul.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS e_generic INTEGER NOT NULL DEFAULT 0;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS generic_id INTEGER;
CREATE INDEX IF NOT EXISTS produse_generic ON produse (generic_id);
-- Genericul e rândul din rețetă, pe categoria produsului (Vali, 17.12.2026): categoria cerută; componenta_id e un produs din ea.
ALTER TABLE retete_componente ADD COLUMN IF NOT EXISTS categorie TEXT;
-- Unitatea în care omul a scris cantitatea pe rândul de rețetă (Vali, 17.12.2026; lib/reteta-unitate.js). Coloana cantitate rămâne în unitatea produsului.
ALTER TABLE retete_componente ADD COLUMN IF NOT EXISTS cantitate_scrisa DOUBLE PRECISION;
ALTER TABLE retete_componente ADD COLUMN IF NOT EXISTS um_scrisa TEXT;
-- Categoriile materiilor prime, propuse de ERP și validate de om (Vali, 17.12.2026; lib/categorii-materii.js).
ALTER TABLE produse ADD COLUMN IF NOT EXISTS categorie_materie_validata_la TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS categorie_materie_validata_de TEXT;
-- Categoriile de materii prime definite de om înainte să aibă produse (Vali, 17.12.2026: „să putem defini și categorii noi").
CREATE TABLE IF NOT EXISTS categorii_materii_prime (
  nume TEXT PRIMARY KEY,
  creat_de TEXT,
  creat_la TEXT
);
-- Materia primă stă într-o categorie definită de om (Vali, 17.12.2026: „categorii definite de noi, băgăm în ele materii prime
-- interschimbabile"). E altceva decât produse.categorie (nomenclator, adaos), care nu se atinge.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS categorie_materie TEXT;
CREATE INDEX IF NOT EXISTS idx_produse_categorie_materie ON produse (LOWER(TRIM(categorie_materie)));
-- Paleții de lemn la facturare (Vali, 17.12.2026; lib/paleti-factura.js): răspunsul de pe factură
-- (recuperam / facturam / fara), rândurile de paleți facturați și ieșirile lor din CT-Park.
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS paleti_mod TEXT;
-- Factura fara descarcare de stoc (Vali, 17.12.2026; lib/factura-fara-stoc.js): discount, diferenta de pret, alte facturi.
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS fara_stoc INTEGER NOT NULL DEFAULT 0;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS fara_stoc_fel TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS fara_stoc_motiv TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS fara_stoc_de TEXT;
-- Listele de pe scaner (Vali, 19.12.2026; lib/scan-liste.js): scanerul pregateste lista, stocul se misca prin metodele clasice.
-- AWB-urile scanate la plecarea din fulfillment (lib/ff-awb-scan.js): un rand pe colet scanat.
CREATE TABLE IF NOT EXISTS scan_liste (
  id SERIAL PRIMARY KEY,
  fel TEXT NOT NULL,
  ruta TEXT NOT NULL,
  stare TEXT NOT NULL DEFAULT 'deschisa',
  creat_de INTEGER,
  creat_de_nume TEXT,
  creat_la TEXT NOT NULL,
  finalizat_la TEXT,
  observatii TEXT,
  operata_la TEXT,
  operata_de TEXT
);
CREATE INDEX IF NOT EXISTS idx_scan_liste_stare ON scan_liste (stare);
CREATE TABLE IF NOT EXISTS scan_liste_randuri (
  id SERIAL PRIMARY KEY,
  lista_id INTEGER NOT NULL REFERENCES scan_liste(id) ON DELETE CASCADE,
  cod TEXT NOT NULL,
  fel TEXT,
  palet_id INTEGER,
  produs_id INTEGER,
  denumire TEXT,
  cantitate DOUBLE PRECISION NOT NULL,
  um TEXT,
  lot TEXT,
  unde TEXT,
  scanat_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_scan_liste_randuri_lista ON scan_liste_randuri (lista_id);
CREATE TABLE IF NOT EXISTS ff_awb_scanari (
  id SERIAL PRIMARY KEY,
  awb TEXT NOT NULL,
  colet TEXT NOT NULL,
  cod TEXT,
  scanat_la TEXT NOT NULL,
  scanat_de INTEGER,
  scanat_de_nume TEXT,
  UNIQUE (awb, colet)
);
CREATE TABLE IF NOT EXISTS facturi_paleti (
  id SERIAL PRIMARY KEY,
  factura_id INTEGER NOT NULL,
  comanda_id INTEGER,
  produs_id INTEGER NOT NULL,
  cantitate DOUBLE PRECISION NOT NULL,
  cost_unitar DOUBLE PRECISION,
  pret_unitar DOUBLE PRECISION NOT NULL,
  linie_id INTEGER,
  scazut DOUBLE PRECISION,
  scazut_la TEXT,
  creat_de TEXT,
  creat_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_facturi_paleti_factura ON facturi_paleti (factura_id);
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS paleti_factura_id INTEGER;
-- Listele de prețuri ale furnizorilor (Vali, 02.12.2026; lib/liste-preturi.js).
-- Fișierul urcat rămâne atașat (base64). O listă scoasă rămâne cu activa = 0.
CREATE TABLE IF NOT EXISTS liste_preturi (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL,
  nume TEXT,
  valabil_de_la TEXT,
  fisier_nume TEXT,
  fisier_tip TEXT,
  fisier TEXT,
  activa INTEGER NOT NULL DEFAULT 1,
  creat_de INTEGER,
  creat_la TEXT
);
CREATE INDEX IF NOT EXISTS liste_preturi_partener ON liste_preturi (partener_id);
CREATE TABLE IF NOT EXISTS liste_preturi_linii (
  id SERIAL PRIMARY KEY,
  lista_id INTEGER NOT NULL,
  denumire TEXT NOT NULL,
  cod TEXT,
  um TEXT,
  pret DOUBLE PRECISION,
  moneda TEXT,
  e_carton INTEGER NOT NULL DEFAULT 0,
  tip_carton TEXT,
  grosime_mm DOUBLE PRECISION,
  lungime_mm DOUBLE PRECISION,
  latime_mm DOUBLE PRECISION,
  pret_m2 DOUBLE PRECISION,
  cantitate_minima DOUBLE PRECISION,
  observatii TEXT,
  ordine INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS liste_preturi_linii_lista ON liste_preturi_linii (lista_id);
-- Anunțurile pop-up pentru un om anume (Vali, 02.12.2026; lib/anunturi.js):
-- de exemplu „factura ta a fost validată". Rămân nevăzute până apasă omul.
CREATE TABLE IF NOT EXISTS anunturi_utilizator (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER NOT NULL,
  titlu TEXT NOT NULL,
  mesaj TEXT,
  legatura TEXT,
  eticheta_legatura TEXT,
  cheie TEXT,
  de_la INTEGER,
  creat_la TEXT,
  vazut_la TEXT
);
CREATE INDEX IF NOT EXISTS anunturi_utilizator_nevazute ON anunturi_utilizator (utilizator_id) WHERE vazut_la IS NULL;
-- Bifa „vreau și pop-up-uri" din pagina Notificări. Fără rând = pornite.
CREATE TABLE IF NOT EXISTS anunturi_preferinte (
  utilizator_id INTEGER PRIMARY KEY,
  popup INTEGER NOT NULL DEFAULT 1,
  schimbat_la TEXT
);
-- Cutiile salvate din generatorul de cutii (modules/generator-cutii.js):
-- parametrii, ca să se poată redeschide și regenera oricând.
CREATE TABLE IF NOT EXISTS cutii_generate (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  parametri TEXT NOT NULL,
  rezumat TEXT,
  creat_de INTEGER,
  creat_la TEXT,
  activa INTEGER NOT NULL DEFAULT 1
);
-- Lista cutiilor generate: fiecare cutie o singură dată (cheie), cu ultima
-- dată când a fost cerută (modules/generator-cutii.js, tineMinte).
ALTER TABLE cutii_generate ADD COLUMN IF NOT EXISTS cheie TEXT;
ALTER TABLE cutii_generate ADD COLUMN IF NOT EXISTS ultima_la TEXT;
CREATE INDEX IF NOT EXISTS cutii_generate_cheie ON cutii_generate (cheie) WHERE activa = 1;
-- „Facturată" se ține separat de drumul mărfii (Vali, 02.12.2026: „final e
-- livrată și facturată; altfel poate fi facturată nelivrată sau livrată
-- nefacturată"). Se pune la validarea facturii (modules/facturi.js).
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS facturata_la TEXT;
-- De unde se livrează comanda, hotărât de administrator (lib/indrumare-comanda.js).
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS indrumare TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS indrumare_de TEXT;
ALTER TABLE comenzi ADD COLUMN IF NOT EXISTS indrumare_la TEXT;
-- Factura trimisa clientului pe email din ERP (lib/factura-email.js): ultima
-- trimitere — cand, cui si de cine. Istoricul intreg e in interactiuni.
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS trimisa_client_la TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS trimisa_client_catre TEXT;
ALTER TABLE facturi ADD COLUMN IF NOT EXISTS trimisa_client_de TEXT;
-- Gestiunile ascunse din paginile de stoc (Vali, 02.12.2026; lib/stoc.js).
ALTER TABLE depozite ADD COLUMN IF NOT EXISTS ascuns INTEGER NOT NULL DEFAULT 0;
-- Rețeta schimbată de om e „ținută de mână": importurile n-o mai ating.
ALTER TABLE produse ADD COLUMN IF NOT EXISTS reteta_de_mana INTEGER NOT NULL DEFAULT 0;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS reteta_de_mana_la TEXT;
ALTER TABLE produse ADD COLUMN IF NOT EXISTS reteta_de_mana_de TEXT;
-- Statusul pe produs (Vali, 27.11.2026; lib/status-linii.js): starea pusă de
-- om pe o linie și statusul comenzii din clipa aceea. Gol = merge cu comanda.
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS status_linie TEXT;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS status_linie_comanda TEXT;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS status_linie_la TEXT;
ALTER TABLE comenzi_linii ADD COLUMN IF NOT EXISTS status_linie_de TEXT;
-- Unificarea clienților (Vali, 26.11.2026; lib/parteneri-fuziune.js). Urma
-- fiecărei unificări: rândul întreg al partenerului scos, id-urile rândurilor
-- mutate (pe tabel), ce s-a completat pe cel păstrat. Din ea se poate desface.
CREATE TABLE IF NOT EXISTS parteneri_fuziuni (
  id SERIAL PRIMARY KEY,
  pastrat_id INTEGER NOT NULL,
  inghitit_id INTEGER NOT NULL,
  inghitit_nume TEXT,
  inghitit_cui TEXT,
  inghitit_rand TEXT,
  mutari TEXT,
  completari TEXT,
  adaugate TEXT,
  sterse TEXT,
  facut_de INTEGER,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  desfacut_la TEXT,
  desfacut_de INTEGER
);
CREATE INDEX IF NOT EXISTS parteneri_fuziuni_inghitit ON parteneri_fuziuni (inghitit_id);
-- Perechile despre care un om a spus „nu e același client": nu se mai propun.
-- a_id e mereu cel mai mic.
CREATE TABLE IF NOT EXISTS parteneri_unificare_respinse (
  id SERIAL PRIMARY KEY,
  a_id INTEGER NOT NULL,
  b_id INTEGER NOT NULL,
  facut_de INTEGER,
  facut_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS parteneri_unificare_respinse_pereche ON parteneri_unificare_respinse (a_id, b_id);

-- Proformele emise din comenzi (Vali, 18.11.2026: „emite proformă de către
-- agenți pentru clienții lor … direct din comandă, cu preluare la toate datele.
-- La număr incrementat, indiferent cine face proforma"). Un singur contor,
-- proforma_serie / proforma_urmator din setari_app, ca la avize. Clientul,
-- furnizorul, prețurile, moneda și cursul se copiază pe proformă la emitere.
-- O proformă greșită nu se șterge: se anulează, iar numărul rămâne folosit.
-- Vezi lib/proforma.js și modules/proforme.js.
CREATE TABLE IF NOT EXISTS proforme (
  id SERIAL PRIMARY KEY,
  serie TEXT NOT NULL,
  numar INTEGER NOT NULL,
  data TEXT NOT NULL,
  partener_id INTEGER REFERENCES parteneri(id),
  comanda_id INTEGER,
  comanda_numar TEXT,
  client_nume TEXT,
  client_cui TEXT,
  client_regcom TEXT,
  client_adresa TEXT,
  client_contact TEXT,
  client_telefon TEXT,
  client_email TEXT,
  furnizor TEXT,
  moneda TEXT NOT NULL DEFAULT 'RON',
  curs DOUBLE PRECISION,
  curs_nota TEXT,
  termen_plata_zile INTEGER,
  livrare TEXT,
  data_livrare TEXT,
  upa INTEGER NOT NULL DEFAULT 0,
  mentiune TEXT,
  observatii TEXT,
  subtotal DOUBLE PRECISION NOT NULL DEFAULT 0,
  tva DOUBLE PRECISION NOT NULL DEFAULT 0,
  total DOUBLE PRECISION NOT NULL DEFAULT 0,
  amprenta TEXT,
  agent_id INTEGER,
  agent_email TEXT,
  creat_de TEXT,
  creat_de_id INTEGER,
  creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
  anulat INTEGER NOT NULL DEFAULT 0,
  motiv_anulare TEXT,
  anulat_de TEXT,
  anulat_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_proforme_serie_numar ON proforme (serie, numar);
CREATE INDEX IF NOT EXISTS idx_proforme_comanda ON proforme (comanda_id);
CREATE TABLE IF NOT EXISTS proforme_linii (
  id SERIAL PRIMARY KEY,
  proforma_id INTEGER NOT NULL REFERENCES proforme(id) ON DELETE CASCADE,
  produs_id INTEGER,
  denumire TEXT NOT NULL,
  cod TEXT,
  um TEXT,
  cantitate DOUBLE PRECISION NOT NULL,
  pret_unitar DOUBLE PRECISION NOT NULL DEFAULT 0,
  cota_tva DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_proforme_linii_proforma ON proforme_linii (proforma_id);
INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('proforma_serie', 'PF', to_char(now(), 'YYYY-MM-DD')) ON CONFLICT (cheie) DO NOTHING;
INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('proforma_urmator', '1', to_char(now(), 'YYYY-MM-DD')) ON CONFLICT (cheie) DO NOTHING;


-- 04.12.2026 — o factură poate aduna mai multe comenzi ale aceluiași client
-- (Vali: „când facturezi o comandă să te întrebe dacă vrei să facturezi total
-- sau parțial și alte comenzi ale aceluiași client realizate deja").
-- facturi.comanda_id rămâne comanda din care s-a pornit; aici stau toate.
CREATE TABLE IF NOT EXISTS facturi_comenzi (
  factura_id INTEGER NOT NULL,
  comanda_id INTEGER NOT NULL,
  PRIMARY KEY (factura_id, comanda_id)
);
CREATE INDEX IF NOT EXISTS idx_facturi_comenzi_comanda ON facturi_comenzi (comanda_id);

-- 18.12.2026 — restul din producție, închis cu „0": producția a folosit tot ce i s-a dat,
-- deci ieșirea nu mai are ce întoarce și iese din lista „Rămas din producție"
-- (lib/neconform.js, inchideRest). Ieșirea, costul și stocul rămân neatinse.
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS rest_inchis_la TEXT;
ALTER TABLE ct_iesiri ADD COLUMN IF NOT EXISTS rest_inchis_de TEXT;

-- 18.12.2026 — comanda Sameday trimisă „spre fulfilment" (lib/ff-comenzi.js).
-- Livrarea din fulfilment scrie un rând „consum_comanda" cu comanda și avizul pe el;
-- cererea de marfă a fulfilmentului către depozit stă în ff_cereri_depozit.
ALTER TABLE ff_miscari ADD COLUMN IF NOT EXISTS comanda_id INTEGER;
ALTER TABLE ff_miscari ADD COLUMN IF NOT EXISTS aviz_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_ff_miscari_comanda ON ff_miscari (comanda_id);
CREATE TABLE IF NOT EXISTS ff_cereri_depozit (
  id SERIAL PRIMARY KEY,
  comanda_id INTEGER,
  linie_id INTEGER,
  produs_id INTEGER NOT NULL,
  cantitate DOUBLE PRECISION NOT NULL,
  adus DOUBLE PRECISION NOT NULL DEFAULT 0,
  um TEXT,
  status TEXT NOT NULL DEFAULT 'ceruta',   -- ceruta | adusa | anulata
  cerut_de TEXT,
  cerut_de_id INTEGER,
  creata_la TEXT,
  inchisa_la TEXT,
  inchisa_de TEXT
);
CREATE INDEX IF NOT EXISTS idx_ff_cereri_depozit_status ON ff_cereri_depozit (status);
CREATE INDEX IF NOT EXISTS idx_ff_cereri_depozit_comanda ON ff_cereri_depozit (comanda_id);

-- 18.12.2026 — gestiunile produselor (lib/gestiuni-produse.js): cele adăugate de mână, ca o
-- gestiune nouă să existe și înainte să aibă produse, și urma fiecărei mutări de cod.
CREATE TABLE IF NOT EXISTS gestiuni_produse (
  id SERIAL PRIMARY KEY,
  nume TEXT NOT NULL,
  creata_de TEXT,
  creata_la TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gestiuni_produse_nume ON gestiuni_produse (LOWER(nume));
CREATE TABLE IF NOT EXISTS gestiuni_mutari (
  id SERIAL PRIMARY KEY,
  produs_id INTEGER NOT NULL,
  din TEXT,
  in_gestiune TEXT NOT NULL,
  mutat_de TEXT,
  mutat_la TEXT
);
CREATE INDEX IF NOT EXISTS idx_gestiuni_mutari_produs ON gestiuni_mutari (produs_id);
-- CUI cu „RO” sau fără, după ANAF (lib/cui-tva.js): fiecare schimbare, cu forma veche.
CREATE TABLE IF NOT EXISTS parteneri_cui_tva (
  id SERIAL PRIMARY KEY,
  partener_id INTEGER NOT NULL,
  vechi TEXT,
  nou TEXT,
  platitor INTEGER,
  la TEXT,
  de TEXT
);
CREATE INDEX IF NOT EXISTS parteneri_cui_tva_partener ON parteneri_cui_tva (partener_id);
-- 23.12.2026 — registrul de alocari de la BRD Factoring (lib/factoring-alocari.js): cate un rand pentru fiecare
-- factura stinsa de o incasare intrata la banca, in contul de factoring. Cheia e unica: acelasi rand urcat a doua
-- oara nu se mai aplica. tranzactie_id = randul INCASARE din extrasul BRD, cand e urcat.
CREATE TABLE IF NOT EXISTS factoring_alocari (
  id SERIAL PRIMARY KEY,
  cheie TEXT NOT NULL UNIQUE,
  cont TEXT, data TEXT, debitor TEXT, nr_fact TEXT, valoare_factura DOUBLE PRECISION, sold_factura DOUBLE PRECISION,
  tip TEXT, ref TEXT, data_doc TEXT, suma DOUBLE PRECISION NOT NULL DEFAULT 0,
  stare TEXT NOT NULL DEFAULT 'aplicata', motiv TEXT,
  factura_id INTEGER, plata_id INTEGER, nota_id INTEGER, tranzactie_id INTEGER, legat_la TEXT,
  fisier TEXT, creat_de TEXT, creat_la TEXT DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS idx_factoring_alocari_factura ON factoring_alocari (factura_id);
CREATE INDEX IF NOT EXISTS idx_factoring_alocari_tranzactie ON factoring_alocari (tranzactie_id);


-- Pontaj si concedii (Vali, 23.12.2026; lib/pontaj.js). Un rand = ziua unui om.
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS sef_id INTEGER;
ALTER TABLE utilizatori ADD COLUMN IF NOT EXISTS fara_pontaj INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS concedii (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER NOT NULL,
  tip TEXT NOT NULL DEFAULT 'odihna',
  de_la TEXT NOT NULL,
  pana_la TEXT NOT NULL,
  zile INTEGER NOT NULL DEFAULT 0,
  motiv TEXT,
  inlocuitor TEXT,
  stare TEXT NOT NULL DEFAULT 'ceruta',
  sef_id INTEGER,
  raspuns TEXT,
  raspuns_de TEXT,
  raspuns_la TEXT,
  creat_de TEXT,
  creat_la TEXT
);
CREATE INDEX IF NOT EXISTS concedii_om ON concedii (utilizator_id, de_la);
CREATE TABLE IF NOT EXISTS pontaj (
  id SERIAL PRIMARY KEY,
  utilizator_id INTEGER,
  angajat_id INTEGER,
  zi TEXT NOT NULL,
  stare TEXT NOT NULL,
  de_la TEXT,
  pana_la TEXT,
  nota TEXT,
  concediu_id INTEGER,
  scris_de TEXT,
  scris_la TEXT
);
CREATE INDEX IF NOT EXISTS pontaj_zi ON pontaj (zi);
-- A doua cerere (23.12.2026): mai multe activitati pe zi (un rand = o activitate,
-- deci fara unicitatea pe om si zi) si oameni fara cont (angajat_id in loc de
-- utilizator_id). utilizatori.fara_pontaj: 0 obligatoriu, 1 fara, 2 optional.
ALTER TABLE pontaj DROP CONSTRAINT IF EXISTS pontaj_utilizator_id_zi_key;
ALTER TABLE pontaj ALTER COLUMN utilizator_id DROP NOT NULL;
ALTER TABLE pontaj ADD COLUMN IF NOT EXISTS angajat_id INTEGER;
CREATE INDEX IF NOT EXISTS pontaj_om_zi ON pontaj (utilizator_id, zi);
CREATE INDEX IF NOT EXISTS pontaj_angajat_zi ON pontaj (angajat_id, zi);
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS fara_pontaj INTEGER NOT NULL DEFAULT 0;
ALTER TABLE angajati ADD COLUMN IF NOT EXISTS pontat_de INTEGER;

-- Topul de vanzari al zilei (lib/top-vanzari.js): cine a vazut fereastra si in ce zi.
CREATE TABLE IF NOT EXISTS top_vanzari_vazut (
  utilizator_id INTEGER NOT NULL,
  zi TEXT NOT NULL,
  la TEXT,
  PRIMARY KEY (utilizator_id, zi)
);
`;

// Sumele din balanțe au opt-nouă cifre, iar REAL în Postgres e float pe patru
// octeți: ține vreo șapte cifre semnificative, deci 12.112.691,20 se rotunjește
// la 12.112.691. Pe o factură nu se vede, pe o balanță se vede. Coloanele
// astea trec pe dublă precizie — separat, cu try, fiindcă harness-ul local pe
// SQLite nu cunoaște „ALTER COLUMN ... TYPE".
const COLOANE_DUBLE = [
  ["balante_snapshot", ["si_d", "si_c", "r_d", "r_c", "ts_d", "ts_c", "sf_d", "sf_c"]],
  ["inregistrari_contabile", ["debit", "credit"]],
];

// Plasa de siguranță sub dedup: același număr de factură de vânzare, la aceeași
// firmă, nu poate intra de două ori.
//
// Dedupul din punte și din import e COD, iar codul s-a stricat deja o dată:
// numărul venea din SmartBill ca „0052", intra în bază ca 52, și nu se mai
// recunoșteau între ele — 9 documente în 20 de exemplare, 315.159 lei de
// vânzări care nu există (povestea întreagă e în lib/documente.js). Indexul e o
// regulă a BAZEI: dacă se strică iar cheia, a doua inserare pică și puntea o
// scrie la erori — o linie în log în loc de creanțe inventate.
//
// Se pune doar peste facturile VENITE DIN IMPORT (sursa_import completată):
// acolo inserarea e deja într-un try/catch care raportează. O factură scrisă de
// mână rămâne cum era, ca să nu dea nimeni de o pagină albă. Achizițiile rămân
// și ele pe dinafară — la bonuri fiscale numerele se reciclează, și două bonuri
// „42" chiar sunt două bonuri.
//
// Dacă în bază mai sunt duplicate, crearea pică; se reîncearcă la următoarea
// pornire, după curățare. De-aia e într-un try/catch care nu blochează nimic.
// O factură nu poate intra de două ori în comision, nici la același agent,
// nici la doi agenți diferiți. Indexul e parțial fiindcă o linie scoasă
// (activ = 0) trebuie să poată fi înlocuită cu alta.
async function pazaComisionuluiManual() {
  try {
    await exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_comision_manual_o_singura_data
         ON comision_manual (factura_id) WHERE activ = 1`
    );
  } catch (e) {
    // Baza n-are încă tabelul, sau are deja dubluri de curățat.
  }
}

// Un client nu poate fi cesionat de doua ori in acelasi timp. Indexul e
// partial: un client scos din factoring (activ = 0) trebuie sa poata fi pus
// la loc mai tarziu, eventual la alta banca.
async function pazaFactoringului() {
  try {
    await exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_factoring_client_o_data
         ON factoring_clienti (partener_id) WHERE activ = 1`
    );
  } catch (e) {
    // Baza n-are inca tabelul, sau are deja dubluri de curatat.
  }
}

// Clauza de cesiune BRD, exact cum apare azi pe facturile din SmartBill.
// {IBAN} se inlocuieste cu IBAN-ul bancii, ca sa nu fie scris de doua ori.
const CLAUZA_BRD =
  "Pentru a fi liberatoare, plata pentru stingerea creanței se va face exclusiv în contul IBAN nr. {IBAN}, " +
  "deschis la BRD – Groupe Société Générale – Direcția Factoring care a preluat creanța noastră prin cesiune " +
  "în cadrul unui contract de factoring.";

// Primii clienti de factoring, cei pe care ii stim deja din SmartBill.
// Numarul de contract il are doar Delivery Solutions — restul poarta doar
// clauza. Daca potrivirea dupa nume gaseste mai multi parteneri (sunt
// dubluri in baza), il luam pe cel cu cele mai multe facturi: ala e cel real.
const FACTORING_INITIAL = [
  { cauta: "emag retail%", contract: null },
  { cauta: "delivery solutions%", contract: "Contract nr. 03 din 10.09.2020 Sameday ROMANIA" },
  { cauta: "beko romania%", contract: null },
  { cauta: "cargus s%", contract: null },
  { cauta: "kandia%", contract: null },
];

// Se cheama la fiecare pornire, dar scrie doar pe gol: daca tabelul are deja
// randuri, nu atinge nimic. Altfel un client scos de Vali ar reveni singur la
// urmatorul deploy.
async function seamanaFactoringul() {
  try {
    const areBanci = await prepare("SELECT COUNT(*) AS n FROM factoring_banci").get();
    let bancaId = null;
    if (!Number(areBanci && areBanci.n)) {
      const b = await prepare(
        `INSERT INTO factoring_banci (nume, iban, procent_implicit, clauza, activ)
         VALUES (?, ?, ?, ?, 1) RETURNING id`
      ).get("BRD – Groupe Société Générale, Direcția Factoring", "RO37BRDE428SV00000884280", 85, CLAUZA_BRD);
      bancaId = b && b.id;
    } else {
      const b = await prepare("SELECT id FROM factoring_banci WHERE activ = 1 ORDER BY id LIMIT 1").get();
      bancaId = b && b.id;
    }

    const areClienti = await prepare("SELECT COUNT(*) AS n FROM factoring_clienti").get();
    if (Number(areClienti && areClienti.n)) return;

    for (const f of FACTORING_INITIAL) {
      const p = await prepare(
        `SELECT p.id, COUNT(fa.id) AS facturi
           FROM parteneri p
           LEFT JOIN facturi fa ON fa.partener_id = p.id AND fa.directie = 'vanzare'
          WHERE LOWER(p.nume) LIKE ?
          GROUP BY p.id
          ORDER BY facturi DESC, p.id
          LIMIT 1`
      ).get(f.cauta);
      if (!p) continue;
      await prepare(
        `INSERT INTO factoring_clienti (partener_id, banca_id, procent_finantare, contract_nr, activ)
         VALUES (?, ?, 85, ?, 1)`
      ).run(p.id, bancaId, f.contract);
    }
  } catch (e) {
    // Baza n-are inca tabelele, sau parteneri lipseste — se reincearca la
    // urmatoarea pornire.
  }
}

async function pazaFacturilorDuble() {
  try {
    await exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_facturi_vanzare_import_unic
         ON facturi (COALESCE(firma_id, 0), upper(serie), numar)
      WHERE directie = 'vanzare' AND activ = 1 AND numar IS NOT NULL
        AND serie IS NOT NULL AND sursa_import IS NOT NULL`
    );
  } catch (e) {
    // Mai sunt duplicate în bază, sau baza nu suportă indecși parțiali.
  }
}

async function largesteSume() {
  for (const [tabel, coloane] of COLOANE_DUBLE) {
    for (const c of coloane) {
      try {
        await exec(`ALTER TABLE ${tabel} ALTER COLUMN ${c} TYPE DOUBLE PRECISION`);
      } catch (e) {
        return; // SQLite local, sau deja schimbat — nu insistăm
      }
    }
  }
}

// Coloana „activ" a apărut peste niște tabele deja pline. Până nu trece
// ANALYZE peste ele, PostgreSQL n-are nicio statistică despre ea și
// presupune, din lipsă de altceva, că o egalitate pe o coloană necunoscută
// prinde 0,5% din rânduri. Cum toate interogările de facturi și de plăți trec
// acum printr-un „WHERE activ = 1", planificatorul crede că lucrează cu 40 de
// facturi în loc de 8.000 și alege nested loop peste tot — de unde pagini care
// se încarcă în minute, nu în secunde. ANALYZE la pornire e ieftin (tabelele
// sunt mici) și pune lucrurile la loc imediat, fără să așteptăm autovacuum.
async function actualizeazaStatistici() {
  for (const tabel of ["facturi", "plati", "facturi_linii"]) {
    try {
      await exec(`ANALYZE ${tabel}`);
    } catch (e) {
      return; // SQLite local sau lipsă de drepturi — nu blocăm pornirea
    }
  }
}

// ---- îndreptări punctuale -------------------------------------------------
//
// Corecturi făcute o singură dată pe datele reale, cerute anume de Vali, pentru
// care ERP-ul n-are — și nu trebuie să aibă — un buton. Fiecare e strânsă în
// condiții care o fac să nu prindă nimic pe altă bază și nimic a doua oară, și
// fiecare lasă o mențiune pe documentul atins. Un pas care a trecut poate fi
// șters de aici la următoarea curățenie.
const NOTA_FCT3 =
  "Îndreptată pe 17.11.2026: prețul de 35,20 era în euro (comanda #97) și fusese luat drept lei. " +
  "Acum e 188,64 lei, ca pe factura din SmartBill (CSHM3407: 8.488,80 lei fără TVA).";

async function indreptariPunctuale() {
  // Prin `module.exports.prepare`, nu prin `pool` direct: așa pasul se poate
  // încerca în teste pe o bază adevărată, cu aceeași interogare ca pe live.
  const bd = module.exports;

  // 18.12.2026 — recepția REC-20261217-336 (AFCO, LDPE) a fost scrisă în tone în loc de kilograme: 2.750 „tonă"
  // × 1.380 EUR/tonă, adică 20,3 milioane de lei în loc de 20.301,73 (Vali: „corectează tu"). O singură dată.
  try {
    const facut = await bd.prepare("SELECT 1 AS x FROM setari_app WHERE cheie = 'receptie_336_din_tone_in_kg'").get();
    if (!facut) {
      const r = await require("./unitati-masura").receptieDinToneInKg(bd, "REC-20261217-336", { cine: "ERP (cerut de Valentin Oeru)", motiv: "recepția REC-20261217-336 a fost scrisă în tone în loc de kilograme; prețul pe unitate împărțit la 1.000" });
      // Se bifează doar dacă recepția a fost găsită: pe o bază fără ea (teste, copie veche) nu rămâne scris că s-a făcut.
      if (r && r.gasita) {
        await bd.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('receptie_336_din_tone_in_kg', ?, to_char(now(), 'YYYY-MM-DD HH24:MI:SS')) ON CONFLICT (cheie) DO NOTHING").run(JSON.stringify(r));
        console.log("[db] recepția 336 din tone în kg:", JSON.stringify(r));
      }
    }
  } catch (e) {
    console.error("[db] recepția 336 din tone în kg:", e.message);
  }

  // 10.12.2026 — fiecare intrare de marfă are lot (lib/loturi.js). Paleții
  // rămași fără lot primesc unul; se poate rula la fiecare pornire.
  try {
    const r = await require("./loturi").asiguraToate(bd);
    if (r.paleti || r.linii) console.log(`[db] loturi puse: ${r.paleti} paleți, ${r.linii} linii`);
  } catch (e) {
    console.error("[db] loturile paleților:", e.message);
  }

  // 09.12.2026 — comenzile făcute pe numele firmei înseși sunt comenzi pentru
  // stoc (lib/comanda-stoc.js). O singură dată; de aici încolo le marchează
  // salvarea comenzii.
  try {
    const facut = await bd.prepare("SELECT 1 AS x FROM setari_app WHERE cheie = 'comenzi_pentru_stoc_marcate'").get();
    if (!facut) {
      await bd
        .prepare(
          `UPDATE comenzi SET pentru_stoc = 1, stoc_ca = COALESCE(stoc_ca, 'produse finite')
            WHERE pentru_stoc = 0 AND factura_id IS NULL
              AND partener_id IN (SELECT p.id FROM parteneri p JOIN firme f ON f.implicita = 1
                                   WHERE LENGTH(regexp_replace(COALESCE(p.cui, ''), '[^0-9]', '', 'g')) >= 4
                                     AND regexp_replace(COALESCE(p.cui, ''), '[^0-9]', '', 'g') = regexp_replace(COALESCE(f.cui, ''), '[^0-9]', '', 'g'))`
        )
        .run();
      await bd.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('comenzi_pentru_stoc_marcate', '1', to_char(now(), 'YYYY-MM-DD')) ON CONFLICT (cheie) DO NOTHING").run();
    }
  } catch (e) {
    console.error("[db] marcarea comenzilor pentru stoc:", e.message);
  }

  // 02.12.2026 — gestiunile cu piese de barcă ies din paginile de stoc (Vali:
  // „ascunde gestiunile cu piese de barcă etc. din stocuri — Musto, Plastimo
  // etc., toate cele"). O singură dată: după aceea hotărăște bifa din Depozite,
  // iar o gestiune arătată la loc de om nu se mai ascunde singură.
  try {
    const facut = await bd.prepare("SELECT 1 AS x FROM setari_app WHERE cheie = 'depozite_barca_ascunse'").get();
    if (!facut) {
      const { NUME_BARCA } = require("./stoc");
      await bd.prepare(`UPDATE depozite SET ascuns = 1 WHERE ${NUME_BARCA.map(() => "LOWER(denumire) LIKE ?").join(" OR ")}`).run(...NUME_BARCA.map((n) => "%" + n + "%"));
      await bd.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES ('depozite_barca_ascunse', '1', ?) ON CONFLICT (cheie) DO NOTHING").run(new Date().toISOString());
    }
  } catch (e) {
    console.error("[db] ascunderea gestiunilor de barcă:", e.message);
  }

  // 02.12.2026 — comenzile care au deja o factură bună primesc „facturată"
  // (comenzi.facturata_la; lib/comenzi-stari.js, etichetaComenzii): factură
  // validată în ERP sau ciornă plecată deja în SmartBill (cele de dinainte de
  // 18.11.2026, care au număr fiscal). Se scrie doar unde lipsește, deci se
  // poate repeta la fiecare pornire. De acum înainte o pune validarea.
  await bd
    .prepare(
      `UPDATE comenzi c SET facturata_la = x.cand
  FROM (SELECT f.comanda_id, MIN(COALESCE(NULLIF(f.validata_la, ''), NULLIF(f.smartbill_sync_la, ''), NULLIF(f.data_emiterii, ''))) AS cand
          FROM facturi f
         WHERE f.comanda_id IS NOT NULL AND COALESCE(f.activ, 1) = 1 AND f.directie = 'vanzare'
           AND (f.status IN ('emisa', 'platita', 'platita_partial') OR (f.status = 'ciorna' AND COALESCE(f.smartbill_numar, '') <> ''))
         GROUP BY f.comanda_id) x
 WHERE x.comanda_id = c.id AND c.facturata_la IS NULL AND x.cand IS NOT NULL`
    )
    .run()
    .catch((e) => console.error("[db] facturata_la pe comenzile deja facturate:", e.message));

  // 17.11.2026 — FCT-3, Crama Ceptura (Vali: „da, repară").
  //
  // Factura s-a făcut din comanda #97, în euro, înainte ca factura unei
  // comenzi în valută să se scrie în lei la cursul ei: prețul de 35,20 era în
  // euro, iar ERP-ul l-a ținut drept lei — 1.916,64 lei cu TVA în loc de
  // 10.271,45. În SmartBill factura (CSHM3407) e în lei, 45 × 188,64, adică
  // 8.488,80 fără TVA; așa a intrat și dublura ei adusă de sincronizare. Aici
  // se pune prețul din SmartBill pe linia facturii din ERP.
  try {
    const atinse = await bd
      .prepare(
        `UPDATE facturi_linii l SET pret_unitar = 188.64
           FROM facturi f
          WHERE f.id = l.factura_id AND f.directie = 'vanzare'
            AND UPPER(TRIM(COALESCE(f.serie, ''))) = 'FCT' AND f.numar = 3
            AND UPPER(TRIM(COALESCE(f.smartbill_serie, ''))) = 'CSHM' AND TRIM(COALESCE(f.smartbill_numar, '')) = '3407'
            AND ABS(l.cantitate - 45) < 0.0005 AND ABS(l.pret_unitar - 35.2) < 0.005
          RETURNING l.factura_id AS id`
      )
      .all();
    if (atinse.length) {
      await bd
        .prepare("UPDATE facturi SET observatii = TRIM(COALESCE(observatii, '') || ' ' || CAST(? AS TEXT)) WHERE id = ?")
        .run(NOTA_FCT3, atinse[0].id);
    }
  } catch (e) {
    // Baza n-are încă tabelele ori coloanele: nu e baza pe care s-a greșit.
  }

  // 23.11.2026 — ziua de 19.11 din „Comenzi Sameday", urcată pe 23.11.
  // Vali: „Am urcat ziua 19.11 din comenzi consumabile la 23.11, poți
  // modifica tu, te rog, corespunzător."
  //
  // La urcare, ziua se alege din formular și vine completată cu ziua de azi;
  // fișierul zilei de 19.11 a intrat așa ca 23.11 (12.509,68 lei) și a făcut
  // comanda #146 „Sameday 23.11.2026". Aici ziua trece pe 19.11, iar comanda
  // ei își ia numele zilei, livrarea cerută în ziua lucrătoare următoare
  // (vineri, 20.11) și observația corectă. Liniile zilei și ale comenzii nu
  // se ating.
  //
  // Prinde doar rândul acela: ziua 23.11 legată de comanda #146, cu comanda
  // încă „nouă", făcută de ERP și purtând numele greșit, și doar dacă 19.11
  // nu există deja. După ce a trecut — sau pe altă bază — nu mai prinde nimic,
  // deci ziua adevărată de 23.11, urcată după aceea, rămâne neatinsă.
  try {
    const mutata = await bd
      .prepare(
        `UPDATE consumabile_zile z SET data = '2026-11-19'
          WHERE z.data = '2026-11-23' AND z.comanda_id = 146
            AND EXISTS (SELECT 1 FROM comenzi c WHERE c.id = 146 AND c.numar = 'Sameday 23.11.2026'
                           AND c.status = 'noua' AND c.sursa = 'sameday')
            AND NOT EXISTS (SELECT 1 FROM consumabile_zile v WHERE v.client = z.client AND v.data = '2026-11-19')
          RETURNING z.id AS id`
      )
      .all();
    if (mutata.some((r) => Number(r && r.id) > 0)) {
      await bd
        .prepare(
          `UPDATE comenzi SET numar = 'Sameday 19.11.2026', data_livrare_ceruta = '2026-11-20',
                  observatii = REPLACE(COALESCE(observatii, ''), 'pentru 23.11.2026', 'pentru 19.11.2026')
            WHERE id = 146 AND numar = 'Sameday 23.11.2026'`
        )
        .run();
      console.log("[indreptari] ziua Sameday urcată pe 23.11 a trecut pe 19.11, cu comanda #146");
    }
  } catch (e) {
    // Baza n-are încă tabelele ori coloanele: nu e baza pe care s-a greșit.
  }
}

async function migrate() {
  await exec(SCHEMA);
  await exec(ALTERARI);
  // „kg" mereu cu litere mici, în toate tabelele care țin o unitate de măsură (lib/unitati-masura.js).
  try {
    await require("./unitati-masura").paza(exec);
  } catch (e) {
    console.error("[db] unitatea kg:", e.message);
  }
  await largesteSume();
  await pazaFacturilorDuble();
  await pazaComisionuluiManual();
  await pazaFactoringului();
  await seamanaFactoringul();
  await indreptariPunctuale();
  await actualizeazaStatistici();
}

module.exports = { prepare, exec, migrate, pool, CLAUZA_BRD, indreptariPunctuale, NOTA_FCT3 };
