# Kineticare – memóriaaudit

**2027. január 1. · alapverzió `98399961` · kizárólag helyi beavatkozás**

## Megállapítások és döntés

Az újraindítás utáni alacsonyabb szint és a napokkal későbbi magasabb érték között több,
egymástól külön mérhető hatás van. Az éles emelkedés gyökérokát nem sikerült egyetlen komponensre
visszavezetni. A hosszú élettartamú Node-objektumok és a natív foglalások szétválasztásához
a konténermetrika önmagában kevés. Nem változtatunk limiten, allokátoron, képkonfiguráción,
ütemezésen vagy megosztott gyorsítótáron.

| Bizonyíték | Mit lehet állítani? | Hol a határ? |
| --- | --- | --- |
| Történeti, teljes UTC-ablakok | A számlázott decemberi átlag nagyobb volt a novemberinél. Egy képforgalmi csúcsot a CPU visszaesése és órákig magasabb memória követett. | Azonos futási korú másik verzión hasonló memória volt egyidejű célzott képkérések nélkül is. Korábbi kérések és más oldalak is számítanak. A privát üzemeltetési kimutatás tartalmazza a tételes alapmérést. |
| Helyi production build | A kérés nélküli Node-indításnál még nem élt Payload-példány. A publikus mintánál már igen. A Railway által használt `/admin` első hívása után három regisztrált cront láttunk. | A helyi demó tartalma és az üres rendelési sor nem azonos a webshoppal. A példánykulcsok száma nem inicializációs hívásszámláló. |
| Hideg és meleg kép | A saját kódolóhívás és a cache-fejléc külön mérhető. Azonos 640 px-es forrásból több kérési kulcs képezhet azonos kimenetet. | Az eltérő méretkérések száma és a 100 ms-nál lassabb kérések száma sem mondja meg a kódolások számát. |
| Kizárható értelmezések | A böngészőben élő videó-Blob nem Node-heap. A buildben előállított alap OG-kép találata nem generál képet minden lekéréskor. | A hoszt fájlgyorsítótára, az átadás és az alkalmazás indulási költsége fennmaradhat. Az OOM-szövegtalálat hiánya nem zárja ki a memóriahibát. |

**Mit mutatott az allokátorpróba?** A 64 képes helyi kísérletben azonos szálbeállítás
mellett a két arénára korlátozott glibc a 30 perces pihenő végén 136,0 és 200,0 MiB-tal
kisebb RSS-t hagyott. Az arénákban szabadként nyilvántartott terület különbsége
152,4 és 203,2 MiB volt. A használt heap eltérése mindkét párban 10 MiB alatt maradt.
Ez a laborban igazolja, hogy az allokátor befolyásolja a tartós memóriaigényt.
A képek p99 ideje mindkét kísérletben nőtt. Nem indokolt éles beállítást változtatni.
A részleteket a [mérési jegyzőkönyv](performance-optimization.md) tartalmazza.

### Milyen minta különítené el az okokat?

- **Bemelegedés.** A szervermodulok, V8-kód, Payload-konfiguráció, kapcsolatkészlet és a bejárással betöltődő útvonalak lépcsőzetes emelkedést okozhatnak. Azonos útvonalakat ismételve ellenőrizd a platót, az indítások óta eltelt időt és az első adminellenőrzést.
- **Megmaradó JavaScript-objektumok.** Azonos ismétlések és azonos hosszúságú pihenők után is emelkedő, természetes nagy GC utáni minimum indokol további vizsgálatot. Az ötperces minimum csak közelítés. A labor `afterMajor` eseménye is aszinkron. Éles heap dump, kényszerített GC és időzített újraindítás nincs.
- **Pufferek és natív memória.** Az `external` V8-hoz kötött külső foglalásokat is számlál, az `arrayBuffers` a Buffer hátterét is tartalmazhatja, és az external része. A libvips munkaterületeinek egy része egyikben sem látszik. Stabil heap és csökkenő external mellett fennmaradó RSS esetén mérendő a natív tár, a megtartott arénák és a fragmentáció. Ezeket nem kapjuk meg a mezők kivonásával sem.
- **Konténer.** A folyamat rezidens lapjai, a konténerben esetleg futó további folyamatok és a rendszer által elszámolt fájllapok eltérő mérési kört adnak. A számlázáshoz a `railway.memory.byte_seconds` időintegrálja, rövid összehasonlításhoz a `railway.memory.usage` szükséges. A Node RSS nem váltható át közvetlenül költségre.

Források a [Node 24 memóriamérője](https://nodejs.org/docs/latest-v24.x/api/process.html#processmemoryusage),
a [V8 heapstatisztika](https://nodejs.org/docs/latest-v24.x/api/v8.html#v8getheapstatistics)
és a [Sharp Linux-megjegyzései](https://sharp.pixelplumbing.com/install/#linux-memory-allocator).

## A diagnosztika határai

A vizsgált összeállítás Node.js 24.20.0, npm 11.19.0, Next.js 16.4.6 App Router,
React 19.3.0, Payload 3.90.2, Sharp 0.35.5 és libvips 8.18.7. A helyi PostgreSQL
18.7. A `railway.json` Railpack 0.38.0-t, egy replikát és 60 másodperces leállási
ablakot ír elő. A migráció és a Next indítása külön Node-életciklus.
A `src/middleware.ts` aktív, az optimalizáló, a buildfájlok, a favicon, a robots
és az oldaltérkép kimaradnak az illesztésből. A film útvonala bekerül.
A Next 16 új elnevezése nem indokol hatókörváltozást.

1. Az `.env.example` csak üres `ENABLE_MEMORY_MONITOR` mintakulcsot tartalmaz ehhez a funkcióhoz. Kizárólag a kisbetűs `true` indítja el. A változó szerveroldali, módosítása a következő szerverindításra vonatkozik. Éles használata külön döntés.
2. A `src/instrumentation.ts` `register` függvénye a meglévő indítási ellenőrzések után csak a Node-ágon, a production build fázisán kívül importál. A `src/lib/observability/memory-monitor.ts` főszálon a `process` megosztott szimbólumával védekezik a több bundle és újratöltés okozta duplikáció ellen. A timer `unref()` hívást kap. Nincs végpont, kérésenkénti munka, új leállítási figyelő vagy historikus tömb.
3. Az első esemény öt perc után jelenik meg, majd 300 másodpercenként várható. Blokkolt eseményhurok késleltetheti. A `src/lib/logger.ts` alapértelmezett production szintje info. Warn és error szinten nem várható minta. A `msg` és a `context.event` mező értéke `runtime_memory_snapshot`. A `context` további mezői `rssMiB`, `heapUsedMiB`, `heapTotalMiB`, `externalMiB`, `arrayBuffersMiB`, `heapSizeLimitMiB` és `uptimeSeconds`. Az osztó 1 048 576. A heaplimit V8-határ, az uptime a folyamat kora. **A mezőket ne add össze.**
4. Hibás mintát kihagyunk, a következő ütem próbálkozik. Indítási hibánál csak az állandó `runtime_memory_monitor_unavailable` üzenet megy ki. A mintába nem kerül kivétel, azonosító, környezeti érték, URL, kérés, címlista vagy titok. A logger nem indít riasztást az info sorokra. A monitor nem tölti be a Sharpot. A helyi mérő csak a már használt modul állapotát kérdezi le.
5. A `src/__tests__/memory-monitor.test.ts` a regisztrációt, a kikapcsolt állapotokat, az első időpontot, a buildet, az Edge-et, a pontos mezőket, az újratöltést, a leállást nem gátló viselkedést és a hibából visszatérést ellenőrzi. Az időzítő kezelését valódi Next-indítással is vizsgáltuk.

## Szerveroldali memória, CMS és háttérmunka

A vizsgált alapverzió `98399961`. A számok a kódban beállított korlátokat mutatják. A ténylegesen betöltött sorok, SQL-hívások, feldolgozott bájtok és az objektumok élettartama futás közben mérendő.

### Renderelés és gyorsítótárak

A `src/app/(frontend)/layout.tsx` a teljes ágon `force-dynamic` módot és `draftMode()`-ot használ. A nyilvános oldalak teljes HTML- és RSC-válaszát a Full Route Cache nem szolgálja ki közösen. A fejléc kérésfejlécekből hitelesít. A React `cache()` azonos paramétereknél az adott szerverrenderelésen belül használható például a metaadatok és az oldal közös lekérdezéséhez. Egy új kérés ismét eléri a Payload Local API-t.

- A `src/lib/menus.ts` `queryNavTree` hívása legfeljebb 200 sort olvas 1-es mélységben. A `src/lib/tudastar-lathatosag.ts` `queryTudastarLathato` hívása 0-s mélységben négy mezőt kér lapozás nélkül. Két külön `unstable_cache` bejegyzésük 60 másodperces újraérvényesítést és közös `menus` címkét használ. A menü- és termékmódosítások, törlések érvénytelenítik a címkét (`src/collections/Menus.ts`, `src/plugins/ecommerce.ts`). Előnézetben a Next.js kihagyhatja a Data Cache olvasását.
- A Next.js 16.4.6 `config-shared.js` és `incremental-cache/file-system-cache.js` alapján az alapértelmezett memóriakeret 50 MiB a becsült bejegyzésméretekre, mellette lemezes tárolás is van. A `next.config.ts` nem írja felül. Ez nem korlát a teljes RSS-re, a natív képfeldolgozásra vagy a saját modulváltozókra. A `src/lib/admin/posthog-web-stats.ts` 300 másodpercig újrahasznosítható összesítése külön kezelendő az adminoldal válaszától.
- A fejléc `getHeaderAuthState` és `getNavTree` hívása párhuzamos. A lábléc és az oldal közös `getContactEmail` függvénye a publikált kapcsolati oldal egyetlen `layout` mezőjét kéri 0-s mélységben, kérésen belüli deduplikációval. A `src/lib/newsletter/form.ts` és `src/lib/appointment/form.ts` űrlapazonosító-keresése ugyanakkor cím alapján egy teljes találatot kér explicit mezőszűrés és mélység nélkül. A Payload alapmélysége 2. Első elkülönített próbaként mérhető a 0-s mélységű, csak az azonosítót visszaadó változat.

### Útvonalankénti olvasások

A táblázat a `src/app/(frontend)` oldalainak és a `src/lib/cms.ts` függvényeinek fő olvasásait mutatja a közös elrendezésen felül. A mélység a Payload kapcsolt dokumentumainak feloldását szabályozza. A párhuzamos ágak száma nem adja meg az adatbázis-lekérdezések számát.

| Útvonal | Fő műveletek és ellenőrizendő költség |
| --- | --- |
| `/` | A `homePageOf(draft)` egy dokumentumot kér 1-es mélységben. A `HomePage` hat `Promise.all` ága együtt tarthatja az oldalt, akár 50 teljes terméket, 3 véleményt, 6 bejegyzést, 500 oldalazonosító szöveget (slug) és a kapcsolati címet. Rejtett Tudástárnál a bejegyzések és a slugok olvasása kimarad. |
| `/kurzusok` | A `listPublishedCourses` legfeljebb 100 listázható terméket kér 1-es mélységben, mezőszűrés nélkül. A kategóriaszűrés ezután történik. |
| `/kurzusok/[slug]` | A `getCourseView` és `getCourseByRouteParam` kérésen belül megosztható. A termék mélysége 2. A `buildCurriculum` csak beolvasás után szűkít. A fejléc és a `getCurrentUser` külön hívhatja a `payload.auth` függvényt. A `hasLiveAccess`, a szülőkurzus és legfeljebb 12 kapcsolódó kurzus további feltételes olvasás. |
| `/blog` | A `getPosts` legfeljebb 60 teljes bejegyzést kér 1-es mélységben. További tételek a kategóriák (100) és az oldalslugok (500). Üres listánál legfeljebb 50 termék is betöltődhet. |
| `/blog/[slug]` | A `postOf(slug, draft)` 2-es mélységű. A `hubraIranyit` céloldalt kereshet. A `getRelatedPosts` a feloldott kapcsolatokat vagy legfeljebb 3 további találatot használ. A `getFreeProduct` egy terméket kér 0-s mélységben. |
| `/rolunk`, `/szolgaltatasok` | A `[slug]/page.tsx` `pageOf` hívása 2-es mélységű a szerzői és lektori portrék miatt. A `hasLayout` ág legfeljebb 50 terméket és 3 véleményt is kérhet a blokkoktól függetlenül, látható Tudástárnál 6 bejegyzést és 500 slugot is. |
| `/kapcsolat` | A `contactPageOf(draft)` mélysége 2. A külön, mindig publikált `getContactEmail` olvasás előnézetben eltérő dokumentumot adhat. |
| `/szakembereknek` | Saját `pageOf(draft)` 2-es mélységgel, menüláthatóság és kapcsolati cím. A CMS-elrendezésben a megfelelő blokk indítja a `getAppointmentSectionContext` hívást. |

A két hitelesítési hely összevonása előtt azonos fejléceket, jogosultsági környezetet, hibakezelést és előnézeti viselkedést kell igazolni. A kurzuspróbában legyen külön vásárló és jogosultság nélküli felhasználó, admin-előnézet, szerkesztés, publikálás, `unlisted`, árváltás és a `promoStart` és `promoEnd` mindkét oldala. Közös válaszgyorsítótárból maradjon kizárva az `/admin`, `/api/*`, `/fiok`, `/kurzusaim`, `/kosar`, `/penztar`, `/fizetes/*`, `/belepes`, `/regisztracio`, `/elfelejtett-jelszo`, `/jelszo-visszaallitas` és minden személyes, előnézeti, jogosultsági, tokenes vagy pénzügyi adat. Az elkülönített fiókpróba hatókörét a mérési jegyzőkönyv részletezi.

### Nagy dokumentumok és tartós referenciák

- A dinamikus `src/app/sitemap.ts` akár 500 teljes oldalt kér 0-s mélységben. A `src/lib/llms-source.ts` `loadLlmsSource` párhuzamosan olvassa a publikált oldalakat és külön ugyanazon szűrésű slugjaikat (egyenként legfeljebb 500), továbbá akár 100 terméket, látható Tudástárnál 500 bejegyzést. Ellenőrizendő, hogy egyező sorrend, limit és hibakezelés mellett a slugok képzése elvégezhető-e a már betöltött dokumentumokból.
- A `src/app/.well-known/search/route.ts` `currentIndex` egy keresőindexet tart modulváltozóban. Az 5 perc a frissesség ideje. A régi index a következő sikeres, nem üres újraépítésig megmaradhat, építéskor az újjal együtt is élhet. A `pendingIndex` összevonja a párhuzamos építéseket, majd `finally` ágban törlődik. Külön mérendő az első keresés és a frissítés utáni heap alsó szintje.
- A Payload `getPayload` a `global._payload` térképben kulcsonként megosztja az inicializáló ígéretet és a példányt. A vizsgált hívások az alapértelmezett kulcsot használják. A `src/payload.config.ts` 12 közvetlen collection mellett bővítményeket tölt be. Az `onInit` kapcsolatfigyelőt, eseménytárat és indulási ellenőrzéseket állít be. A `src/lib/media-restore.ts` `ensureMediaFiles` az összes médiarekordot egyszerre kéri le (`pagination: false`, `depth: 0`), a fájlokat sorban ellenőrzi. Helyreállításkor Sharp is futhat. Az indulás többlete és a hosszú távú hatás külön mérendő.
- A `src/lib/security/rate-limit.ts` 20 000 kulcs körül tisztít beszúrás előtt, átmenetileg 20 001 kulcs is lehet. Az IP legfeljebb 64 karakter, a lejárati takarítás forgalomfüggő. A `src/lib/alert-throttle.ts` határa 5000. A `src/lib/alerts/sink.ts` a függő ígéreteket lezáráskor eltávolítja, a `suppressedByIdentity` kulcsainál figyelendő az új riasztásforrások száma. A `src/lib/barion/state.ts` 256 és a `payment-state-check.ts` 500 bejegyzés feletti takarítása lejárt elemeket szűr, ettől a friss elemek száma még nagyobb lehet.
- A `src/lib/indexnow.ts` 20 másodperces időzítője `unref()` hívást kap. A `src/instrumentation.ts` a meglévő indítási függvény hívásakor egyszeri SIGTERM-kezelőt regisztrál, leállásnál 250 ms-onként ellenőrzi a háttérmunkát legfeljebb 45 másodpercig. Az SMTP-kód eltávolítja a figyelőket és lezárja a kapcsolatot. A Barion-, Számlázz.hu- és Resend-kliens időkorlátja mellett is memóriába kerülhet a teljes választest. A kliensoldali lejátszó és követők böngészőmemóriája kívül esik ezen a vizsgálaton.

### Adatbázis és időzített munka

A `src/payload.config.ts` kapcsolatkészlete példányonként legfeljebb 20 kapcsolat. Az üresjárati határ 30 s, a csatlakozásé 10 s, a lekérdezésé 30 s, a nyitva hagyott inaktív tranzakcióé 60 s. A `src/lib/db-connection-budget.ts` `requiredConnections` kettős telepítési átfedéssel és tíz tartalékkal 50 kapcsolatot számol. A `checkConnectionBudget` induláskori kapacitást ellenőriz. Várakozási időről, tényleges foglaltságról és kapacitáshiányról ez nem ad mérést.

A `withSessionAdvisoryLock` (`src/lib/advisory-lock.ts`) külön kapcsolatot fog a zár megszerzése alatt is, alapból legfeljebb 30 másodpercig, 250 ms-os próbákkal. A művelet alatt tovább foglalja, akár szolgáltatói válaszra várva. A `finally` ág eltávolítja a figyelőt és visszaadja vagy megsemmisíti a kapcsolatot. A `src/lib/checkout/lock-slots.ts` két aktív helyre korlátoz, alapból 15 másodperces várakozással. A helyre várakozás még nem foglal adatbázis-kapcsolatot. A várakozók darabszámára nincs külön kemény korlát.

| Automatikus sor bekapcsolt háttérmunkánál | Ütem és beolvasás |
| --- | --- |
| `webhook-maintenance` | Percenként legfeljebb 25 feladat. A `webhook-retry` feladaton belül legfeljebb 25 jelölt soros feldolgozása külön korlát. |
| `order-maintenance` | Ötpercenként legfeljebb 3 párhuzamos feladat közösen az `invoice-issue`, `storno-issue`, `corrective-invoice-issue` típusokra. |
| `order-poll` | Ötpercenként 1 feladat. Függő rendelésekből 25-ös köteg és legfeljebb egy pótlap. Késői sikerhez akár 500 jelöltből legfeljebb 20 ellenőrzés, visszatérítéshez 100 jelöltből legfeljebb 5 ellenőrzés. |

A `src/jobs/index.ts` `buildJobsConfig`, `src/jobs/queues.ts` és `src/lib/order-poll/service.ts` alapján a sorok átfedhetik egymást. Az ötperces memóriaminta mindig azonos munkafázisra eshet vagy kimaradhatnak belőle a rövid csúcsok. Elkülönített próbán a feladatkezdetekkel együtt mérendő a `pool.totalCount`, `idleCount`, `waitingCount`, a kapcsolat megszerzésének és foglalásának ideje, a sorhossz, CPU és az RSS. Csak összesített értékek szükségesek. A forrásból sem szivárgás, sem a pool vagy az ütemezés csökkentésének biztonsága nem igazolható.

## Folytatás

A helyi eredmények, a kísérletek korlátai, a teljes képleltár és a megismétlés menete a
[mérési jegyzőkönyvben](performance-optimization.md) találhatók. A költségszámítás,
a jóváhagyási pontok és a visszaállítás a [Railway-tervben](railway-koltsegoptimalizalas.md)
szerepelnek. A robotszabály külön változtatás. A monitor funkciója attól független.
