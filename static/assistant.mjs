// Two-intent multinomial Naive Bayes, trained locally on short loss reports.
const examples = {
  phone: [
    'mon téléphone portable', 'mon smartphone Android', 'je cherche mon iPhone Apple',
    'mon Samsung Galaxy', 'appareil mobile Android', 'on a volé mon téléphone',
    'je ne retrouve plus mon portable', 'où est mon smartphone', 'téléphone Tecno Infinix Redmi',
    'mon Huawei Pixel Xiaomi Oppo Itel', 'mon tel mon gsm', 'lost my phone cellphone'
  ],
  key: [
    'mes clés de maison', 'mon trousseau de clés', 'ma clef de voiture',
    'mon porte-clés', 'ma clé de porte', 'clefs du bureau', 'clés du portail',
    'je cherche mon trousseau', 'clé du cadenas', 'mes clefs de moto',
    'ma clé de voiture', 'lost house keys keyring'
  ]
};
const ignored = new Set('a ai au de des du en est et je j la le les ma mes mon ne on ou par pas plus pour que quel quelle un une cherche retrouve egare egaree perdu perdue lost my'.split(' '));
const tokens = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  .split(/[^a-z0-9]+/).filter(word=>word && !ignored.has(word));
const model = {};
const vocabulary = new Set();
for (const [kind,phrases] of Object.entries(examples)) {
  const counts = new Map();
  let total = 0;
  for (const word of phrases.flatMap(tokens)) {
    counts.set(word,(counts.get(word) || 0)+1);
    vocabulary.add(word); total++;
  }
  model[kind] = {counts,total};
}
export function classify(text) {
  const words = tokens(String(text).slice(0,240)).filter(w=>vocabulary.has(w));
  if (!words.length) return null;
  // Asking for both kinds, or explicitly excluding one, needs clarification.
  if (/\b(pas|sauf)\s+(mon|mes|ma|le|les|la|de)\b/i.test(text)) return null;
  const names = {phone:['telephone','smartphone','iphone','android','portable','gsm','tel','phone','cellphone'],
    key:['cle','cles','clef','clefs','trousseau','keys','keyring']};
  const explicit = Object.keys(names).filter(kind=>words.some(w=>names[kind].includes(w)));
  if (explicit.length > 1) return null;
  const score = k => words.reduce((sum,w)=>sum+Math.log(((model[k].counts.get(w)||0)+1)/(model[k].total+vocabulary.size)),0);
  const difference = score('phone')-score('key') + (explicit[0]==='phone' ? 3 : explicit[0]==='key' ? -3 : 0);
  return Math.abs(difference) >= 0.4 ? (difference>0?'phone':'key') : null;
}
