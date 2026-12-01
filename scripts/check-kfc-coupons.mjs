#!/usr/bin/env node
/**
 * Kontrola kuponów KFC Polska względem src/data/offers.json.
 *
 * Źródło: API web-orderingu AmRest (to samo, które zasila kfc.pl po odświeżeniu),
 * sekcja dealsCategories -> "Ku(r)pony". Statyczny HTML /menu/namiejscu zawiera
 * nieaktualny blok kuponów, więc nie jest używany.
 *
 * Flow: POST /v1/auth/get-token (gość) -> GET /v3/default-restaurant/menu/DINE_IN
 *
 * Kody wyjścia: 0 = brak zmian, 1 = wykryto zmiany (z --fail-on-change), 2 = błąd.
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

const API = 'https://api.amrest.eu/amdv/ordering-api/KFC_PL/rest';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';
const COUPON_CATEGORY = 'Ku(r)pony';

function norm(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function getToken() {
  const res = await fetch(`${API}/v1/auth/get-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/plain, */*',
      Brand: 'KFC',
      Source: 'WEB',
      'User-Agent': UA,
    },
    body: JSON.stringify({
      deviceUuidSource: 'FINGERPRINT',
      source: 'WEB_KFC',
      deviceUuid: 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
    }),
  });
  if (!res.ok) throw new Error(`get-token: HTTP ${res.status}`);
  const data = await res.json();
  if (!data.token) throw new Error('get-token: brak tokenu');
  return data.token;
}

async function fetchCoupons() {
  const token = await getToken();
  const res = await fetch(`${API}/v3/default-restaurant/menu/DINE_IN`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Brand: 'KFC',
      Source: 'WEB',
      'Accept-Language': 'pl-pl',
      Accept: 'application/json',
      'User-Agent': UA,
    },
  });
  if (!res.ok) throw new Error(`menu: HTTP ${res.status}`);
  const menu = (await res.json()).menu;
  const cats = (menu.dealsCategories ?? []).filter((c) => c.name === COUPON_CATEGORY);
  if (cats.length === 0) throw new Error(`Nie znaleziono kategorii "${COUPON_CATEGORY}" w dealsCategories.`);

  const out = [];
  for (const cat of cats) {
    const products = cat.products ?? {};
    const list = Array.isArray(products) ? products : Object.values(products);
    for (const p of list) {
      const price = Number(p.price ?? 0);
      if (!Number.isFinite(price)) continue;
      out.push({ id: p.id, name: String(p.name).trim(), pricePln: price });
    }
  }
  return out;
}

async function main() {
  const failOnChange = process.argv.includes('--fail-on-change');
  const offers = JSON.parse(fs.readFileSync(path.join(root, 'src/data/offers.json'), 'utf8'));
  const repoCoupons = offers.filter((o) => o.brandId === 'kfc' && o.offerType === 'coupon');
  const byName = new Map(repoCoupons.map((o) => [norm(o.name), o]));

  const live = await fetchCoupons();
  const liveNames = new Set();
  const nowe = [];
  const zmianaCeny = [];
  const bezZmian = [];

  for (const c of live) {
    liveNames.add(norm(c.name));
    const existing = byName.get(norm(c.name));
    if (!existing) nowe.push(c);
    else if (Math.abs(existing.pricePln - c.pricePln) > 0.001)
      zmianaCeny.push({ ...c, bylo: existing.pricePln, offerId: existing.id });
    else bezZmian.push(c);
  }

  const usuniete = repoCoupons.filter((o) => !liveNames.has(norm(o.name)));

  console.log(`Kupony KFC (${COUPON_CATEGORY}, API dealsCategories): ${live.length}`);
  console.log(`Kupony w offers.json: ${repoCoupons.length}`);
  console.log(`Bez zmian: ${bezZmian.length}`);
  for (const c of bezZmian) console.log(`  = ${c.pricePln.toFixed(2).padStart(6)} zł  ${c.name}`);

  console.log(`\nNowe: ${nowe.length}`);
  for (const c of nowe) console.log(`  + ${c.pricePln.toFixed(2).padStart(6)} zł  ${c.name}`);

  console.log(`\nZmiana ceny: ${zmianaCeny.length}`);
  for (const c of zmianaCeny)
    console.log(`  ~ ${c.bylo.toFixed(2)} -> ${c.pricePln.toFixed(2)} zł  ${c.name}  (${c.offerId})`);

  console.log(`\nW offers.json, brak w źródle (wygasłe?): ${usuniete.length}`);
  for (const o of usuniete) console.log(`  - ${o.pricePln.toFixed(2).padStart(6)} zł  ${o.name}  (${o.id})`);

  const changes = nowe.length + zmianaCeny.length + usuniete.length;
  if (changes > 0) {
    console.log(`\nWYKRYTO ZMIANY: ${changes}`);
    if (failOnChange) process.exit(1);
  } else {
    console.log('\nBrak zmian.');
  }
}

main().catch((err) => {
  console.error(`Błąd: ${err.message}`);
  process.exit(2);
});
