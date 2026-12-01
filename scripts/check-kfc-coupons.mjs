#!/usr/bin/env node
/**
 * Kontrola kuponów KFC Polska względem src/data/offers.json.
 *
 * Czyta publiczną sekcję "Ku(r)pony" z kfc.pl/menu/namiejscu (SSR, bez logowania
 * i bez tokenu) i porównuje nazwy oraz ceny z kuponami zapisanymi w projekcie.
 *
 * Wynik: raport na stdout (nowe / usunięte / zmiana ceny / bez mapowania).
 * Kody wyjścia: 0 = brak zmian, 1 = wykryto zmiany (z --fail-on-change), 2 = błąd pobierania.
 *
 * Uruchomienie:
 *   node scripts/check-kfc-coupons.mjs
 *   node scripts/check-kfc-coupons.mjs --fail-on-change
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const URL_KUPONY = 'https://kfc.pl/menu/namiejscu';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';

function norm(s) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

/** Sekcja "Ku(r)pony" -> [{ id, name, pricePln, img }] */
function parseCoupons(page) {
  const out = [];
  const parts = page.split(/<h2 class="cat-name">([^<]+)<\/h2>/);
  for (let i = 1; i < parts.length; i += 2) {
    if (!/pony/i.test(parts[i])) continue;
    for (const card of parts[i + 1].split('<kfc-product-item').slice(1)) {
      const id = card.match(/id="prod_(\d+)"/);
      const name = card.match(/<img alt="([^"]+)"/);
      const price = card.match(/product-price"><!---->\s*([\d\s,]+)\s*<\/p>/);
      const img = card.match(/<img[^>]+src="(https:\/\/[^"]+)"/);
      if (!id || !name || !price) continue;
      const pricePln = Number(price[1].replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(pricePln)) continue;
      out.push({ id: Number(id[1]), name: decodeEntities(name[1]).trim(), pricePln, img: img ? img[1] : null });
    }
  }
  return out;
}

async function fetchCoupons() {
  const res = await fetch(URL_KUPONY, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'pl-pl', Accept: 'text/html' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} dla ${URL_KUPONY}`);
  const page = await res.text();
  const coupons = parseCoupons(page);
  if (coupons.length === 0) throw new Error('Nie znaleziono sekcji "Ku(r)pony" w odpowiedzi.');
  return coupons;
}

function main() {
  const failOnChange = process.argv.includes('--fail-on-change');
  const offers = JSON.parse(fs.readFileSync(path.join(root, 'src/data/offers.json'), 'utf8'));
  const repoCoupons = offers.filter((o) => o.brandId === 'kfc' && o.offerType === 'coupon');
  const byName = new Map(repoCoupons.map((o) => [norm(o.name), o]));

  return fetchCoupons().then((live) => {
    const liveNames = new Set();
    const nowe = [];
    const zmianaCeny = [];
    const bezZmian = [];

    for (const c of live) {
      liveNames.add(norm(c.name));
      const existing = byName.get(norm(c.name));
      if (!existing) {
        nowe.push(c);
      } else if (Math.abs(existing.pricePln - c.pricePln) > 0.001) {
        zmianaCeny.push({ ...c, bylo: existing.pricePln, id: existing.id });
      } else {
        bezZmian.push(c);
      }
    }

    const usuniete = repoCoupons.filter((o) => !liveNames.has(norm(o.name)));

    console.log(`Kupony KFC na ${URL_KUPONY}: ${live.length}`);
    console.log(`Kupony w oferts.json: ${repoCoupons.length}`);
    console.log(`Bez zmian: ${bezZmian.length}`);
    for (const c of bezZmian) console.log(`  = ${c.pricePln.toFixed(2).padStart(6)} zł  ${c.name}`);

    console.log(`\nNowe: ${nowe.length}`);
    for (const c of nowe) console.log(`  + ${c.pricePln.toFixed(2).padStart(6)} zł  ${c.name}  (prod_${c.id})`);

    console.log(`\nZmiana ceny: ${zmianaCeny.length}`);
    for (const c of zmianaCeny)
      console.log(`  ~ ${c.bylo.toFixed(2)} -> ${c.pricePln.toFixed(2)} zł  ${c.name}  (${c.id})`);

    console.log(`\nW oferts.json, brak w źródle (wygasłe?): ${usuniete.length}`);
    for (const o of usuniete) console.log(`  - ${o.pricePln.toFixed(2).padStart(6)} zł  ${o.name}  (${o.id})`);

    const changes = nowe.length + zmianaCeny.length;
    if (changes > 0) {
      console.log(`\nWYKRYTO ZMIANY: ${changes}`);
      if (failOnChange) process.exit(1);
    } else {
      console.log('\nBrak zmian.');
    }
  });
}

main().catch((err) => {
  console.error(`Błąd: ${err.message}`);
  process.exit(2);
});
