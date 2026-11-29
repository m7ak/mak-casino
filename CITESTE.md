# Mak Casino pe mihai.lol/casino (Cloudflare)

Pagina și serverul rulează într-un singur **Cloudflare Worker**, legat doar de `mihai.lol/casino*`.
Restul site-ului tău `mihai.lol` rămâne exact cum e. Conturile și banii stau într-o bază de date **D1**.

## Ai nevoie de
- Domeniul `mihai.lol` adăugat în Cloudflare, cu înregistrarea DNS pentru `mihai.lol` **proxied** (norișor portocaliu).
- Node.js 20 sau mai nou pe calculator.

## Pași (o singură dată)
1. Dezarhivează și deschide un terminal în folderul `mak-casino-cloudflare`.
2. `npm install`
3. `npx wrangler login` (se deschide browserul, te loghezi în contul Cloudflare care are mihai.lol)
4. `npx wrangler d1 create mak-casino`
   Copiază `database_id` din ce afișează și pune-l în `wrangler.jsonc`, în locul textului `PUNE_AICI_ID-UL_BAZEI_D1`.
5. (recomandat) `npx wrangler secret put CASINO_SECRET` și lipește un text lung și aleatoriu (minim 24 de caractere).
6. `npx wrangler deploy`

Gata: deschide **https://mihai.lol/casino/**.
Verificare server: **https://mihai.lol/casino/api/lb** trebuie să arate `{"t":...,"rows":[]}`.

## Actualizări mai târziu
Înlocuiești `public/casino/index.html` (și `core.mjs`, dacă îți dau o versiune nouă de server), apoi rulezi din nou `npx wrangler deploy`.

## Bine de știut
- Tabelul din baza de date se creează singur la prima cerere.
- Planul Free de Workers are 100.000 de cereri pe zi și 10 ms CPU pe cerere. De aceea parolele folosesc PBKDF2 (`PW_ALG` în `wrangler.jsonc`). Dacă treci pe Workers Paid, poți pune `"scrypt"`, iar conturile vechi merg în continuare.
- Pagina (fișierele statice) nu consumă din cererile Worker-ului.
- Conturile de pe Netlify nu se mută automat aici: e o bază de date nouă.
