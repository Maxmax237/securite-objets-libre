import migration from '../drizzle/0003_item_details.sql' with {type:'text'};
const schemas = new WeakMap();
export async function ensureDetails(db) {
  if (!schemas.has(db)) {
    const ready = db.prepare(migration).bind().run();
    schemas.set(db,ready);
    try { await ready; } catch (error) { schemas.delete(db); throw error; }
  }
  return schemas.get(db);
}
export function identifier(method,input) {
  if (typeof input !== 'string' || input.length > 254) return null;
  const value = input.trim();
  if (!value) return '';
  if (method === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value.toLowerCase() : null;
  if (method === 'imei') return /^\d{15}$/.test(value) ? value : null;
  if (method !== 'tel') return null;
  const number = value.replace(/[ ().-]/g,'').replace(/^00/,'+');
  return /^\+[1-9]\d{6,14}$/.test(number) ? number : null;
}
