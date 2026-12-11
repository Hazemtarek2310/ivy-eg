// Egypt's 27 governorates: the keys stored in courier_rates.gov, the English and Arabic names, and the ISO 3166-2:EG codes
// (Shopify's province codes, with or without the EG- prefix). Shopify also lists some areas that are not governorates
// (6th of October, Helwan); they map to their governorate. Text that matches nothing is null: the order is flagged.
export const OTHER = 'other';

export const GOVERNORATES = [
  { key: 'cairo', en: 'Cairo', ar: 'القاهرة', codes: ['EG-C'], variants: [] },
  { key: 'giza', en: 'Giza', ar: 'الجيزة', codes: ['EG-GZ'], variants: ['Jizah', 'Jiza', 'Al Giza'] },
  { key: 'alexandria', en: 'Alexandria', ar: 'الإسكندرية', codes: ['EG-ALX'], variants: ['Alex'] },
  { key: 'qalyubia', en: 'Qalyubia', ar: 'القليوبية', codes: ['EG-KB'], variants: ['Qalubia', 'Kalyubia', 'Qalyoubia'] },
  { key: 'sharqia', en: 'Sharqia', ar: 'الشرقية', codes: ['EG-SHR'], variants: ['Al Sharqia', 'Sharkia', 'Sharqiya'] },
  { key: 'dakahlia', en: 'Dakahlia', ar: 'الدقهلية', codes: ['EG-DK'], variants: ['Dakahleya', 'Daqahlia', 'Dakahliya'] },
  { key: 'gharbia', en: 'Gharbia', ar: 'الغربية', codes: ['EG-GH'], variants: ['Gharbiya', 'Gharbiyya'] },
  { key: 'monufia', en: 'Monufia', ar: 'المنوفية', codes: ['EG-MNF'], variants: ['Monufiya', 'Menofia', 'Menoufia'] },
  { key: 'beheira', en: 'Beheira', ar: 'البحيرة', codes: ['EG-BH'], variants: ['Behera', 'Buhayrah'] },
  { key: 'kafr_el_sheikh', en: 'Kafr el-Sheikh', ar: 'كفر الشيخ', codes: ['EG-KFS'], variants: ['Kafr Elsheikh'] },
  { key: 'damietta', en: 'Damietta', ar: 'دمياط', codes: ['EG-DT'], variants: ['Damiet', 'Dumyat', 'Damiata'] },
  { key: 'port_said', en: 'Port Said', ar: 'بورسعيد', codes: ['EG-PTS'], variants: ['Port-Said', 'Portsaid'] },
  { key: 'ismailia', en: 'Ismailia', ar: 'الإسماعيلية', codes: ['EG-IS'], variants: ['Ismaelia', 'Ismailiya'] },
  { key: 'suez', en: 'Suez', ar: 'السويس', codes: ['EG-SUZ'], variants: [] },
  { key: 'faiyum', en: 'Faiyum', ar: 'الفيوم', codes: ['EG-FYM'], variants: ['Fayoum', 'Fayum'] },
  { key: 'beni_suef', en: 'Beni Suef', ar: 'بني سويف', codes: ['EG-BNS'], variants: ['Bani Suef', 'Beni Sueif'] },
  { key: 'minya', en: 'Minya', ar: 'المنيا', codes: ['EG-MN'], variants: ['Minia', 'Menya', 'Al Minya'] },
  { key: 'asyut', en: 'Asyut', ar: 'أسيوط', codes: ['EG-AST'], variants: ['Assiut', 'Asyout', 'Assuit'] },
  { key: 'sohag', en: 'Sohag', ar: 'سوهاج', codes: ['EG-SHG'], variants: ['Suhag'] },
  { key: 'qena', en: 'Qena', ar: 'قنا', codes: ['EG-KN'], variants: ['Qina', 'Kena'] },
  { key: 'luxor', en: 'Luxor', ar: 'الأقصر', codes: ['EG-LX'], variants: ['Luxur'] },
  { key: 'aswan', en: 'Aswan', ar: 'أسوان', codes: ['EG-ASN'], variants: ['Aswane', 'Assuan'] },
  { key: 'red_sea', en: 'Red Sea', ar: 'البحر الأحمر', codes: ['EG-BA'], variants: ['Al Bahr al Ahmar'] },
  { key: 'new_valley', en: 'New Valley', ar: 'الوادي الجديد', codes: ['EG-WAD'], variants: ['El Wadi El Gedid'] },
  { key: 'matrouh', en: 'Matrouh', ar: 'مطروح', codes: ['EG-MT'], variants: ['Matruh', 'Marsa Matruh'] },
  { key: 'north_sinai', en: 'North Sinai', ar: 'شمال سيناء', codes: ['EG-SIN'], variants: ['Sinai North'] },
  { key: 'south_sinai', en: 'South Sinai', ar: 'جنوب سيناء', codes: ['EG-JS'], variants: ['Sinai South'] },
];

// Shopify's extra provinces (not governorates) and their codes: 6th of October (EG-SU) is in Giza, Helwan (EG-HU) in Cairo.
const EXTRA = [
  { text: ['6th of October', '6 October', 'Sixth of October', 'السادس من أكتوبر', '6 أكتوبر'], gov: 'giza', codes: ['EG-SU'] },
  { text: ['Helwan', 'حلوان'], gov: 'cairo', codes: ['EG-HU'] },
];

/** Comparable form of a name: lowercase, alef and ta marbuta/ya variants folded, punctuation, "governorate", "محافظة",
 *  the English "al"/"el" word and the Arabic definite article "ال" removed. Both sides of every match use this. */
export function norm(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/governorate|محافظة/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter(Boolean)
    .filter((w) => w !== 'al' && w !== 'el')
    .map((w) => (/^ال./u.test(w) ? w.slice(2) : w))
    .join(' ');
}

/** The old substring table (kept so no live order loses its fee row): the first key whose regex matches, or null. */
export const LEGACY_GOV = { cairo: /cairo|القاهرة/i, giza: /giza|jiza|الجيزة/i, alexandria: /alex|الإسكندرية|الاسكندرية/i, damietta: /damiet|دمياط/i };
export function legacyGovKey(g) {
  const s = String(g || '');
  for (const [k, re] of Object.entries(LEGACY_GOV)) if (re.test(s)) return k;
  return null;
}

const codeKey = (c) => String(c ?? '').trim().toUpperCase().replace(/^EG-/, '');

const BY_CODE = new Map([
  ...GOVERNORATES.flatMap((g) => g.codes.map((c) => [codeKey(c), g.key])),
  ...EXTRA.flatMap((e) => e.codes.map((c) => [codeKey(c), e.gov])),
]);
const BY_TEXT = new Map([
  ...GOVERNORATES.flatMap((g) => [g.en, g.ar, ...g.variants].map((t) => [norm(t), g.key])),
  ...EXTRA.flatMap((e) => e.text.map((t) => [norm(t), e.gov])),
]);

/**
 * Pure: Shopify's province text and code -> governorate key, or null. The code is tried first, then the normalised text,
 * then the aliases (a Map from norm(text) to a key, saved in governorate_aliases).
 */
export function govOf(text, code, aliases) {
  const byCode = BY_CODE.get(codeKey(code));
  if (byCode) return byCode;
  const t = norm(text);
  if (!t) return null;
  const alias = aliases instanceof Map ? aliases.get(t) : null;
  const exact = alias ?? BY_TEXT.get(t);
  if (exact) return exact;
  // A governorate name as a whole word or phrase inside the text ("New Cairo", "Cairo, Egypt"). Two or more: ambiguous, null.
  const padded = ` ${t} `;
  const inside = new Set([...BY_TEXT].filter(([w]) => padded.includes(` ${w} `)).map(([, key]) => key));
  if (inside.size > 1) return null; // ambiguous: never the fallback
  if (inside.size === 1) return [...inside][0];
  // Last resort: the substring regexes the old govKey used (in-word and Arabic-prefixed forms such as "بالقاهرة").
  return legacyGovKey(text);
}
