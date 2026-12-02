// Nombres en kanjis : 5 → 五, 25 → 二十五, 1000 → 千, 2026 → 二千二十六, 3.5 → 三点五, 007 → 〇〇七.
const DIGITS = '〇一二三四五六七八九';
const SMALL = ['', '十', '百', '千'];
const LARGE = ['', '万', '億', '兆', '京'];

/** Un nombre de 1 à 9999 : le « un » devant 十, 百, 千 ne s'écrit pas (十, 百, 千). */
function group(n: number): string {
  let out = '';
  for (let i = 3; i >= 0; i--) {
    const d = Math.floor(n / 10 ** i) % 10;
    if (!d) continue;
    out += (d === 1 && i > 0 ? '' : DIGITS[d]) + SMALL[i];
  }
  return out;
}

const digitByDigit = (s: string) => [...s].map((c) => DIGITS[Number(c)]).join('');

/** Entier écrit en chiffres → kanjis. Les nombres qui commencent par 0 ou trop longs se lisent chiffre par chiffre. */
export function integerToKanji(s: string): string {
  if (!/^\d+$/.test(s)) return s;
  if ((s.length > 1 && s.startsWith('0')) || s.length > LARGE.length * 4) return digitByDigit(s);
  if (/^0+$/.test(s)) return '〇';
  let out = '';
  for (let g = 0, end = s.length; end > 0; g++, end -= 4) {
    const n = Number(s.slice(Math.max(0, end - 4), end));
    if (n) out = group(n) + LARGE[g] + out;
  }
  return out;
}

/** Remplace les nombres d'un texte japonais par des kanjis (sauf collés à des lettres latines : MP3, COVID-19). */
export function digitsToKanji(text: string): string {
  // chiffres pleine chasse → chiffres simples
  const t = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  return t.replace(/\d{1,3}(?:[,，]\d{3})+(?:[.．]\d+)?|\d+(?:[.．]\d+)?/g, (m, offset: number, all: string) => {
    const before = all.slice(Math.max(0, offset - 2), offset);
    const after = all.slice(offset + m.length, offset + m.length + 2);
    if (/[A-Za-z][-_]?$/.test(before) || /^[-_]?[A-Za-z]/.test(after)) return m;
    const [int, dec] = m.replace(/[,，]/g, '').split(/[.．]/);
    return integerToKanji(int) + (dec ? '点' + digitByDigit(dec) : '');
  });
}
