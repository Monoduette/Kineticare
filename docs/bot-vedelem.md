# Célzott médiakorlátozás a Meta-WebIndexer számára

A `src/app/robots.ts` egyetlen új csoportot ad a Next.js által előállított
`/robots.txt` fájlhoz. A változás önkéntes bejárási szabály. A HTTP-kiszolgálás,
a hozzáférés-ellenőrzés, a CMS, a fizetés és a videólejátszó változatlan.

## Milyen útvonalakat kérünk kihagyni a bejárásból?

| Útvonal                                                                                   | meta-webindexer | Többi jelenlegi csoport és `*` |
| ----------------------------------------------------------------------------------------- | --------------- | ------------------------------ |
| `/_next/image` a méret- és minőségparaméterekkel együtt                                   | Tiltott         | Engedett                       |
| `/media/film/` alatt az MP4-ek és a borítók, mobilon is                                   | Tiltott         | Engedett                       |
| `/`, nyilvános kurzusok, Tudástár, céloldalak, `/sitemap.xml`                             | Engedett        | Engedett                       |
| `/opengraph-image`, `/api/media/file/`, más nyilvános statikus képek                      | Engedett        | Engedett                       |
| Admin, fiók, pénztár, fizetési állapot, lejátszó, védett fájlok és a többi eredeti tiltás | Tiltott         | Tiltott                        |

A [Meta hivatalos leírása](https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers)
(ellenőrizve 2027. január 1-jén) a Meta AI keresőrobotjához a
`meta-webindexer/1.1` azonosítót mutatja, és dokumentálja a robots.txt használatát.
A megosztások címét, leírását és képét a `facebookexternalhit` kéri le.
A `meta-externalagent`, a `meta-externalfetcher` és a `meta-externalads` is külön kliens.
A szabály egyikükre sem terjed ki. A User-Agent szabadon megadható.
A naplóban szereplő azonosító alapján sem a tulajdonos, sem a szabálykövetés nem igazolható.

Az [RFC 9309, 2.2.1–2.2.2](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.2.1)
szerint a robot a neki megfelelő csoportot választja. A `*` csak ennek hiányában lép életbe.
Ezért az új csoport is az `ALLOWED_PATHS` és `DISALLOWED_PATHS` listákat használja,
és a tiltólistához fűzi a két előtagot. A hosszabb `/api/media/file/` engedély
megelőzi a rövidebb `/api/` tiltást. A `/_next/image` előtag esetleges jövőbeli,
azonos kezdetű útvonalakra is illik. A szabály a teljes `/media/film/` könyvtárat érinti.
Az indexelés további feltételei, így a Tudástár kapcsolója, az `unlisted`, a
`noindex` és a `NEXT_PUBLIC_ALLOW_INDEXING` beállítás hatása megmarad.

## Ellenőrzés és külön mérés

1. Helyben futtassátok az alábbi teszteket. A célzott próba a rögzített Next.js
   verzió `resolveRobots` függvényével kiírt szöveget ellenőrzi. Az egyszerű
   előtagok között a leghosszabb egyezést vizsgálja. A többi teszt az
   oldaltérképet, az Open Graph mezőket és a Tudástár állapotait is lefedi.

   ```sh
   npm run test -- src/__tests__/seo-structured-data.test.ts src/__tests__/seo-metadata-teljes.test.ts src/__tests__/sitemap-noindex-manifest.test.ts src/__tests__/tudastar-sitemap.test.ts
   ```

2. Az elkülönített production buildben ellenőrizzétek a generált `/robots.txt` tartalmát,
   az abszolút sitemap-címet és a megosztási képeket. A [Next.js](https://nextjs.org/docs/app/api-reference/file-conventions/metadata/robots)
   ezt az útvonalat alapból gyorsítótárazza. A robotnak ugyanazt a szöveget kell kapnia,
   mint a normál böngészőnek. A [Meta útmutatója](https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers)
   alapján az Open Graph mezők férjenek bele a HTML első 1 MB-jába.
3. Csak tulajdonosi jóváhagyással, a memóriamonitor alapmérése után, önálló
   kiadásban vezessétek be. Rögzítsétek a két példány indulását és az átfedést.
   A Meta akár 24 órára is eltárolhatja a robots.txt-t. A friss szabály
   elérhetőségétől számított első 24 órát kezeljétek külön, majd legalább
   hét teljes UTC-napot vessetek össze ugyanennyi korábbi nappal. A monitor,
   a képek, a CDN és a gyorsítótár-beállítások ezen az időszakon belül maradjanak azonosak.
4. A Railway szolgáltatásra szűrt `/_next/image` kéréseknél számítsátok ki a
   `meta-webindexer` napi átlagát. A csökkenés képlete pozitív bázisnál
   `100 × (1 − utána / előtte)` százalék. A cél legalább 70%. Külön hasonlítsátok
   össze a filmkéréseket, a továbbított bájtokat, a `facebookexternalhit` és a
   Googlebot forgalmát, a p95-öt, az 5xx arányt, a CPU-t és az azonos futási
   korú memóriaadatokat. Egy kérésből nem derül ki, történt-e képkódolás.
   A megosztási előnézetet és az indexelést jóváhagyott kiadáskor valós
   megjelenésen, illetve Search Console-adatokkal is ellenőrizni kell.
   A helyi próba önmagában nem igazolja a külső robotok viselkedését.

## Helyi eredmény

A 2027. január 1-jei elkülönített, Next.js 16.4.6-os production buildben a
robots.txt mérete a helyi domainnel 5327-ről 5727 bájtra nőtt. Az új csoportot
leválasztva a régi 15 csoport, a host és a sitemap bájtonként egyezett.
Négy azonosítóval (Meta-WebIndexer, facebookexternalhit, Googlebot-Image
és böngésző) ugyanaz a 200-as válasz érkezett. A generált oldaltérkép
11 helyi URL-t tartalmazott. Kilenc nyilvános mintalapon a megosztó kliens
az első 1 MB-ban megkapta az og:image mezőt. Az ezekből kiolvasott helyi
képcímek mind a 608 718 bájtos PNG-t adták vissza 200-as kóddal.
Az adatbázis demóadatokat tartalmazott, két további általános mintalappal.
Külső előnézeti szolgáltatást nem hívtunk. A robot követési aránya,
a valós előnézet és az éles megtakarítás továbbra is mérendő.

## Ha a változás kevésnek bizonyul

HTTP-szintű korlátozás csak külön jóváhagyással kerülhet be. Először a ténylegesen
kiszolgált robots.txt frissességét, a bot és az útvonal szerinti bontást, majd a
csúcsok idején az eredeti kiszolgáló terhelését vizsgáljátok. Fizetős szolgáltatás
bevezetését az azonosító gyakorisága önmagában nem indokolja.

| Lehetőség                                                                                                              | Előny                                                                                                  | Feltétel és korlát                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Railway CDN](https://docs.railway.com/networking/cdn) és [Edge Rules](https://docs.railway.com/networking/edge-rules) | A gyorsítótár találatkor tehermentesíti a kiszolgálót. Útvonal és fejléc szerint külön szabály adható. | A CDN szolgáltatásszinten hat. A süti nincs a cache-kulcsban. A statikus 4xx válasz nem biztosít időablakos korlátot. Ellenőrizni kell a képformátumokat, a Range támogatását, a CMS-frissítést és a személyes válaszok kizárását.                 |
| [Cloudflare WAF és rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/best-practices/)           | A proxynál korlátozhat az alkalmazás elérése előtt.                                                    | Ellenőrizni kell a tényleges útvonalat, a csomag képességeit és a 429 fejlécét. Az [egyedi válaszfejlécek](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/) között a Retry-After és a Cache-Control kézzel nem állítható be. |
| Next.js middleware vagy proxy                                                                                          | A két nyilvános útvonal külön illeszthető.                                                             | A repóban a `src/middleware.ts` működik. Jelenleg kizárja a `/_next/image` útvonalat, a `/media/film/` illeszkedik. A matcher általános bővítése más statikus kéréseket is terhelne.                                                               |
| `src/lib/security/rate-limit.ts`                                                                                       | A meglévő csúszóablak kiszámítja a következő próbáig szükséges várakozást.                             | A két médiaútvonalat jelenleg nem kezeli. A számláló folyamatonként él, újrainduláskor elvész. A beépített képoptimalizáló és a statikus fájlok előtt külön belépési pont kellene.                                                                 |

### Az esetleges HTTP-korlát feltételei

- Csak `GET` és `HEAD`, pontosan a `/_next/image` útvonalon és a `/media/film/`
  alatt. A különálló `meta-webindexer` azonosító kis- és nagybetűtől független
  egyezése is csak jelzés. A `meta`, `facebook` vagy `bot` részszövegek alkalmatlanok.
- Az IP-t a `src/lib/audit.ts` `resolveClientIp` függvénye oldja fel. A
  Cloudflare-fejléc külön bizalmi kapcsoló mellett él, egyébként az
  `X-Forwarded-For` jobb szélétől számolt 1–8. elem (alapból az utolsó),
  majd az `X-Real-IP` következik. A [Railway dokumentációja](https://docs.railway.com/networking/public-networking/specs-and-limits)
  az utóbbit nevezi meg. A valós proxyutat, a felülírt fejléceket és a
  közvetlen Railway-elérést ellenőrizni kell, mielőtt bármelyikre támaszkodnánk.
- Az IP-kulcs jelenleg legfeljebb 64 karakter. A számláló 20 000 kulcsra van
  beállítva. A kapacitásvágás beszúrás előtt történik, így átmenetileg eggyel
  több bejegyzés is lehet. A lejárat az utolsó kérés ideje plusz az ablak.
  A takarítás kérésre, legfeljebb percenként fut. Üresjáratban a lejárt
  elemek is maradhatnak. Új kulcsba ne kerüljön teljes URL, query vagy nyers UA.
- A tervezett 429 két kötelező fejléce a `Retry-After` másodpercekben
  és a `Cache-Control: private, no-store`.
  Az alkalmazás jelenlegi `rateLimitHeaders` függvénye csak az előbbit adja.
  A `Vary: User-Agent` önmagában nem zárja ki a közös tárolást.
  A 429-es választ az [RFC 6585, 4. szakasz](https://www.rfc-editor.org/rfc/rfc6585.html#section-4)
  szerint tilos gyorsítótárazni.
  Azonos URL-en, mindkét sorrendben vizsgáljátok meg a bot és a normál látogató
  válaszát. A normál látogató soha nem kaphatja a botnak szánt 429-et. Tesztelendő a 200, a videó 206 és a két eltérő jogosultságú fiók
  elkülönítése is. Az igazolásig a korlátozás maradjon kikapcsolva.

## Visszaállítás

Hibás megosztási előnézet, romló indexelés, vásárlási hiba, megnőtt
5xx arány vagy érdemben lassabb válasz esetén állítsátok le a bevezetést.
Tulajdonosi jóváhagyással vonjátok vissza csak a robots.txt változáscsomagot,
és építsétek újra a korábbi szabályokat. A monitor beállítása maradjon változatlan.
Ellenőrizzétek a kiszolgált robots.txt-t, a sitemapet és az előnézeteket.
A robot saját gyorsítótára a visszaállítást is késleltetheti.
