# Teljesítménymérés és optimalizálási döntések

**2027. január 1. · helyi production build · nincs éles kiadás**

A futó alkalmazás egyetlen változása ebben a csomagban az alapból kikapcsolt
memóriamérés. A [memóriaaudit](performance-memory-audit.md) leírja a bekötést,
a [Railway-terv](railway-koltsegoptimalizalas.md) a bevezetést. A robotszabály
külön ágon van. A képes és kép nélküli kísérlet a terhelés hatását méri.
Nem jelzi előre, hogy egy távoli robot hány kérést hagy majd el.

## Ismételhető környezet

Node 24.20.0, npm 11.19.0, Linux x64, Next.js 16.4.6, React 19.3.0, Payload 3.90.2,
PostgreSQL 18.7, Sharp 0.35.5 és libvips 8.18.7. A futó kód alapja `98399961`
és a mérés bekötése. A külön adminisztrációs tesztjavítás nem változtat a build viselkedésén.
A projekt Node- és npm-követelményeit és a rögzített csomagokat minden ismétléskor ellenőrizd.

1. Friss, titkok és környezeti fájlok nélküli munkakönyvtárban futtasd a
   `node scripts/install-reviewed-dependencies.mjs` parancsot. A lockfile maradjon érintetlen.
   A további lépésekhez csak loopbacket engedő, eldobható, más szolgáltatást nem tartalmazó
   tesztkörnyezetet használj. A mérő csak a gyermekfolyamat Node TCP-kapcsolatait szűri.
   A rendszerszintű hálózati korlát külön szükséges a buildhez, a seedhez és a futáshoz is.
   A méréseknél a helyi címeken kívüli IPv4/IPv6 kapcsolódást a tesztkörnyezet is blokkolta.
2. Csak helyi, üres PostgreSQL-fürt, 127.0.0.1, 56481-es port, `kineticare_ci` tesztszerep,
   `kc_seed` adatbázis, 175 kapcsolat, JIT nélkül. Nincs élő adat, kötet, proxy, porttovábbítás,
   valós kulcs, külső szolgáltatás vagy számlázási sor. A lenti példa kizárólag új, elszigetelt
   laborban használható. A localhost URL, a tesztüzem és a tesztadatok ellenére tilos külső forgalmat engedni.
   Az alkalmazásteszteket a projekt a teljesítménypróbától külön, `kineticare_ci` nevű adatbázison futtatja.
3. A tiszta shellben állítsd elő a rövid életű demóértékeket. Az adatbázis és az üres
   tesztkönyvtár előfeltétel. Csak a tároló migrációi futnak. A bootstrap az első
   felhasználó meglévő fejléc-ellenőrzését használja. A mintában a jelszó nincs eltárolva.

```bash
set -eu
export DATABASE_URI=postgresql://kineticare_ci@127.0.0.1:56481/kc_seed
export NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_SERVER_URL=http://127.0.0.1:3400
export BARION_ENVIRONMENT=test BARION_API_URL=https://api.test.barion.com
export BARION_PAYEE_EMAIL=ci@example.test
export PAYLOAD_SECRET="$(openssl rand -hex 32)" BARION_POSKEY_TEST="$(openssl rand -hex 16)"
node node_modules/payload/bin.js migrate
node --import tsx --input-type=module <<'JS'
import { getPayload } from 'payload'
import { randomBytes } from 'node:crypto'
import config from './src/payload.config.ts'
const payload = await getPayload({ config })
if ((await payload.count({ collection: 'users' })).totalDocs !== 0) throw Error('Nem üres labor')
const token = process.env.FIRST_USER_BOOTSTRAP_TOKEN = randomBytes(32).toString('hex')
await payload.create({
  collection: 'users',
  data: {
    name: 'DUMMY owner',
    email: 'owner@kineticare.local',
    password: randomBytes(20).toString('hex') + 'Za9!'
  },
  req: { headers: new Headers({ 'x-kineticare-bootstrap-token': token }) }
})
await payload.destroy()
process.exit(0)
JS
node --import tsx src/scripts/seed.ts
npm run build
```

4. Azonos, leállított helyi minta külön másolata, azonos build, azonos médiafájlok,
   üres Next képtár és szabad 3400-as port kell **minden** futáshoz. Használj külön
   hálózati névtereket vagy egymást követő, új tesztgépeket. Ne törölj működő tárat.
   A mérő saját `next start` folyamatot indít. A célcím nem paraméterezhető.
   Fájlonként az alábbiak közül egyetlen futtatást válassz. A rövid `smoke`
   mód csak a működés ellenőrzésére szolgál.

```bash
node scripts/perf/replay.mjs control full > control.jsonl
node scripts/perf/replay.mjs images full > images.jsonl
node scripts/perf/replay.mjs off health > off.jsonl
node scripts/perf/replay.mjs on health > on.jsonl
node scripts/perf/replay.mjs control timeline < minutes.json > control-timeline.jsonl
node scripts/perf/replay.mjs images timeline < minutes.json > images-timeline.jsonl
node scripts/perf/summarize.mjs < images.jsonl > images-summary.json
```

A `timeline` bemenet 90 darab, egyenként két egész számból álló tömb JSON-listája.
A párokban előbb a többi kérés, utána a célzott kép adott percre jutó darabszáma áll.
Értékenként 0–60 megengedett. A két összeg kötelezően 303 és 527.
Csak összesített darabszám szükséges. A bemenethez az egyperces HTTP-darabszámokból
vond ki a célzott képeket, majd párosítsd ezt az adott perc képszámával. Az üres perc nulla.
Hiányzó adatra ne helyettesíts nullát. A privát mellékletben benne van a használt lista.

### Terhelés és minta

- `full` módban két független párt indítottunk. Indulás után 900 s kérés nélkül.
  Ezután a `/`, `/kurzusok`, `/kurzusok/demo-kezrehab-001`, `/blog`,
  `/blog/kezrehabilitacio-alapok` és az első nyers fotó következett,
  két másodperc szünettel. Nyolc 384 px-es kép kettesével, öt másodperc
  szünet, ugyanaz a nyolc újra és öt másodperc szünet. Ez a bemelegítés mindkét oldalon azonos.
- A 90 perces szakaszban a kontroll csak a fenti öt oldalról kér 303 választ
  körforgásban. A képes pár ugyanehhez 527 képet kér. Egyenletesen, az időrések közepén
  indulnak. A `timeline` változat ezen felül az üresjárat előtt egyszer megnyitja a
  Railway egészségellenőrzésének `/admin` útvonalát, és az egyes perceken belül
  osztja el a kéréseket. A többi kérés darabszáma megmarad, de nem ismerjük és nem játsszuk
  vissza a valódi látogatók útvonalait, munkamenetét, adatait vagy másodpercen belüli csúcsait.
  A végén minden teljes futásnál 30 perc nyugalom következik.
- A `health` próbában egyetlen `/admin` után 15 perc üresjáratot vizsgálunk.
  A kapcsoló ki- és bekapcsolása az egyetlen szándékos különbség. Minden hosszú
  próbában a monitor be van kapcsolva. A szintetikus adatbázison engedélyezett
  háttérmunka nem jelenti automatikusan a cronok indulását.
- `scripts/perf/replay.mjs` a pontos forráslistát és sorrendet is tartalmazza.
  Négy csapatfotó, két SOS-fotó, egy videós segítségkép és az asztali poszter.
  A szélességek 384, 640, 750, 828, 1080, 1200, 1920 és 2048 px. A minőség 75,
  az Accept WebP. Az első nyolc kulcs meleg. A 64 lehetséges kulcs nem feltétlenül
  jelent 64 különböző felbontást. A teljesítménypróba kizárólag helyi publikus képeket használ. Mindhárom pár a MIME-ellenőrzéssel és közös megszakítással rendelkező változatot használja. Az első, megszakadt sorozat részadatait kizártuk. Minden párt új példányokon, az elejétől indítottunk újra.
- A `scripts/perf/probe.mjs` külön gyermekfolyamatban, a tesztkiszolgálóval együtt fut.
  Ötmásodperces mintákat küld IPC-n a Node-folyamatról, a Payload alapértelmezett
  bejegyzéséről, a kapcsolatkészletről és a már betöltött Sharp állapotáról.
  A Next által betöltött CommonJS Sharp prototípusán a sikeres aszinkron `toBuffer`
  hívásokat méri. Ez a helyi, egyéb képfeldolgozás nélküli útvonalra vonatkozik.
  Az eltelt idő a sorban állást is tartalmazhatja. Az ESM feltöltési út kívül marad.
  A mérő nem része a futó webáruháznak. A párhuzamos helyi folyamatok azonos gépen
  osztoztak, ezért az idők összehasonlítása korlátozott.
- `scripts/perf/summarize.mjs` fázisonként rendezett minta alapján, felfelé kerekített
  ranggal számol percentilist. Az átlag az egyenletes minták számtani átlaga.
  Az indulási minta a preloaderé, a szerver készenléte előtti állapot. A maximum mintavételi
  maximum. A CPU a szakasz első és utolsó mintájának különbsége, felhasználói és rendszeridő
  együtt. A rövid fázis kevesebb mint két mintájánál nincs CPU-érték. A válaszméret
  az identity kódolással átvett test. A fejléc, TLS és számlázott kimenet kívül esik rajta.
  Az első hibás HTTP-válasz megszakítja a futást. A legnagyobb mintaköz a `maxGapSeconds` értéke. A fázisokat, az előírt időtartamot, a hideg kódolások meglétét és a darabszámokat is ellenőrizzük. A részleges fájl és a nem nulla kilépés
  nem értékelhető sikeres futásként. A stderr számláló adatdarabokat számol, azok tartalmát
  nem menti el. Ez nem hibaarány. A képfeldolgozást a cache-fejléccel együtt kell értékelni.

## Üresjárat az adminellenőrzés után

Két ismétlés, új példányok, egy-egy 200-as adminválasz és utána 900 s forgalom nélkül. A CPU oszlop a mért folyamat felhasználói és rendszerideje. Az első oszlopban a kapcsoló állapota szerepel. Az induló adminválasz a táblázat memóriamintáit megelőzte.

| Futás | RSS átlag / max / utolsó, MiB | Heap used átlag, MiB | External átlag, MiB | ArrayBuffer átlag, MiB | CPU, s | Mintázott idő, s | Cronok max. | Monitorjelek |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 · ki | 266,7 / 389,5 / 261,8 | 137,7 | 4,75 | 0,61 | 2,607 | 895,8 | 3 | 0 |
| 1 · be | 266,7 / 390,7 / 262,0 | 137,7 | 4,75 | 0,61 | 2,752 | 890,7 | 3 | 3 |
| 2 · ki | 261,9 / 388,9 / 253,3 | 138,0 | 4,77 | 0,64 | 1,874 | 895,8 | 3 | 0 |
| 2 · be | 260,1 / 388,1 / 252,1 | 137,9 | 4,77 | 0,64 | 1,892 | 895,8 | 3 | 3 |

A különbség az indulás utáni bemelegedéstől, a GC időpontjától és a munkasorok fázisától is függ. A két ismétlésből nem adható megbízható éles költség a naplózásra.

Egy további, valódi Next-indításkor a strukturált napló első mintája 300 015 ms
után érkezett. A négy felső szintű mező a ts, level, msg és context volt.
Az esemény nevén kívül a context csak a hét előírt numerikus értéket tartalmazta.
A tesztkiszolgáló a SIGTERM jelre kilépett. A három regisztrált cron a
háttérfeladatok ütemezését igazolja. A sikeres végrehajtások száma ebből nem derül ki.

## Hosszú páros mérések

A és B egyenletes ritmusú ismétlés. C külön kontroll az adminellenőrzéssel és a percenkénti darabszámokkal. A párokon belül csak a 90 perces szakasz képkérései térnek el. A három párt ne vond össze egyetlen hatásértékké. Minden memóriaadat MiB.

### Teljes futás a mérő indításától

| Futás | Idő, s | RSS első / átlag / max. | Heap used átlag / max. | External átlag / max. | ArrayBuffer átlag / max. | CPU, s | 5 s-os minták / 300 s-os monitorjelek |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A · kontroll | 8 125,6 | 45,8 / 282,1 / 334,2 | 132,5 / 147,8 | 5,3 / 6,8 | 1,0 / 2,7 | 50,05 | 1625 / 27 |
| A · képek | 8 125,7 | 45,7 / 459,4 / 536,1 | 135,9 / 151,4 | 5,2 / 7,7 | 1,1 / 3,5 | 69,62 | 1625 / 27 |
| B · kontroll | 8 125,1 | 45,8 / 282,8 / 331,7 | 134,6 / 147,1 | 5,2 / 7,0 | 1,1 / 2,8 | 47,78 | 1625 / 27 |
| B · képek | 8 125,7 | 45,8 / 451,7 / 522,9 | 133,4 / 152,1 | 5,3 / 8,1 | 1,0 / 3,8 | 64,14 | 1625 / 27 |
| C · kontroll | 8 127,4 | 45,8 / 318,3 / 419,6 | 148,7 / 201,9 | 5,6 / 8,7 | 1,5 / 4,6 | 42,13 | 1625 / 27 |
| C · képek | 8 126,8 | 45,7 / 523,6 / 664,4 | 150,5 / 205,8 | 6,0 / 12,0 | 1,8 / 7,7 | 55,61 | 1625 / 27 |

### Hideg indulás, normál forgalom és közös bemelegítés

| Futás | Üresjárat RSS utolsó | Normál p50 / p95 / p99, ms | Hideg p50 / p95 / p99, ms | Meleg p50 / p95 / p99, ms | Kódolás hideg / meleg |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · kontroll | 206,4 | 108,53 / 1 845,96 / 1 845,96 | 96,50 / 165,25 / 165,25 | 5,34 / 7,45 / 7,45 | 8 / 0 |
| A · képek | 208,0 | 125,71 / 1 841,01 / 1 841,01 | 77,68 / 159,97 / 159,97 | 5,16 / 8,15 / 8,15 | 8 / 0 |
| B · kontroll | 206,9 | 100,58 / 1 338,38 / 1 338,38 | 99,96 / 153,81 / 153,81 | 4,98 / 18,81 / 18,81 | 8 / 0 |
| B · képek | 206,2 | 100,94 / 1 872,50 / 1 872,50 | 98,83 / 163,84 / 163,84 | 7,59 / 14,23 / 14,23 | 8 / 0 |
| C · kontroll | 261,0 | 72,08 / 483,74 / 483,74 | 96,88 / 135,73 / 135,73 | 5,39 / 9,61 / 9,61 | 8 / 0 |
| C · képek | 262,1 | 73,07 / 357,66 / 357,66 | 87,24 / 104,70 / 104,70 | 4,36 / 11,44 / 11,44 | 8 / 0 |

A normál szakaszban hat, a hideg és meleg szakaszban nyolc-nyolc válasz szerepel. Ilyen kis elemszámnál a p95 és a p99 is a maximum lehet. Mindegyik példányon nyolc MISS után nyolc HIT következett.

### A 90 perces szakasz

| Futás | RSS átlag / max. | Heap used átlag / max. | External átlag / max. | ArrayBuffer átlag / max. | CPU, s | CPU, átlagos mag | Válasz, MB | 5xx / összes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A · kontroll | 298,3 / 334,2 | 138,1 / 147,8 | 5,4 / 6,6 | 1,3 / 2,5 | 42,96 | 0,00796 | 20,755 | 0 / 303 |
| A · képek | 495,9 / 536,1 | 138,0 / 148,6 | 5,3 / 7,7 | 1,2 / 3,5 | 62,98 | 0,01167 | 35,739 | 0 / 830 |
| B · kontroll | 298,4 / 331,7 | 137,9 / 147,1 | 5,4 / 7,0 | 1,2 / 2,8 | 41,34 | 0,00766 | 20,755 | 0 / 303 |
| B · képek | 488,0 / 522,9 | 138,6 / 152,1 | 5,4 / 8,1 | 1,3 / 3,8 | 57,41 | 0,01064 | 35,739 | 0 / 830 |
| C · kontroll | 322,2 / 419,6 | 149,6 / 201,9 | 5,6 / 8,7 | 1,4 / 4,6 | 32,32 | 0,00599 | 20,755 | 0 / 303 |
| C · képek | 557,3 / 664,4 | 152,3 / 205,8 | 6,1 / 12,0 | 1,9 / 7,7 | 46,88 | 0,00869 | 35,739 | 0 / 830 |

| Futás | Minden HTTP p50 / p95 / p99, ms | Csak lapok p50 / p95 / p99, ms | Csak kép p50 / p95 / p99, ms |
| --- | ---: | ---: | ---: |
| A · kontroll | 94,90 / 211,98 / 297,89 | 94,90 / 211,98 / 297,89 | – |
| A · képek | 11,80 / 205,55 / 298,13 | 97,46 / 214,01 / 268,10 | 6,00 / 169,59 / 314,51 |
| B · kontroll | 85,54 / 185,25 / 265,28 | 85,54 / 185,25 / 265,28 | – |
| B · képek | 17,85 / 197,69 / 312,07 | 97,27 / 221,92 / 289,65 | 7,55 / 170,56 / 332,81 |
| C · kontroll | 59,89 / 139,12 / 171,38 | 59,89 / 139,12 / 171,38 | – |
| C · képek | 14,87 / 149,33 / 275,07 | 66,85 / 133,79 / 166,73 | 6,83 / 171,60 / 366,25 |

| Futás | HIT / MISS | HIT, % | Kódolás | Kódolási idő p50 / p95 / p99, ms | Összes kódolási idő, s | Kép, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A · képek | 471 / 56 | 89,37 | 56 | 153,98 / 441,67 / 576,42 | 10,186 | 14,984 |
| B · képek | 471 / 56 | 89,37 | 56 | 153,48 / 445,35 / 567,00 | 10,009 | 14,984 |
| C · képek | 471 / 56 | 89,37 | 56 | 154,20 / 380,51 / 391,21 | 9,152 | 14,984 |

A képek és oldalak összekevert p95 értéke a sok gyors találattól is javulhat. A vásárlói hatás megítéléséhez külön az oldalak oszlopát kell használni.

### 30 perces nyugalom és a teljes futás végállapota

| Futás | RSS első / utolsó | Heap used első / utolsó | Nagy GC utáni min. | External első / utolsó | ArrayBuffer első / utolsó | libvips első / utolsó | CPU, s | Pool max. / várakozó max. a teljes futásban |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A · kontroll | 296,5 / 263,4 | 130,9 / 131,7 | – | 5,4 / 5,4 | 0,6 / 0,6 | 43,0 / 43,0 | 0,336 | 9 / 0 |
| A · képek | 502,8 / 472,3 | 147,1 / 144,2 | – | 5,4 / 5,4 | 1,3 / 1,1 | 39,0 / 39,0 | 0,403 | 9 / 0 |
| B · kontroll | 299,2 / 266,2 | 141,3 / 142,0 | – | 5,3 / 5,3 | 1,2 / 1,2 | 43,0 / 43,0 | 0,381 | 9 / 0 |
| B · képek | 489,4 / 458,5 | 144,4 / 131,7 | 131,0 | 5,7 / 5,7 | 1,5 / 0,6 | 39,0 / 39,0 | 0,420 | 9 / 0 |
| C · kontroll | 354,0 / 328,0 | 149,0 / 154,9 | – | 5,8 / 6,8 | 1,6 / 2,7 | 43,0 / 43,0 | 1,246 | 9 / 0 |
| C · képek | 575,4 / 552,6 | 150,0 / 155,6 | – | 5,7 / 6,8 | 1,6 / 2,6 | 39,0 / 39,0 | 1,356 | 9 / 0 |

A hiányzó GC-adat azt jelenti, hogy a szakaszban nem érkezett ilyen megfigyelés. Az öt másodpercenkénti állapotból nem látszik minden rövid várakozás, munkasor vagy átmeneti puffer. A CPU-t a gyermekfolyamatban mértük, a külön PostgreSQL és a terhelőprogram nélkül. A helyi folyamatméréshez nem tartozik Railway-számlázási adat.

### A képes és a kontrollpéldány különbsége

Minden oszlopban a képes példány értékéből vontuk le a kontrollét.
A páronkénti terhelés előtti eltérés a közös bemelegítés utolsó RSS-mintája.
Az utolsó öt perc átlaga kevésbé érzékeny a mintavétel időpontjára, mint az
utolsó egyedi érték. Az utolsó oszlopok a 90 perces szakaszra vonatkoznak.

| Pár | RSS előtte, MiB | RSS a terhelés átlagában, MiB | RSS az utolsó 5 percben, MiB | Heap used az utolsó 5 percben, MiB | CPU, s | Oldalak p95, ms | Választest, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | +44,5 | +197,6 | +208,7 | +13,0 | +20,02 | +2,03 | +14,984 |
| B | +0,1 | +189,6 | +192,4 | -10,3 | +16,07 | +36,67 | +14,984 |
| C | +1,4 | +235,1 | +221,2 | +0,4 | +14,56 | -5,33 | +14,984 |

### A nagy szemétgyűjtést követő legalacsonyabb megfigyelt heap

Félóránként a legkisebb megfigyelt heap MiB-ban és a megfigyelések darabszáma zárójelben.
Az utolsó félóra a nyugalom. A megfigyelő már a GC-esemény után kapja meg a vezérlést.
A vonás azt jelzi, hogy nincs értékelhető esemény, így az adott időablakhoz nem rendelhető alsó szint.
A kísérlet nem kényszerített ki GC-t.

| Futás | 0–30 perc | 30–60 perc | 60–90 perc | 90–120 perc |
| --- | ---: | ---: | ---: | ---: |
| A · kontroll | 128,1 (29) | 129,6 (27) | 130,2 (25) | – |
| A · képek | 127,0 (42) | 129,7 (38) | 130,6 (40) | – |
| B · kontroll | 126,7 (32) | 129,9 (26) | 130,2 (21) | – |
| B · képek | 127,3 (33) | 129,9 (26) | 130,9 (22) | 131,0 (1) |
| C · kontroll | 135,8 (12) | 138,9 (20) | 140,7 (5) | – |
| C · képek | 135,6 (11) | 139,5 (15) | 140,8 (8) | – |

### A 100 ms-os küszöb és a feldolgozás

A mért idő itt a helyi kliens teljes válaszideje a törzs átvételével együtt.
A Railway szerveroldali idő más mennyiség. A helyi sorban minden MISS ablakába
egy sikeres Sharp-hívás vége esett, a HIT ablakokba egy sem. Ezt az egyenként
indított képek időbélyegeiből is ellenőriztük, 10 ms illesztési tűréssel.
Az eredmény az adott kulcsokra és képkészletre vonatkozik.

| Futás | HIT ≤ 100 ms | HIT > 100 ms | MISS ≤ 100 ms | MISS > 100 ms |
| --- | ---: | ---: | ---: | ---: |
| A · képek | 471 | 0 | 11 | 45 |
| B · képek | 471 | 0 | 10 | 46 |
| C · képek | 470 | 1 | 11 | 45 |

### A mérés teljessége

A hat hosszú mérésben összesen 3 533 sikeres HTTP-válasz érkezett,
mindegyik az elvárt tartalomtípussal. A legnagyobb mérési mintaköz 5,071 s,
az ütemezett lap- vagy képkérés indításának legnagyobb abszolút eltérése 35,37 ms volt.
Páron belül a megfelelő lapválaszok mérete azonos. Azonos méretből nem következik, hogy a tartalom bájtra egyezik.
Minden példányon 27 naplóeseményt számoltunk. A legnagyobb eltérés az induláskori jelzéstől
számított ötperces ütemhez képest 0,065 s volt. A háttérfeladatok ütemezőiből
A és B alatt legfeljebb 0, C alatt 3
látszott az alapértelmezett Payload-bejegyzésen. A megfigyelt Payload-kulcsok maximuma
1, a mintákban a kapcsolatoké 9, a kapcsolatra várakozóké
0, a Sharp várakozási soráé 0. Két minta között rövid torlódás lehetséges.

### Eredmény és korlátok

**A képes példányok több memóriát tartottak meg.** A pihenő utolsó öt percének
RSS-átlaga az A párban 263,4 és 472,1 MiB, a B párban 266,2 és 458,6 MiB, a C
párban 329,1 és 550,3 MiB volt, kontroll és képes sorrendben. A B és C pár a
terhelés előtt legfeljebb 1,5 MiB eltéréssel indult. Az A párnál már a terhelés
előtti egyetlen mintában 44,5 MiB volt a különbség. A pihenő végén egyik
párban sem követte ezt hasonló nagyságú heap-, external- vagy ArrayBuffer-eltérés.
A libvips által követett terület a képes példányokon még kisebb is volt.
A nyugalom alatt öt folyamatban nem láttunk nagy GC-eseményt. A második
képes példányban egyet figyeltünk meg. Hosszabb időtávon fennálló
szivárgást ezekből a próbákból sem igazolni, sem kizárni nem lehet.

A képes példányokon a 90 perc alatt 471 találat és 56 új feldolgozás volt.
A 89,37%-os találati arányt a nyolc előmelegített és 56 további kulcs adta.
A három próba azonos képenkénti sorrendjéből az éles kódolások száma nem becsülhető.
Egyes új feldolgozások 100 ms-on belül befejeződtek. A C mintában egy találat
100 ms-nál tovább tartott. A képek nélkül futó kontrollokhoz képest
14,56–20,02 további folyamat-CPU-másodperc és 14 984 214 bájttal több választest
tartozott a képes példányokhoz. Az oldalak p95 értékének eltérése vegyes,
a B párban 36,67 ms romlás is látszott. Közös gép és kevés ismétlés mellett
ebből nem vezethető le éles válaszidő-változás.

Az első, megszakadt sorozat adatait nem használtuk fel. A hat új futtató
hibakód nélkül ért véget. A kiszolgáló standard hibakimenetén folyamatonként
egy adatdarabot észlelt a mérő, a tartalmát nem tárolta. Mind a hat helyi
adatbázis leállt. Az alkalmazás külön kilépési kódját a mérő nem rögzíti.
A három párban a diagnosztika végig azonos állapotban volt. A kísérlet a
többlet-képkérések hatását méri. A robotszabály önkéntes betartása,
a számlázott memória és a megtakarítás éles utómérést igényel.

## Kép- és videóleltár

A `9839996` forrás, a helyi production build `.next/images-manifest.json` fájlja, a telepített csomagok és a nyilvános minták alapján. A `public` alatt 36 WebP (3 452 002 B), 6 JPEG (634 882 B), 5 PNG (953 942 B), 14 SVG (69 941 B) és 4 MP4 (18 171 337 B) van. A fájlok jelenléte nem jelent letöltést. Az éles médiakötet és a ténylegesen kiválasztott CMS-fotók méretét nem vizsgáltuk.

### Melyik változat kerül a böngésző elé?

A `next.config.ts` kizárólag helyi forrásokat enged. A négy minta `/api/media/file/*`, `/media/**`, `/assets/**` és `/_next/static/media/**`. A build hozzáadja a saját statikus útvonalait, köztük a `/_next/static/immutable/media/**` mintát üres keresőrésszel. A `remotePatterns` üres. A védett kurzusképet a `MediaImage` és a Lexical közvetlenül, a munkamenettel kérik. A mögöttes `publicMediaReadAccess` az alkönyvtárba mutató nevet is visszautasítja. A megosztott optimalizálóban ezeket a korlátokat meg kell őrizni.

Next 16.4.6-ban a `deviceSizes` értékei 640, 750, 828, 1080, 1200, 1920, 2048 és 3840. Az `imageSizes` értékei 32, 48, 64, 96, 128, 256 és 384. Egyetlen minőség engedélyezett (75), az egyeztetett formátum WebP. Ha a kliens ezt nem jelzi, a WebP-forrásból JPEG is készülhet. Az animált kép kivétel lehet. Az alábbi darabszám a `getImageProps` által felajánlott szélességek száma. Egy böngésző általában egy jelöltet választ.

| Felület és komponens | Kiválasztott forrás | `sizes` | `srcset` |
| --- | --- | --- | --- |
| Kezdőlap, `PhotoFrieze` | Beépített kép vagy CMS md | `(min-width: 1200px) 320px, (min-width: 900px) 24vw, max(33vw, 13.8rem)` | 10, 256-tól |
| `HomeView` tartalék | md | `(max-width: 900px) 100vw, 544px` | 8, 640-től |
| `CourseShowcase` borító | md | `(max-width: 600px) 100vw, (max-width: 900px) 50vw, 33vw` | 10, 256-tól |
| `CourseShowcase` díszítő fotó | sm | `(min-width: 1280px) 400px, 33vw` | 10, 256-tól |
| `PostCard` és normál `ProductCard` | sm | `(max-width: 720px) 100vw, 352px` | 8, 640-től |
| Kiemelt `ProductCard` | md | `(max-width: 900px) 100vw, 520px` | 8 |
| `PostView`, széles `PageHero` | lg | `(max-width: 1120px) 100vw, 1120px` | 8 |
| Lexical cikk-kép | md | `(max-width: 720px) 100vw, 720px` | 8 |
| `PromoHero`, `CourseGalleryFigure` | lg | `100vw`, illetve `(max-width: 899px) 100vw, 60vw` | 8 és 9 |
| Széles kurzusgaléria | lg | `(min-width: 1120px) 1072px, calc(100vw - 48px)` | 15 |
| `PostAuthorBox`, `Accordion` ikon | xs, illetve sm | `72px`, illetve `48px` | 15 |
| `CourseCard`, `CourseList`, normál kurzusoldal videó nélküli borítója | sm, ennek hiányában az eredeti | Közvetlen `img` | 1 URL |

A `CourseShowcase` három statikus díszképe 800×533 WebP (29 778, 37 740 és 28 116 B). A hiányzó borító helyére 1600×2000 vagy 1600×2400 portré kerülhet (98 872, 96 246 és 123 408 B), közvetlenül, egyetlen méretben. A fejléc és lábléc azonos, 417×67-es SVG-t használ (11 475 B). A fejlécben 2/2,5/3 rem, a láblécben 2,625/3,5 rem magas. A Barion-jelzés saját SVG (17 080 B). A CSS-hullámok beágyazott SVG-maszkok. A `FreeSos` a háttérmező képét szándékosan kihagyja.

A megosztásnál a `src/lib/seo.ts` a szerkesztett megosztási kép, utána a fejléc- vagy borítókép og-változatát, ennek hiányában a kiválasztott kép eredetijét használja. Az alap `src/app/opengraph-image.tsx` a `founders-intro-white-1600.webp` (1600×1067, 66 806 B) forrásból felső kivágással, köztes JPEG q82 képpel és két helyi betűvel épül. A helyi build eredménye 1200×630 PNG, 608 718 B. A fájl a buildben elkészült, a forgalmából nem következik ismételt Sharp-futtatás.

### Kettős feldolgozás és valódi lemeztalálat

A `src/collections/Media.ts` legfeljebb 10 MiB-os feltöltést fogad a globális korláttal. A főfájl WebP q80. A Payload 3.90.2 `generateFileData` és `createImageSizes` az xs/sm/md/lg (320/640/1280/1920) és og (1200×630, cover) változatot párhuzamosan készíti. A nagyítás tiltott. A kisebb forrás miatt az md és lg akár azonos fájl is lehet. A változatokra nincs külön formátum-előírás. A memóriából, vágás nélkül beküldött JPEG és PNG tesztképek változatai az eredeti formátumban maradtak.

A `src/components/content/MediaImage.tsx` összeállítja a Payload-változatok listáját, de a Next `dist/shared/lib/get-img-props.js` eldobja a kapott `srcSet`-et. A kiválasztott egyetlen forrásból saját listát generál. A `dist/server/image-optimizer/transform.js` nem nagyít. Emiatt **egy 640 px széles sm forrás nyolc különböző kulcsa nyolc bájtra azonos képet eredményezett** mindhárom mintán. Ezek külön lekérése szükséges a nyolc kódoláshoz.

A helyi próba három friss Node-folyamatot használt, mindegyikben üres ideiglenes lemezcache-sel. Az alábbi fájlok helye `public/media`. A `Media.upload` beállításait és a `getFileHandler` fájlkiszolgálását használtuk, adatbázis és HTTP nélkül. Képenként nyolc közvetlen olvasás után a normál kártya mind a nyolc szélességét sorban, kétszer kértük. A `validateParams` ellenőrzése után az `ImageOptimizerCache.get` hiányakor futott a tényleges `imageOptimizerTransform` és a lemezre írás. A második körben képenként 8/8 találat, 0 új kódolás volt. A táblázatban a három futás p50 értékeinek mediánja szerepel ezredmásodpercben. Az időbe a közvetlen útnál a fájlkiszolgálás, a hideg útnál az olvasás, kódolás és mentés, a meleg útnál a gyorsítótároló olvasása tartozik.

| Mintafájl | Forrás px és B | Közvetlen sm, B | Next WebP q75, B | Közvetlen / hideg / meleg ms | Hideg folyamat-CPU ms/kép |
| --- | --- | --- | --- | --- | --- |
| `team/founders-intro-white-1600.webp` | 1600×1067, 66 806 | 640×427, 15 484 | 13 310 | 1,99 / 39,11 / 0,35 | 39,98 |
| `help-rail/help-otthoni-video.jpg` | 933×1400, 142 078 | 640×960, 70 570 | 33 430 | 1,53 / 72,18 / 0,53 | 72,81 |
| `press/mase.png` | 1431×396, 34 676 | 640×177, 22 807 | 15 386 | 0,94 / 31,98 / 0,26 | 31,79 |

Mindhárom közvetlen válasz több adatot küldene, a meleg Next-találat pedig gyorsabb volt. A globális kikapcsolás nem indokolt. Az azonos kimenetek összevonását külön, helyi próbában vizsgáltuk. Alkalmazás előtt ellenőrizendő a kártya élessége nagy pixelsűrűségnél, a forrásválasztás, az átlátszóság és a képfrissülés. A laborban közvetlenül meghívott belső függvények idejéből nem számítható éles megtakarítás.

A Next-kulcs a változatszámot, a forrás URL-jét, a szélességet, a minőséget és az egyeztetett MIME-típust tartalmazza. A `.next/cache/images` lemezterület alapkerete az első inicializáláskor elérhető szabad hely fele. Az LRU metaadatokat tart, az olvasáshoz és íráshoz átmeneti pufferek kellenek. A minimum TTL 14 400 s, a hosszabb forráslejárat érvényesül. Azonos URL-en fájlcsere után a régi változat bent maradhat. TTL-emeléshez azonos nevű csere után két böngészőben, hideg és meleg útvonalon is egyeznie kell az új tartalomnak. A fájlnév vagy verziózott forráscím változása legyen bizonyított.

### Kontroll a 640 px széles sm forrásokkal

**A vizsgált mintán 24 helyett 3 kódolással mind a 192 páros összevetésben bájtra azonos kimenetet kaptunk.** Ez a gyorsítótár kulcsának helyi szimulációja. Az alkalmazás és a képválasztás nem változott.

A három fenti nyilvános mintából külön folyamat állította elő a 640 px széles Payload-változatokat. Négy pár, A–B–B–A–A–B–B–A sorrendben, mindig új Node 24.20.0 folyamattal és üres Next 16.4.6 lemezcache-sel, Linuxon, csökkentett prioritással. Sharp 0.35.5, libvips 8.18.7, mért párhuzamosság 1. Képenként sorrendben 640, 750, 828, 1080, 1200, 1920, 2048 és 3840 px kérés, WebP q75. Ugyanezt a 24 műveletet megismételtük meleg tárral.

A normál A futás a Next eredeti kulcsát használta. A B futásban az eredeti paraméterek ellenőrzése után csak a méréssel igazoltan 640 px széles források 640-nél nagyobb kérései használták ugyanazon URL, formátum és minőség 640-es kulcsát. A 640-es kérés érkezett először. A találatokat az `ImageOptimizerCache.get`, a kódolásokat a sikeres `imageOptimizerTransform` hívások adták. Az időbe beleértendő a paraméterellenőrzés és a cache olvasása, hiánynál a Payload helyi fájlolvasása, a kódolás és a mentés is. A táblázat négy futás mediánját mutatja. A kérésidők percentiliseit futásonként a sorba rendezett 24 idő 12., 23. és 24. értékéből vettük.

| Kör | Találat | Kódolás | Folyamat-CPU, ms / 24 | Kódolások összideje, ms | p50 / p95 / p99, ms |
| --- | --- | --- | --- | --- | --- |
| A üres tárral indul | 0/24 | 24 | 1661,1 | 1614,6 | 63,70 / 151,95 / 178,18 |
| B üres tárral indul | 21/24 | 3 | 324,0 | 280,7 | 0,67 / 112,38 / 132,59 |
| A meleg | 24/24 | 0 | 12,1 | 0 | 0,47 / 1,04 / 1,54 |
| B meleg | 24/24 | 0 | 11,8 | 0 | 0,47 / 0,72 / 1,25 |

A mérés előtti RSS mediánja A/B sorrendben 130,1 / 129,0 MiB, a teljes folyamat Linux `maxRSS` csúcsainak mediánja 190,1 / 157,3 MiB volt (tartomány 190,0–212,0 / 156,5–158,5 MiB). Az első kör CPU-ideje ebben a mesterséges, minden szélességet végigkérő mintában 80,5%-kal csökkent. A lemezen 24 helyett 3 kulcs, 497 008 helyett 62 126 B képadat maradt. A kiadott képbájtok összege mindkét változatban körönként 497 008 B. Hálózati megtakarítás ebből nem következik.

A próba nem tartalmazott HTTP-t vagy adatbázist. A gépen más folyamatok futottak, a kis minta p99-e a legnagyobb érték. A meleg találatok ideje hasonló. A folyamatcsúcsból nem becsülhető a tartós Railway-memória. Külön változtatás előtt mérni kell a szélességek valódi megoszlását, a nagyobb kérés elsőként érkezését, az eltérő formátumokat, a CMS-képcsere frissülését és a nagy pixelsűrűségű kijelzőket. Az `sm` név önmagában nem igazolja a forrás méretét.

### Mi történik, ha a 3840-es képkérés érkezik először?

**Változatlan képek mellett mind a 312 páros összevetés bájtra azonos eredményt adott. Azonos nevű képcsere után az összevont kulcs régi képet is kiszolgálhat.** Ezért a vizsgált módosítást nem javasoljuk élesítésre.

A korábbi három helyi, 640 px széles Payload-minta szerepelt a próbában. Két pár futott A–B–B–A sorrendben, külön folyamatokban, üres lemeztárral, egy CPU-ra korlátozva és alacsony prioritással. A Node 24.20.0, Next 16.4.6, Sharp 0.35.5 és libvips 8.18.7 változatlan maradt. A Sharp képenkénti párhuzamossága 1 volt. Az offline mérő közvetlenül olvasta a helyi képfájlokat. Nem indított HTTP-kérést, alkalmazást vagy adatbázist.

A próba az eredeti paraméterek Next-ellenőrzése után az A ágban az eredeti kulcsot használta. A B ág csak a 640-nél nagyobb szélességet cserélte 640-re a kulcsban. Maga a kódolás mindig az első ténylegesen kért szélességgel futott. A sorrend képenként 3840, 2048, 1920, 1200, 1080, 828, 750, 640 px volt, 75-ös minőséggel. Minden méretnél váltottuk a két Accept fejlécet ugyanabban a tárban.

| Első kör, futásonként | A találat / kódolás | B találat / kódolás | Kiadott képadat mindkét ágban |
| --- | ---: | ---: | ---: |
| `image/webp` | 0 / 24 | 21 / 3 | 497 008 B |
| `image/jpeg,image/png` | 0 / 24 | 21 / 3 | 654 200 B |

A WebP-t nem kérő esetben a Next a WebP- és JPEG-forrást JPEG-ként, a PNG-t PNG-ként adta vissza. A két ágban a 48, illetve 6 kulcs alatt 1 151 208, illetve 143 901 B képadat maradt a lemezen. A kiadott bájtok összege azonos volt. A 96 fordított sorrendű, első körös WebP-kimenet mind megegyezett a korábbi növekvő sorrendű kontroll megfelelő képével.

Az ismétlés 48/48 találatot adott. Az `image/avif,image/webp` és a `*/*` fejléc együtt újabb 48/48 találatot eredményezett. Az első a WebP-, a második a JPEG/PNG-változatot kapta, a beállítások nem engedélyeztek AVIF-kódolást. A külön 384 px-es ellenpróba hat önálló, valóban 384 px széles képet hozott létre mindkét ágban. Ismétléskor mind a hat találat volt. A 641 px-es szélességet és a 80-as minőséget a Next külön-külön elutasította. A 312 összevetés két párban egyenként 48 első, 48 ismételt, 48 eltérő Accept fejlécű és 12 kis méretű eredményből állt.

#### Ellenpélda azonos néven cserélt képpel

Külön, üres tárban az első 3840-es kérés után csak a mérő memóriájában cseréltük le a forrás bájtjait. A két forrás ugyanazt a képet ábrázolta, mindkettő 640×427-es WebP volt. A második a korábbi labor ugyanerről a fotóról készített újrakódolása volt. A név változatlan maradt. A következő kérés 640 px-re szólt, még a 14 400 másodperces lejárat előtt.

| Első 640-es kérés | Kimenet | Méret | Az előző képhez képest eltérő RGB-pixelek |
| --- | --- | ---: | ---: |
| A, külön szélességkulcs | Friss kódolás | 12 976 B | 159 431 |
| B, közös szélességkulcs | Korábbi találat | 13 310 B | 0 |

A már kért 3840-es változat ismétlése mindkét ágban a régi képet adta. Az összevonás a korábban még nem kért 640-es szélességre is kiterjesztette ezt a hatást. Második ellenpróbaként eltérő oldalarányú csereképpel az A ág a friss 640×960-as, a B ág a régi 640×427-es változatot adta.

Ez szimulált forráscsere. A tényleges CMS-feltöltés névképzését és érvénytelenítését külön kell ellenőrizni. A továbblépéshez igazolni kell a tartalomváltozáshoz kötött verziózást vagy az összes érintett kulcs érvénytelenítését, az aktuális forrásméretet, a formátumok elkülönítését és a keskenyebb változatok megőrzését. A kísérletből nem számolható éles válaszidő, hálózati vagy Railway-megtakarítás.

### Képméretek és a kezdőlapi klip

Offline Chromium 159.0.8154.112 komponenspróba, a projekt CSS-ével, az `About`, `PhotoFrieze`, `ScrollScrub`, `PostCard` és `ProductCard` komponensekkel. A link helyén egyszerű hivatkozás, a kártyán szintetikus CMS-adat, a képoptimalizáló helyén helyi képválasz volt. A táblázat az elem CSS-méretét és a böngésző által kiválasztott `w` értéket mutatja. Ez nem teljes oldalas LCP-mérés.

| Nézet, pixelsűrűség | Látható ív képe / w | Blogkártya / w | Termékkártya / w | Poszter, MP4 |
| --- | --- | --- | --- | --- |
| 320×700, 2× | 77×331 / 640 | 270×152 / 640 | 270×152 / 640 | mobil, 0 |
| 390×844, 3× | 101×331 / 750 | 340×191 / 1200 | 340×191 / 1200 | mobil, 0 |
| 899×970, 1× | 265×331 / 384 | 542×305 / 640 | 414×233 / 640 | asztali, 0 |
| 900×800, 1× | 187×313 / 256 | 542×305 / 640 | 414×233 / 640 | asztali, 1 |
| 1440×900, 1×, csökkentett mozgás | 306×313 / 384 | 522×294 / 640 | 414×233 / 640 | asztali, 0 |
| 1440×900, 1×, szimulált adattakarékosság | 306×313 / 384 | 522×294 / 640 | 414×233 / 640 | asztali, 1 |

A négy beépített ív WebP-forrása a `public/media/team` mappában, sorrendben `founders-white-turtleneck-1600` (1600×2000, 168 934 B), `tablet-forearm-anatomy-1600` (1600×2400, 136 474 B), `goniometer-elbow-measure-1388` (1388×2082, 304 134 B) és `founders-working-laptop-1600` (1600×2400, 123 408 B).

**Elkerülhető kérés a statikus tartalék esetén.** Legfeljebb 899 px-en az első ív rejtett, mért mérete 0×0, de az azonnali betöltés mindhárom keskeny nézetben képigényt indított. A hozzájuk tartozó WebP q75 kimenet külön mérve 24 876, 30 822 és 11 658 B. Egy kizárólag memóriában fordított kontrollváltozatban az első statikus kép is `loading="lazy"` jelzést kapott. A három rejtett esetben 0 kérés, mindhárom látható esetben változatlan képválasztás volt. A működő kódot nem módosítottuk. Ellenőrizni kell, hogy a tényleges CMS-ben ez a hely üres-e, majd a teljes oldal betöltését, az LCP-t, a görgetéskori megjelenést és a Safari viselkedését. A CMS-fotó ága eleve eltér.

A `FilmHero` egyetlen jelenetet ad át a `src/components/scroll-scrub/scroll-scrub.tsx` komponensnek. A képernyőt kitöltő poszter elsőbbsége magas. A `public/media/film/one-hand-header-v1` H.264 klip 1920×1080, 2 791 366 B, a mobil klip 720×1280, 906 581 B. Mindkettő 145 képkocka, 6,042 s. WebP-borítóik 506 954 és 21 222 B. A mobil poszter álló helyzetben legfeljebb 860 px-ig választódik. Legfeljebb 899 px szélességnél vagy 480 px magasságnál, illetve induláskori csökkentett mozgás esetén nincs klipbetöltés. Így a mobil MP4 a jelenlegi feltételekkel normál nézetben nem választódik ki.

Asztalon az első üresjárati visszahívás után, ennek hiányában 1,5 s múlva, a jelenet 1,5 képernyőnyi környezetében indulhat a teljes fájl letöltése. A kliens `fetch → blob → objectURL` útvonalon dolgozik, a videóelem `preload="auto"` értéke már a helyi objektumra vonatkozik. A görgetés állítja a lejátszó idejét. Érintésre lehet rövid indítás és azonnali szünet. A minta nem kért Range-et és le-fel görgetéskor nem kért második MP4-et. Átméretezés, leszerelés vagy új látogatás után lehet újabb letöltés. A felszabadítás megszakítja a kérést és visszavonja az objektumcímet. Ez a memória a böngészőben él. Az adattakarékos módnak nincs külön ága.

A meglévő publikus Bunny `HeroVideo` némított, ismétlődő iframe-lejátszást használna, külön bélyegképpel. A `HERO_VIDEO_STREAM_ID` a forrásban üres. Az iframe önmagában nem biztosítja a jelenlegi képkockapontos görgetést. Átköltözés előtt külön publikus fájlpróba, CORS-, CSP-, Range-, gyorsítótár-, forgalmi díj- és vizuális ellenőrzés kell. A fizetős videók tokenes útvonala ettől független.

### Sharp, libvips és az allokátor

A build `.next/node_modules/sharp-*` hivatkozása ugyanarra a telepített Sharp 0.35.5 csomagra mutat, mint a Next szerver feloldása. A Payload-konfiguráció ESM-importja és a Next CommonJS-betöltése külön JavaScript-burkolókat adott, de a helyi közös folyamatban egyetlen natív modul és libvips 8.18.7 működött. Három kódolás után mindkét burkoló ugyanazt a 39 MiB pillanatnyi értéket és 54 MiB korábbi maximumot látta. Ez megosztott natív állapotot jelez. Külön folyamatok között nem feltételezhető megosztás.

A `sharp.cache()` helyi alapkerete 50 MiB, 20 fájl és 100 művelet. A natív modul a libvips által követett bájtokat 1 048 576-tal osztva egész MiB-ban adja vissza. A teljes RSS ennél több lehet. A `sharp.counters()` kiinduláskor 0/0 volt (várakozó/feldolgozás alatt). Mindezt csak a képet amúgy is feldolgozó laborfolyamatban olvastuk. A Next `getSharp` csak explicit logikai `imgOptOperationCache` esetén módosítja a tárat. A `null` alapbeállítás ezt kihagyja. Ha a párhuzamosság 1 fölötti, külön felülírás hiányában az első használatkor production módban felez, lefelé kerekítve, legalább 1-ig. Ez a képenkénti szálakra vonatkozik. A libuv munkasor alapból 4 szálon több képet is kezelhet, ezen más feladatokkal osztozik.

**Csak helyi folyamatkísérlet.** Linux x64, glibc 2.41, Node 24.20.0, csökkentett ütemezési prioritás, külön Node-folyamatok, futásonként az első ív 384/640/750 szélességen négyszer sorrendben, WebP q75, 12 közvetlen `imageOptimizerTransform` hívás, Next lemezcache nélkül. Mindegyik futás összesen 269 424 B eredményt adott. Mindkét sorpárban a sorrend A–B–B–A–A–B. Csak az allokátor beállítása tért el a páron belül. A második párnál mindkét oldalon egy szálra rögzítettük a libvips induló értékét. A `maxRSS` a Linux-folyamat kiolvasott csúcsa, a CPU-érték a 12 művelet folyamatidejének három futás közötti mediánja. A p50-tartomány a futásokon belüli mediánok szélsőértékeit mutatja.

| Helyi összevetés | Szál az első kép előtt → utána | Csúcs RSS, MiB | CPU ms / 12 | Kódolási p50, ms |
| --- | --- | --- | --- | --- |
| A alap | 1 → 1 | 172–175 | 1996 | 398–620 |
| B két glibc aréna | 9 → 4 | 140–157 | 1955 | 405–434 |
| A rögzített libvips | 1 → 1 | 170–173 | 1923 | 135–857 |
| B rögzített libvips és két aréna | 1 → 1 | 141–143 | 1772 | 119–582 |

A `MALLOC_ARENA_MAX` megadása a telepített Sharp `dist/utility.mjs` és `.cjs` szerint kikapcsolja a glibc-n jemalloc nélkül alkalmazott automatikus egyszálú korlátozást. Ezért a második pár fontos kontroll. A kisebb csúcs mérhető volt, de az idő erősen ingadozott az osztott gépen. Sem a tartós szervermemória, sem a vásárlói válaszidő javulását nem bizonyítja. Éles módosítás nem indokolt. Azonos, egyedüli terhelés mellett külön vizsgálandó a `VIPS_CONCURRENCY`, az `UV_THREADPOOL_SIZE`, a műveleti tár és az allokátor. Minden lépésnél ellenőrizni kell a tényleges párhuzamosságot, a fájlműveleteket és a p95-öt.

A telepített kódhoz a következő útmutatókat ellenőriztük. [Sharp teljesítmény](https://sharp.pixelplumbing.com/performance/), [Sharp műveleti tár és számlálók](https://sharp.pixelplumbing.com/api-utility/), [libvips szálvezérlés](https://www.libvips.org/API/current/func.concurrency_set.html). A Next helyi leírásai a `next/dist/docs/01-app/03-api-reference` könyvtárban az `image.md`, `public-folder.md` és `opengraph-image.md`.

### A glibc arénáinak hatása helyi Next szerverben

A két páros kiegészítő próba külön demóadatbázison és azonos production builden futott.
A folyamatok csökkentett ütemezési prioritást kaptak. A és B itt az allokátor két
beállítása. Mindkét ágban `VIPS_CONCURRENCY=1`, és minden képes mintán ellenőrzött
`sharp.concurrency() === 1`. Az egyetlen változó a glibc arénakorlátja.
A az alap, B a kizárólag helyi `MALLOC_ARENA_MAX=2`. Ez egy elkülönített kísérlet,
nem beállítási javaslat.

Az `/admin` után egy perc, majd a közös bemelegítés következett. A fő kísérlet
első 64 képkulcsát kértük azonos névleges ütemben (kb. 656 másodperc), 37 nyilvános
oldallal, majd 30 percig nem ment új kérés. Ez a rövidebb, külön vizsgálat nem része
a 90 perces eredménysornak. Két-két új folyamat, felcserélt indítási sorrend,
azonos mérő mindkét oldalon. A második párnál az anonim rezidens lapok mennyiségét
is feljegyeztük. Nincs kikényszerített GC vagy memóriafelszabadítás.

| Próba | Arénák | RSS a 64 kép előtt / végén / pihenő végén | Használt heap a pihenő végén | glibc arénákban kezelt / ebből szabad | Anonim lapok | libvips által követett | CPU a 64 kép és a lapok alatt, s | Képek p50 / p95 / p99, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 · A | 27 | 325,9 / 506,3 / 502,1 | 147,0 | 282,9 / 221,6 | – | 39 | 18,08 | 145,74 / 339,08 / 456,06 |
| 1 · B | 2 | 311,4 / 375,8 / 366,1 | 143,7 | 128,3 / 69,2 | – | 39 | 16,39 | 134,95 / 330,87 / 500,37 |
| 2 · A | 27 | 338,9 / 536,7 / 529,1 | 141,1 | 305,7 / 247,1 | 468,6 | 39 | 18,02 | 137,47 / 346,17 / 486,14 |
| 2 · B | 2 | 322,0 / 338,8 / 329,0 | 151,0 | 105,7 / 43,9 | 268,5 | 39 | 18,12 | 129,07 / 347,26 / 552,24 |

Minden memóriaérték MiB, a glibc-, anonim- és libvips-oszlopok a nyugalom végén
érvényesek. Mind a négy futásban 8 HIT és 56 MISS mellett 56 sikeres kódolás volt.
A mérő a [glibc malloc_info](https://man7.org/linux/man-pages/man3/malloc_info.3.html)
XML gyökérösszesítőjéből olvasta az arénák összesített `system current` értékét és
a szabad `total fast` és `total rest` méretét. Nem adta hozzá az arénánkénti ismétlést.
Ezek könyvelési adatok. Nem mindegyik lap rezidens, a kis szálspecifikus tárak és a
külön leképezések kezelése is eltér. A RAM, az anonymous és az arénaértékek nem adhatók össze.
A glibc [arénakorlátját](https://sourceware.org/glibc/manual/latest/html_node/Memory-Allocation-Tunables.html)
a helyi mérő állította a gyermekfolyamat indulása előtt. A megfigyelőmodul a privát
laborhoz tartozik, nem függősége a webshopnak.

**A helyi kísérletben az allokátor befolyásolta, mennyi memória maradt a folyamatban.** Azonos, egyszálú Sharp-beállítás mellett a 30 perces pihenő végén a két arénára korlátozott folyamat RSS-e az első párban 136,0 MiB-tal, a másodikban 200,0 MiB-tal volt kisebb. Az utolsó öt perc átlagában is 134,7 és 199,2 MiB volt a különbség. A glibc arénáiban szabadként nyilvántartott terület 152,4 és 203,2 MiB-tal volt kisebb. A második párban az anonim rezidens lapok mennyisége 200,1 MiB-tal csökkent. A libvips mind a négy futás végén 39 MiB-ot jelzett, a használt heap két páron belüli eltérése 10 MiB alatt maradt. Ez alátámasztja a felszabadított tár visszatartásának szerepét ebben a laborban. A fragmentáció mértéke, az éles memóriaemelkedés oka és a számlahatás nyitott kérdés.

**A válaszidő miatt éles átállás még nem indokolt.** A képek p99 ideje 456-ról 500 ms-ra, illetve 486-ról 552 ms-ra nőtt. A 64 képes mintában a p99 maga a maximum. A 37 oldal p95 ideje az első párban 196-ról 181 ms-ra csökkent, a másodikban 158-ról 192 ms-ra nőtt. A CPU-idő sem javult következetesen. Az arénakorlát önmagában megváltoztathatja a Sharp induló párhuzamosságát. Következő lépésként terheléstől elkülönített gépen, ellenőrzött szálbeállítással, több ismétlésben kellene mérni a vásárlói oldalak és a pénztár válaszidejét.

Mind a négy futásban megvolt a 656 másodperces terhelés és a teljes 1800 másodperces nyugalom. Az összesen 496 HTTP-válasz mindegyike 200 volt. A 64 képkulcshoz mindegyik példányon ugyanaz az 54 különböző WebP-tartalom tartozott. A tíz ismételt kimenet 524 226 bájt többletet jelentett a lemezen. Ennek elhagyása ugyanannyi kiszolgált kép mellett önmagában nem csökkentené a válaszforgalmat.

A natív próba négy mérési fájljában megvan a záró esemény. A helyi adatbázisok
leállása is ellenőrizhető. A vezérlő munkamenet megszakadása miatt a folyamatok
kilépési kódjáról nem maradt külön bizonylat. A mérő futásonként egy stderr-adatdarabot
észlelt, tartalmát nem tárolta.

## Helyi HTTP-fejlécek és adatelkülönítés

Production build, a CDN nélküli eredeti kiszolgáló, automatikus átirányítás nélkül.
A `privát` jelölés pontos értéke `private, no-cache, no-store, max-age=0, must-revalidate`.
Az `RSC` a `rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch`
rövidítése. A `szín` a `Sec-CH-Prefers-Color-Scheme`, a `töm.` az `Accept-Encoding`.
Ahol nincs ETag vagy Last-Modified, a válasz ezt a fejlécet nem tartalmazta.

| Tartalom | Státusz és típus | Cache-Control | ETag / Last-Modified | Vary | Accept-Ranges / Content-Range |
| --- | --- | --- | --- | --- | --- |
| Kilenc publikus lap, köztük a kezdőlap | 200 text/html | privát | nincs / nincs | RSC, töm. | nincs / nincs |
| Fiók és saját kurzusok vendégként | 307 text/html | privát | nincs / nincs | RSC, töm. | nincs / nincs |
| Kosár, pénztár, köszönőoldal, belépés, regisztráció, mindkét jelszóoldal | 200 text/html | privát | nincs / nincs | RSC, töm. | nincs / nincs |
| Statikus asztali és mobilposzter | 200 image/webp | public, max-age=0 | gyenge / van | szín | bytes / nincs |
| MP4 asztali és mobil, első 1024 B | 206 video/mp4 | public, max-age=0 | gyenge / van | szín | bytes / bytes 0-1023/2791366 és 0-1023/906581 |
| Buildelt, ujjlenyomatos JS | 200 application/javascript | public, max-age=31536000, immutable | gyenge / van | szín, töm. | bytes / nincs |
| Nyilvános CMS-média | 200 image/webp | nincs | nincs / nincs | szín, RSC | bytes / nincs |
| `/_next/image` asztali poszter, w=640 | 200 image/webp, MISS majd HIT | public, max-age=14400, must-revalidate | van / nincs | Accept | nincs / nincs |
| `/opengraph-image` | 200 image/png, HIT | public, max-age=0, must-revalidate | nincs / nincs | szín, RSC | nincs / nincs |
| Saját profil API | 200 application/json | nincs | nincs / nincs | szín, RSC, töm. | nincs / nincs |

A filmekhez és poszterekhez megvan a feltételes újraellenőrzés lehetősége.
Változtatáskor kötelező URL-cserét igazoló kiadási szabály híján nincs új immutable beállítás.
A `/rolunk` és `/szolgaltatasok` a puszta seedben hiányzott (404). Két szintetikus,
publikált CMS-lappal mindkettő 200 lett. Ez helyi állapot.
A publikus képoptimalizáló a védett kurzusfájl és az idegen képforrás próbáját is 400-zal utasította el.

A két fiók felváltva (tulajdonos, vásárló, vásárló, tulajdonos) csak a saját e-mail-címét
kapta vissza. A fiók, kurzusaim, pénztár, admin és egy kurzus HTML-jében nem találtuk a másik
tesztcímet. Az admin tulajdonosként 200, vásárlóként 307 volt. A bejelentkezett felhasználó
saját profilját visszaadó API válaszában sem volt explicit Cache-Control, Set-Cookie vagy Vary: Cookie.
A [Railway CDN](https://docs.railway.com/networking/cdn) a kérési sütit önmagában nem
tekinti kizáró feltételnek. A [statikus típusok listáján](https://docs.railway.com/networking/cdn.md)
az `application/json` nem szerepel. Nincs bizonyíték az adott válasz közös tárolására. Külön ellenőrizendő a tényleges peremkiszolgálás. Személyes válaszoknál
érdemes önálló változtatásban kifejezett `private, no-store` védelmet vizsgálni.

A demóoldal publikált címének változása már a következő olvasásban látszott.
A CMS egy azonos néven újratöltött WebP-képnél másik sm URL-t adott. A közvetlen és
az optimalizált tartalom is változott, mindkét új kulcs MISS volt. Változatlan URL
mellett a frissülés nem bizonyított, ezért a TTL maradt. Nem vezettünk be megosztott
választárat vagy ár- és jogosultsági gyorsítótárat.
### Helyi üzleti regresszió böngészővel

A diagnosztikai ág production buildje kikapcsolt monitorral és workerekkel futott, a leállított helyi PostgreSQL-minta külön másolatán. A Playwright Chromium 159.0.8154.112 böngészőt használt, új profillal 1440 × 900-as asztali és 390 × 844-es, háromszoros pixelsűrűségű, érintést emuláló mobilnézetben. A két nézetben ugyanazt a szintetikus fiókot használtuk vásárlás nélkül, előtte külön vendégmenettel. A demókurzushoz a helyi tulajdonos jogosultságaival tesztvideó-azonosító került, tényleges felvétel nélkül. Csak a helyi szerver volt elérhető. A hálózati korlát és a böngésző szűrője mellett külön tiltás védte a fizetésindítást. A Payload telemetriáját a tesztkörnyezet a hálózati kérés előtt leállította.

| Ellenőrzés | Helyi eredmény |
| --- | --- |
| Regisztráció és belépés a felületen | Asztali regisztráció 201, mindkét belépés 200. A saját munkamenethez a várt customer szerepkör tartozott. |
| Kurzuslista és termékoldal | A kártya a megfelelő kurzusra vitt. A vásárlási gomb közvetlenül a pénztárat nyitotta meg. A listán, a kurzusoldalon és a pénztárban az ár 19 990 Ft. |
| Külön kosárútvonal | A `/kosar?termek=<id>` megnyitása hozzáadta a tételt. Újratöltés után egy tétel maradt, a sima `/kosar` is mutatta. Törlés után üres kosár, új hozzáadás és továbblépés után helyes termék és végösszeg. |
| Pénztár | Két nézet × két látogatói állapot × két belépési út. A vendégmezők csak vendégként jelentek meg. A számlázási mezők kitölthetők, az adószám a céges választáskor kötelezőre, visszaváltáskor opcionálisra váltott. A feltételek elfogadása üres maradt, a fizetőgomb látható volt. A vizsgált kurzus-, kosár- és pénztárnézetekben 0 px vízszintes túlnyúlást mértünk. |
| Lejátszás | A `/api/stream-token` mindkét nézetben vendégként 401, belépve vásárlás nélkül 403. Mind a négy válasz `no-store`, csak hibamezővel. A nyilvános termékadatok tartalmazták a tesztlecke címét, a védett azonosító rejtve maradt. A jogosulatlan fiók a lejátszó helyett elutasító képernyőt kapott, beágyazott lejátszó és azonosító nélkül, `private, no-store` védelemmel. |

A végső futásban a helyi Turnstile-beállítást olvasó szerverakció nyolcszor indult. A böngészőben nem volt külső kérés, fizetésindítás, kezeletlen JavaScript-hiba vagy 5xx válasz. A rendeléstábla a próba előtt és után is üres volt. A próba a fizetőgomb megnyomása előtt véget ért. A szolgáltatói fizetés, számlázás, levelezés, a külső Turnstile-ellenőrzés és a jogosult Bunny-lejátszás működése ebből a próbából nem ítélhető meg.
