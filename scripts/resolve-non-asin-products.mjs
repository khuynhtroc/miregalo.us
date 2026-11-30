import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://cewrrewgnziioyujlseg.supabase.co';
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNld3JyZXdnbnppaW95dWpsc2VnIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5NTAwNzY4MCwiZXhwIjoyMTEwNTgzNjgwfQ.DglEXEs0KVe5HZLciCKzBS0lWc6rUA0iVRaUmMI7c_0';
const SERPAPI_KEY =
  process.env.SERPAPI_KEY ||
  'ba4317f970fb410d31640aacab149af200ff241512c245c3dd506623c2deb08d';
const AMAZON_TAG = 'miregalo26-20';
const MAX_QUERIES = parseInt(process.env.MAX_QUERIES || process.argv[2] || '50', 10);

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const STOP_WORDS = new Set([
  'para', 'regalo', 'regalos', 'original', 'originales', 'personalizado', 'personalizada',
  'personalizados', 'personalizadas', 'con', 'de', 'del', 'la', 'el', 'los', 'las',
  'un', 'una', 'unos', 'unas', 'al', 'y', 'o', 'en', 'que', 'su', 'tu', 'mi',
  'mejores', 'mejor', 'ideas', 'ideal', 'perfecto', 'perfecta', 'regalar',
]);

function cleanKeyword(raw) {
  const cleaned = (raw || '')
    .replace(/[–—:|"'()[\]{}.,!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter((w) => w.length > 1);
  const core = words.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  const selected = (core.length >= 2 ? core : words).slice(0, 5);
  return (selected.join(' ') || 'gift').slice(0, 60);
}

async function searchAmazonAsin(keyword) {
  const q = cleanKeyword(keyword);
  const url = `https://serpapi.com/search.json?engine=amazon&k=${encodeURIComponent(q)}&amazon_domain=amazon.com&api_key=${SERPAPI_KEY}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`SerpAPI HTTP ${res.status}`);
  }
  const data = await res.json();
  if (data.error) {
    throw new Error(`SerpAPI error: ${data.error}`);
  }
  const results = Array.isArray(data.organic_results) ? data.organic_results : [];
  const top = results.find((r) => r && r.asin && /^[A-Z0-9]{10}$/i.test(r.asin));
  if (!top) return null;
  const priceStr =
    typeof top.price === 'string'
      ? top.price
      : top.price?.raw || (typeof top.extracted_price === 'number' ? `$${top.extracted_price.toFixed(2)}` : '');
  return {
    asin: top.asin.toUpperCase(),
    title: top.title || '',
    price: priceStr,
    queryUsed: q,
  };
}

async function main() {
  console.log('Fetching top clicked non-ASIN products...');
  const candidates = [];
  // Fetch >= 3 clicks first, then clicks = 2 without full-table ORDER BY to avoid Supabase statement timeout
  for (const minFilter of [
    (q) => q.gte('clicks', 3).limit(200),
    (q) => q.eq('clicks', 2).limit(500),
  ]) {
    if (candidates.length >= MAX_QUERIES) break;
    const { data, error } = await minFilter(
      supabase.from('products').select('id, slug, name, url, clicks, price')
    );
    if (error) throw error;
    for (const p of data || []) {
      const u = (p.url || '').toLowerCase();
      if (!u.includes('/dp/') && !candidates.some((c) => c.id === p.id)) {
        candidates.push(p);
      }
      if (candidates.length >= MAX_QUERIES) break;
    }
  }

  console.log(`Found ${candidates.length} non-ASIN candidates (min clicks: ${candidates[candidates.length - 1]?.clicks ?? 0}).`);

  let updated = 0;
  let notFound = 0;
  let errors = 0;
  const sampleResolved = [];

  // Process in small batches of 5 concurrently to be fast yet gentle on SerpAPI
  for (let i = 0; i < candidates.length; i += 5) {
    const batch = candidates.slice(i, i + 5);
    await Promise.all(
      batch.map(async (p) => {
        try {
          const match = await searchAmazonAsin(p.name || p.slug.replace(/-/g, ' '));
          if (!match) {
            notFound++;
            return;
          }
          const directUrl = `https://www.amazon.com/dp/${match.asin}/?tag=${AMAZON_TAG}`;
          const patch = {
            url: directUrl,
            merchant: 'Amazon',
            updated_at: new Date().toISOString(),
          };
          if (match.price && (!p.price || !p.price.includes('$'))) {
            patch.price = match.price;
            patch.currency = 'USD';
          }
          const { error: upErr } = await supabase.from('products').update(patch).eq('id', p.id);
          if (upErr) {
            errors++;
          } else {
            updated++;
            if (sampleResolved.length < 10) {
              sampleResolved.push({
                clicks: p.clicks,
                slug: p.slug,
                name: p.name.slice(0, 40),
                asin: match.asin,
                url: directUrl,
                price: match.price || null,
              });
            }
          }
        } catch (err) {
          errors++;
          console.error(`Error on ${p.slug}:`, err.message);
        }
      })
    );
    if ((i + 5) % 50 === 0 || i + 5 >= candidates.length) {
      console.log(`Progress: ${Math.min(i + 5, candidates.length)}/${candidates.length} | updated=${updated} notFound=${notFound} errors=${errors}`);
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify({ totalProcessed: candidates.length, updated, notFound, errors, sampleResolved }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

