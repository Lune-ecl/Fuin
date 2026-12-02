// Traduction de phrases entières par un service en ligne gratuit et sans clé (MyMemory).
// Le mot à mot et le détail des kanjis restent calculés sur le site, sans connexion à un service.
import { digitsToKanji } from './nombres';

export type Lang = 'ja' | 'fr';

const ENDPOINT = 'https://api.mymemory.translated.net/get';
/** MyMemory refuse les requêtes de plus de 500 octets : on découpe par phrases, avec de la marge. */
const MAX_BYTES = 450;
/** Au-delà, la phrase est tronquée (le service compte un quota de caractères par jour et par connexion). */
export const MAX_CHARS = 1200;
// v2 : les nombres des traductions japonaises sont écrits en kanjis (五つ et non 5つ)
const CACHE_KEY = 'fuin.traducteur.phrases.v2';
try {
  localStorage.removeItem('fuin.traducteur.phrases');
} catch {
  /* confort seulement */
}
const CACHE_SIZE = 80;

export class TranslateError extends Error {
  constructor(
    message: string,
    readonly quota = false,
  ) {
    super(message);
  }
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Découpe un texte en morceaux de moins de MAX_BYTES, sans couper une phrase quand c'est possible. */
export function chunks(text: string, max = MAX_BYTES): string[] {
  const sentences = text.match(/[^。！？!?.…\n]+[。！？!?.…」』）)]*\s*/g) ?? [text];
  const out: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (const s of sentences) {
    if (bytes(cur + s) <= max) {
      cur += s;
      continue;
    }
    push();
    if (bytes(s) <= max) {
      cur = s;
      continue;
    }
    // phrase trop longue : coupe aux virgules, puis aux espaces, puis caractère par caractère
    for (const piece of s.match(/[^、，,;；\s]+[、，,;；\s]*|[、，,;；\s]+/g) ?? [s]) {
      if (bytes(cur + piece) > max) push();
      if (bytes(piece) <= max) cur += piece;
      else for (const ch of piece) {
        if (bytes(cur + ch) > max) push();
        cur += ch;
      }
    }
  }
  push();
  return out;
}

function decodeEntities(s: string): string {
  if (!/&[#a-z0-9]+;/i.test(s)) return s;
  const el = document.createElement('textarea');
  el.innerHTML = s;
  return el.value;
}

/** Japonais : nombres en kanjis (5つ → 五つ), et pas d'espaces entre les mots (le service en ajoute parfois). */
function tidy(s: string, to: Lang): string {
  let t = decodeEntities(s).trim();
  if (to === 'ja') t = digitsToKanji(t).replace(/([぀-ヿ㐀-鿿！-｠、。])\s+(?=[぀-ヿ㐀-鿿！-｠、。])/g, '$1');
  return t;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

interface MyMemoryMatch {
  segment?: string;
  translation?: string;
  match?: number | string;
  'created-by'?: string;
}
interface MyMemoryReply {
  responseData?: { translatedText?: string | null };
  responseStatus?: number | string;
  responseDetails?: string;
  quotaFinished?: boolean | null;
  matches?: MyMemoryMatch[] | string;
}

const QUOTA = 'Le service de traduction a atteint sa limite du jour pour ta connexion. Réessaie demain : le mot à mot reste disponible.';

async function translateChunk(q: string, from: Lang, to: Lang, signal?: AbortSignal): Promise<string> {
  const url = `${ENDPOINT}?${new URLSearchParams({ q, langpair: `${from}|${to}` })}`;
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new TranslateError('Service de traduction injoignable. Vérifie ta connexion : le mot à mot reste disponible.');
  }
  if (res.status === 429) throw new TranslateError(QUOTA, true);
  let data: MyMemoryReply;
  try {
    data = (await res.json()) as MyMemoryReply;
  } catch {
    throw new TranslateError('Réponse illisible du service de traduction.');
  }
  const status = Number(data.responseStatus ?? res.status);
  const main = data.responseData?.translatedText ?? '';
  if (data.quotaFinished || status === 429 || /^MYMEMORY WARNING/i.test(main)) throw new TranslateError(QUOTA, true);
  if (status !== 200 || !main || /^(QUERY LENGTH LIMIT|INVALID|PLEASE SELECT)/i.test(main)) {
    throw new TranslateError('Le service n’a pas pu traduire cette phrase.');
  }
  // la mémoire de MyMemory renvoie parfois une phrase voisine : on préfère la traduction exacte, sinon la machine
  const matches = Array.isArray(data.matches) ? data.matches.filter((m) => m.translation) : [];
  const exact = matches.find((m) => Number(m.match) >= 1 && m.segment && norm(m.segment) === norm(q));
  const machine = matches.find((m) => /^MT/i.test(m['created-by'] ?? ''));
  return tidy(exact?.translation ?? machine?.translation ?? main, to);
}

const memory = new Map<string, string>();

function readCache(): [string, string][] {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v.filter((e) => Array.isArray(e) && e.length === 2) as [string, string][]) : [];
  } catch {
    return [];
  }
}

function cached(key: string): string | undefined {
  if (memory.has(key)) return memory.get(key);
  const hit = readCache().find(([k]) => k === key)?.[1];
  if (hit) memory.set(key, hit);
  return hit;
}

function remember(key: string, value: string) {
  memory.set(key, value);
  try {
    const list = readCache().filter(([k]) => k !== key);
    list.unshift([key, value]);
    localStorage.setItem(CACHE_KEY, JSON.stringify(list.slice(0, CACHE_SIZE)));
  } catch {
    /* confort seulement */
  }
}

/** Traduit un texte entier, ligne par ligne et phrase par phrase. Les retours à la ligne sont gardés. */
export async function translate(text: string, from: Lang, to: Lang, signal?: AbortSignal): Promise<string> {
  const src = text.trim().slice(0, MAX_CHARS);
  const key = `${from}>${to}:${src}`;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  const lines = src.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      out.push('');
      continue;
    }
    const parts: string[] = [];
    for (const c of chunks(line)) parts.push(await translateChunk(c, from, to, signal));
    out.push(parts.join(to === 'ja' ? '' : ' '));
  }
  const result = out.join('\n').trim();
  remember(key, result);
  return result;
}

/** Traduction déjà connue (sans attendre ni appeler le service). */
export function peek(text: string, from: Lang, to: Lang): string | undefined {
  return cached(`${from}>${to}:${text.trim().slice(0, MAX_CHARS)}`);
}
