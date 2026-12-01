import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://cewrrewgnziioyujlseg.supabase.co';
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNld3JyZXdnbnppaW95dWpsc2VnIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5NTAwNzY4MCwiZXhwIjoyMTEwNTgzNjgwfQ.DglEXEs0KVe5HZLciCKzBS0lWc6rUA0iVRaUmMI7c_0';
const AMAZON_TAG = 'miregalo26-20';
const ASIN_RE = /(?:\/dp\/|\/gp\/product\/|\/exec\/obidos\/ASIN\/|\/o\/ASIN\/|\/gp\/aw\/d\/)([A-Z0-9]{10})/i;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

function normalizeProductUrl(raw) {
  if (!raw) return raw;
  let url = raw.replace(/&amp;/g, '&').trim();
  if (/amazon\.com/i.test(url)) {
    const m = url.match(ASIN_RE);
    if (m) {
      return `https://www.amazon.com/dp/${m[1].toUpperCase()}/?tag=${AMAZON_TAG}`;
    }
    url = url.replace(/tag=loveable0420-20/gi, `tag=${AMAZON_TAG}`);
  }
  return url;
}

async function main() {
  let page = 0;
  const pageSize = 1000;
  const toUpdate = [];

  console.log('Scanning products for &amp; and legacy loveable0420-20 tags...');
  while (true) {
    const { data, error } = await supabase
      .from('products')
      .select('id, url')
      .range(page * pageSize, (page + 1) * pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;

    for (const p of data) {
      const nextUrl = normalizeProductUrl(p.url);
      if (nextUrl && nextUrl !== p.url) {
        toUpdate.push({ id: p.id, url: nextUrl });
      }
    }
    if (data.length < pageSize) break;
    page++;
  }

  console.log(`Found ${toUpdate.length} product URLs to normalize.`);
  let updated = 0;
  let failed = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < toUpdate.length; i += 25) {
    const batch = toUpdate.slice(i, i + 25);
    await Promise.all(
      batch.map(async (item) => {
        const { error } = await supabase
          .from('products')
          .update({ url: item.url, updated_at: now })
          .eq('id', item.id);
        if (error) failed++;
        else updated++;
      })
    );
    if ((i + 25) % 2000 === 0 || i + 25 >= toUpdate.length) {
      console.log(`Progress: ${Math.min(i + 25, toUpdate.length)}/${toUpdate.length} (updated=${updated}, failed=${failed})`);
    }
  }

  console.log(`Done! Normalized ${updated} product URLs.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

