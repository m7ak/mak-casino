# Mak Casino

Mak Casino pe **https://mihai.lol/casino/**. Un Cloudflare Worker servește pagina și serverul, iar datele stau în Cloudflare D1.

- `public/casino/index.html`: site-ul (un singur fișier)
- `worker.mjs`: rutele `/casino` și `/casino/api/*`, plus stocarea în D1
- `core.mjs`: logica de server (conturi, bani, Originals, mese, clasament)
- `wrangler.jsonc`: ruta `mihai.lol/casino*` și baza D1 `mak-casino`

Orice push pe `main` se publică automat (Cloudflare Workers Builds).

Made by MAK.
