import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const folder = new URL('../supabase/migrations/', import.meta.url);
const catalog = { quiz: {}, assessment: {}, mock_interview: {} };
for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
  const sql = readFileSync(new URL(file, folder), 'utf8');
  for (const [, source, id, answer] of sql.matchAll(
    /\('(quiz|assessment|mock_interview)',\s*'((?:[^']|'')+)',\s*(null|\d+)\)/gi,
  )) {
    catalog[source][id.replaceAll("''", "'")] = answer.toLowerCase() === 'null'
      ? null : Number(answer);
  }
}
if (Object.values(catalog).some(source => Object.keys(source).length === 0)) {
  throw new Error('The historical scoring catalog is incomplete.');
}
writeFileSync(new URL('../worker/catalog.json', import.meta.url), JSON.stringify(catalog) + '\n');
