import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://cewrrewgnziioyujlseg.supabase.co';
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNld3JyZXdnbnppaW95dWpsc2VnIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5NTAwNzY4MCwiZXhwIjoyMTEwNTgzNjgwfQ.DglEXEs0KVe5HZLciCKzBS0lWc6rUA0iVRaUmMI7c_0';
const AMAZON_TAG = 'miregalo26-20';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const STOP_WORDS = new Set([
  'para', 'regalo', 'regalos', 'original', 'originales', 'personalizado', 'personalizada',
  'personalizados', 'personalizadas', 'con', 'de', 'del', 'la', 'el', 'los', 'las',
  'un', 'una', 'unos', 'unas', 'al', 'y', 'o', 'en', 'que', 'su', 'tu', 'mi',
  'mejores', 'mejor', 'ideas', 'ideal', 'perfecto', 'perfecta', 'regalar', 'juego',
  'set', 'kit', 'caja', 'divertido', 'divertida', 'lindo', 'linda', 'bonito', 'bonita',
  'unico', 'unica', 'especial', 'madre', 'padre', 'mama', 'papa', 'novio', 'novia',
  'esposo', 'esposa', 'amigo', 'amiga', 'hijo', 'hija', 'hombre', 'mujer', 'nino', 'nina',
]);

const ASIN_RE = /(?:\/dp\/|\/gp\/product\/)([A-Z0-9]{10})/i;

function tokenize(str) {
  const clean = (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = clean.split(' ').filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
  return [...new Set(tokens)];
}

async function fetchAllProducts() {
  const all = [];
  let page = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('products')
      .select('id, slug, name, url, clicks, price')
      .range(page * pageSize, (page + 1) * pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    page++;
  }
  return all;
}

async function main() {
  console.log('Loading products from Supabase...');
  const products = await fetchAllProducts();
  console.log(`Loaded ${products.length} total products.`);

  // 1. Index all products that already have a valid Amazon ASIN
  const exactMap = new Map(); // sorted key -> asin
  const invertedIndex = new Map(); // token -> array of { asin, tokens, name }
  const asinSources = [];
  const nonAsin = [];

  for (const p of products) {
    const m = (p.url || '').match(ASIN_RE);
    const tokens = tokenize(p.name);
    if (m && tokens.length >= 2) {
      const asin = m[1].toUpperCase();
      const sortedKey = [...tokens].sort().join(' ');
      if (!exactMap.has(sortedKey)) {
        exactMap.set(sortedKey, { asin, name: p.name });
      }
      const entry = { asin, tokens: new Set(tokens), size: tokens.length, name: p.name };
      asinSources.push(entry);
      for (const t of tokens) {
        if (!invertedIndex.has(t)) invertedIndex.set(t, []);
        invertedIndex.get(t).push(entry);
      }
    } else if (!m) {
      nonAsin.push({ ...p, tokens });
    }
  }

  console.log(`Indexed ${asinSources.length} ASIN-backed products. Found ${nonAsin.length} non-ASIN products.`);

  // Sort nonAsin by clicks DESC so highest-traffic products get processed first
  nonAsin.sort((a, b) => (b.clicks || 0) - (a.clicks || 0));

  const updates = [];
  let exactMatches = 0;
  let fuzzyMatches = 0;

  for (const p of nonAsin) {
    if (p.tokens.length < 2) continue;
    const sortedKey = [...p.tokens].sort().join(' ');
    const exact = exactMap.get(sortedKey);
    if (exact) {
      exactMatches++;
      updates.push({
        id: p.id,
        slug: p.slug,
        clicks: p.clicks || 0,
        name: p.name,
        matchedName: exact.name,
        asin: exact.asin,
      });
      continue;
    }

    // Fuzzy high-precision match: >= 3 shared core tokens AND Jaccard >= 0.6
    if (p.tokens.length >= 3) {
      const candidateCounts = new Map();
      for (const t of p.tokens) {
        const list = invertedIndex.get(t);
        if (!list || list.length > 400) continue; // skip overly common tokens
        for (const entry of list) {
          candidateCounts.set(entry, (candidateCounts.get(entry) || 0) + 1);
        }
      }

      let best = null;
      let bestScore = 0;
      for (const [entry, shared] of candidateCounts.entries()) {
        if (shared < 3) continue;
        const union = p.tokens.length + entry.size - shared;
        const jaccard = shared / union;
        if (jaccard >= 0.6 && jaccard > bestScore) {
          bestScore = jaccard;
          best = entry;
        }
      }

      if (best) {
        fuzzyMatches++;
        updates.push({
          id: p.id,
          slug: p.slug,
          clicks: p.clicks || 0,
          name: p.name,
          matchedName: best.name,
          asin: best.asin,
        });
      }
    }
  }

  console.log(`Matched ${updates.length} non-ASIN products internally! (exact=${exactMatches}, fuzzy=${fuzzyMatches})`);
  console.log('Sample matches:', updates.slice(0, 8).map((u) => ({ clicks: u.clicks, name: u.name.slice(0, 35), matched: u.matchedName.slice(0, 35), asin: u.asin })));

  // Apply updates in batches of 50 concurrently
  let applied = 0;
  let failed = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < updates.length; i += 25) {
    const batch = updates.slice(i, i + 25);
    await Promise.all(
      batch.map(async (u) => {
        const { error } = await supabase
          .from('products')
          .update({
            url: `https://www.amazon.com/dp/${u.asin}/?tag=${AMAZON_TAG}`,
            merchant: 'Amazon',
            updated_at: now,
          })
          .eq('id', u.id);
        if (error) failed++;
        else applied++;
      })
    );
    if ((i + 25) % 500 === 0 || i + 25 >= updates.length) {
      console.log(`DB Update Progress: ${Math.min(i + 25, updates.length)}/${updates.length} (applied=${applied}, failed=${failed})`);
    }
  }

  console.log(`Done! Applied ${applied} internal ASIN matches.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

