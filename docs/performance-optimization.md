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

| Futás | RSS átlag / max / utolsó, MiB | Heap used átlag, MiB | External átlag, MiB | ArrayBuffer átlag, MiB | CPU, s | Mintázott idő, s | Cronok max. | Esemény |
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
