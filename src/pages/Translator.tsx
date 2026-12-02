import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { fold, loadKanjiDict, loadRareKanji, readingLabel, romaji, type KanjiInfo } from '../lib/kanjiDict';
import { KANJI, prepareWords, segment, shortEnglish, shortFrench, type Token } from '../lib/japonais';
import { LEXIQUE } from '../lib/lexique';
import { MAX_CHARS, peek, translate, TranslateError, type Lang } from '../lib/traduction';
import { integerToKanji } from '../lib/nombres';
import { copyToClipboard, ErrorState, Loader, useToast } from '../components/ui';

type Mode = 'read' | 'search';
type KanjiOf = (k: string) => KanjiInfo | undefined;

const STORE = 'fuin.traducteur';
const EXAMPLES = ['封印を解く', '我が魂を封じる', '呪いが解けた', 'この巻物には禁術が封じられている', '魑魅魍魎'];
const FR_EXAMPLES = ['âme', 'sceller', 'Je scelle ce démon pour toujours', 'Le sceau se brise'];
const MINE_MAX = 120;

// mots outils ignorés quand on cherche les kanjis de chaque mot d'une phrase française
const STOP = new Set(
  'le la les un une des de du d a au aux et ou en dans sur sous pour par avec sans ce cet cette ces c mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs je j tu il elle on nous vous ils elles me m te t se s lui y qui que qu quoi dont ne n pas plus est es suis sont sommes etes etre ai as avons avez ont avoir sera serai seras fut etait mais donc car si tout tous toute toutes tres bien alors comme cela ca ceci ici la'.split(
    ' ',
  ),
);

function readStore(): { mode: Mode; text: string; query: string; mine: string } {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<{ mode: Mode; text: string; query: string; mine: string }> | null;
    return { mode: v?.mode === 'search' ? 'search' : 'read', text: v?.text ?? '', query: v?.query ?? '', mine: v?.mine ?? '' };
  } catch {
    return { mode: 'read', text: '', query: '', mine: '' };
  }
}

const kanjiMeaning = (info: KanjiInfo | undefined, n = 2) => (info ? info.meanings.slice(0, n).join(', ') : '');

interface SearchHit {
  jp: string;
  fr: string;
  reading: string;
  word: boolean;
}

/** Recherche par le sens : lexique d'abord, puis kanjis (sens exact, mot entier, début de mot, puis contenu). */
function searchMeaning(query: string, dict: Map<string, KanjiInfo>, limit: number): SearchHit[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const rank = (meanings: string[]) => {
    let best = 9;
    meanings.forEach((m, i) => {
      const f = fold(m.trim());
      const ws = f.split(/[^a-z0-9]+/).filter(Boolean);
      // « contient » seulement pour une recherche assez longue (« âme » ne doit pas trouver « lame »)
      const level = f === q ? 0 : ws.includes(q) ? 1 : ws.some((w) => w.startsWith(q)) ? 2 : q.length >= 4 && f.includes(q) ? 3 : 9;
      if (level < 9) best = Math.min(best, level + Math.min(i, 4) * 0.1);
    });
    return best;
  };
  const fromLex = [...LEXIQUE.values()]
    .map((e) => ({ jp: e.written, fr: e.fr, reading: e.reading, word: true, score: rank(e.fr.split(/[,;]/)) }))
    .filter((r) => r.score < 9);
  const seen = new Set(fromLex.map((r) => r.jp));
  const fromKanji = [...dict.values()]
    .filter((i) => !i.english && !seen.has(i.kanji))
    .map((i) => ({ jp: i.kanji, fr: i.meanings.slice(0, 4).join(', '), reading: i.kun[0] ?? i.on[0] ?? '', word: false, score: rank(i.meanings), freq: i.freq || 9999 }))
    .filter((r) => r.score < 9)
    .sort((a, b) => a.score - b.score || a.freq - b.freq);
  return [...fromLex.sort((a, b) => a.score - b.score), ...fromKanji].slice(0, limit);
}

/** Les mots qui comptent dans une phrase française (sans les articles, pronoms, etc.). */
function keyWords(query: string): string[] {
  const out: string[] = [];
  for (const w of query.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const f = fold(w);
    if ((f.length < 2 && !/^\d+$/.test(f)) || STOP.has(f) || out.some((x) => fold(x) === f)) continue;
    out.push(w);
  }
  return out.slice(0, 8);
}

interface SentenceState {
  loading: boolean;
  text: string | null;
  error: string | null;
}

/** Traduit la phrase entière par le service en ligne, une fois la frappe arrêtée. */
function useSentence(source: string, from: Lang, to: Lang, enabled: boolean, retry: number): SentenceState {
  const [state, setState] = useState<SentenceState>({ loading: false, text: null, error: null });
  useEffect(() => {
    const src = source.trim();
    if (!enabled || !src) {
      setState({ loading: false, text: null, error: null });
      return;
    }
    const known = peek(src, from, to);
    if (known !== undefined) {
      setState({ loading: false, text: known, error: null });
      return;
    }
    // l'ancienne traduction reste affichée (grisée) pendant la nouvelle demande
    setState((s) => ({ loading: true, text: s.error ? null : s.text, error: null }));
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      translate(src, from, to, ctrl.signal)
        .then((text) => setState({ loading: false, text, error: null }))
        .catch((e) => {
          if (ctrl.signal.aborted) return;
          setState({ loading: false, text: null, error: e instanceof TranslateError ? e.message : 'La traduction de la phrase a échoué.' });
        });
    }, 800);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [source, from, to, enabled, retry]);
  return state;
}

function SentenceBlock({
  state,
  lang,
  sub,
  long,
  note,
  onRetry,
  children,
}: {
  state: SentenceState;
  lang: Lang;
  sub?: string;
  long: boolean;
  note: string;
  onRetry: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={`tr-sentence${state.loading ? ' is-loading' : ''}`} aria-live="polite">
      <p className="kicker">Traduction de la phrase</p>
      {state.error ? (
        <p className="tr-sentence__error">
          {state.error}{' '}
          <button type="button" className="link-btn" onClick={onRetry}>
            Réessayer
          </button>
        </p>
      ) : state.text ? (
        <>
          <p className={`tr-sentence__text${lang === 'ja' ? ' is-ja' : ''}`} lang={lang}>
            {state.text}
          </p>
          {sub && <p className="tr-sentence__sub">{sub}</p>}
        </>
      ) : (
        <p className="tr-sentence__wait">Traduction en cours…</p>
      )}
      {state.text && !state.error && <div className="translator__actions">{children}</div>}
      <p className="tr-sentence__note">
        {note}
        {long && ` Seuls les ${MAX_CHARS} premiers caractères sont traduits.`}
      </p>
    </div>
  );
}

// は, へ, を se lisent wa, e, o quand ce sont des particules (には → niwa, では → dewa)
function particleRomaji(p: string): string {
  if (p === 'へ') return 'e';
  if (p === 'を') return 'o';
  return p.endsWith('は') ? romaji(p.slice(0, -1)) + 'wa' : romaji(p);
}
// particules doubles que le dictionnaire range comme des mots
const PARTICLE_WORDS = new Set(['には', 'では', 'とは', 'からは', 'までは', 'へは', 'よりは', 'のは']);
const JP_PUNCT: Record<string, string> = { '。': '.', '、': ',', '！': '!', '？': '?', '「': '« ', '」': ' »', '『': '« ', '』': ' »', '・': ' ' };

/** Lecture du dictionnaire (mot de base) ou du kanji seul. */
function readingOf(t: Token, kanjiOf: KanjiOf): string {
  if (t.kind === 'word') return t.lex?.reading ?? t.items?.[0]?.reading ?? '';
  if (t.kind === 'kanji') {
    const info = kanjiOf(t.text);
    return (info?.kun[0] ?? info?.on[0] ?? '').replace(/[.\-]/g, '');
  }
  if (t.kind === 'particle' || t.kind === 'kana') return t.text;
  return '';
}

/** Lecture de la forme écrite dans le texte : 解いた → といた (lecture de 解く, terminaison du texte). */
function surfaceReading(t: Token, kanjiOf: KanjiOf): string {
  const r = readingOf(t, kanjiOf);
  if (!t.base || t.base === t.text) return r;
  let p = 0;
  while (p < t.base.length && t.base[p] === t.text[p]) p++;
  const tail = t.base.slice(p);
  return r.endsWith(tail) ? r.slice(0, r.length - tail.length) + t.text.slice(p) : r;
}

/** Lecture en romaji d'un morceau du texte, particules comprises. */
function tokenRomaji(t: Token, kanjiOf: KanjiOf): string {
  if (t.kind === 'particle' || PARTICLE_WORDS.has(t.text)) return particleRomaji(t.text);
  const r = surfaceReading(t, kanjiOf);
  return r ? romaji(r) : '';
}

interface Gloss {
  fr?: string;
  en?: string;
  note?: string;
}

function glossOf(t: Token, kanjiOf: KanjiOf): Gloss {
  if (t.kind === 'particle') return { fr: t.particle };
  if (t.kind === 'kanji') {
    const info = kanjiOf(t.text);
    if (!info) return {};
    return info.english ? { en: kanjiMeaning(info) } : { fr: kanjiMeaning(info) };
  }
  // suite de katakana inconnue : sans doute un nom (アモット → Amotto)
  if (t.kind === 'kana' && /^[\p{Script=Katakana}ー]{2,}$/u.test(t.text)) {
    const r = romaji(t.text);
    return { fr: r.charAt(0).toUpperCase() + r.slice(1), note: 'nom ou mot étranger' };
  }
  if (t.kind !== 'word') return {};
  const base = t.base ?? t.text;
  const note = t.form;
  if (t.lex) return { fr: shortFrench(t.lex.fr), note };
  // un kanji seul : le sens en français de KANJIDIC2 plutôt que l'anglais de JMdict
  const single = [...base].length === 1 && KANJI.test(base) ? kanjiOf(base) : undefined;
  if (single && !single.english) return { fr: kanjiMeaning(single), note };
  if (t.items?.length) return { en: shortEnglish(t.items[0].meaning), note };
  return { note };
}

function KanjiCard({ k, info, words }: { k: string; info?: KanjiInfo; words: string[] }) {
  return (
    <article className={`tr-card${info ? '' : ' is-unknown'}`}>
      <div className="tr-card__head">
        <span className="tr-card__kanji" lang="ja">
          {k}
        </span>
        <div className="tr-card__read">
          {info?.on.length ? <small>On : {info.on.slice(0, 3).map(readingLabel).join(' · ')}</small> : null}
          {info?.kun.length ? <small>Kun : {info.kun.slice(0, 3).map(readingLabel).join(' · ')}</small> : null}
        </div>
      </div>
      {info ? (
        <div className="tr-card__dict">
          <span className="tr-tag">{info.english ? 'Sens (en anglais)' : 'Sens'}</span>
          <p>{info.meanings.slice(0, 8).join(', ')}</p>
          <small className="muted">
            {info.strokes} trait{info.strokes > 1 ? 's' : ''}
            {info.jlpt ? ` · JLPT N${info.jlpt}` : ''}
            {info.grade && info.grade <= 6 ? ` · ${info.grade}e année d’école` : info.grade === 8 ? ' · kanji usuel' : info.grade ? ' · kanji des noms' : ' · kanji rare'}
          </small>
        </div>
      ) : (
        <p className="muted">Ce kanji n’est pas dans le dictionnaire.</p>
      )}
      {words.length > 0 && (
        <p className="tr-card__in">
          Dans : <span lang="ja">{words.join('、')}</span>
        </p>
      )}
    </article>
  );
}

/** Traducteur de kanjis, ouvert à tous (même sans compte). */
export default function Translator() {
  const toast = useToast();
  const [initial] = useState(readStore);
  const [mode, setMode] = useState<Mode>(initial.mode);
  const [text, setText] = useState(initial.text);
  const [query, setQuery] = useState(initial.query);
  const [mine, setMine] = useState(initial.mine);
  const [dict, setDict] = useState<Map<string, KanjiInfo> | null>(null);
  const [rare, setRare] = useState<Map<string, KanjiInfo> | null>(null);
  const [error, setError] = useState<string | null>(null);
  // texte dont les pièces du dictionnaire de mots sont chargées (la traduction suit la frappe sans clignoter)
  const [readyText, setReadyText] = useState<string | null>(null);
  const [wordsFailed, setWordsFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // traduction japonaise d'une phrase française, dont les mots sont chargés (pour la lecture en romaji)
  const [jpReady, setJpReady] = useState<string | null>(null);

  const load = () => {
    setError(null);
    loadKanjiDict()
      .then(setDict)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  useEffect(load, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ mode, text, query, mine }));
    } catch {
      /* confort seulement */
    }
  }, [mode, text, query, mine]);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      prepareWords(text)
        .then(() => live && setWordsFailed(false))
        .catch(() => live && setWordsFailed(true))
        .finally(() => live && setReadyText(text));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [text]);

  useEffect(() => {
    if (!dict || rare) return;
    if ([...text].some((ch) => KANJI.test(ch) && !dict.has(ch))) loadRareKanji().then(setRare).catch(() => undefined);
  }, [text, dict, rare]);

  const kanjiOf: KanjiOf = (k) => dict?.get(k) ?? rare?.get(k);
  const shown = readyText ?? '';
  const tokens = useMemo(() => segment(shown), [shown]);
  const loadingWords = readyText !== text;

  const words = useMemo(() => {
    const seen = new Set<string>();
    return tokens.filter((t) => {
      if (t.kind !== 'word') return false;
      const key = t.base ?? t.text;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [tokens]);

  const kanjis = useMemo(() => [...new Set([...shown].filter((ch) => KANJI.test(ch)))], [shown]);

  // une phrase japonaise : au moins deux morceaux (un mot seul se lit mieux dans le dictionnaire)
  const jpSentence = tokens.filter((t) => t.kind !== 'other').length >= 2;
  const frSentence = query.trim().split(/\s+/).filter(Boolean).length >= 2;
  const toFrench = useSentence(shown, 'ja', 'fr', mode === 'read' && jpSentence, retry);
  const toJapanese = useSentence(query, 'fr', 'ja', mode === 'search' && frSentence, retry);

  useEffect(() => {
    const jp = toJapanese.text;
    if (!jp) return;
    let live = true;
    prepareWords(jp)
      .catch(() => undefined)
      .finally(() => live && setJpReady(jp));
    return () => {
      live = false;
    };
  }, [toJapanese.text]);

  const results = useMemo(() => (dict && !frSentence ? searchMeaning(query, dict, 60) : []), [query, dict, frSentence]);
  const groups = useMemo(() => {
    if (!dict || !frSentence) return [];
    return keyWords(query)
      .map((w) => {
        // un nombre écrit en chiffres : son écriture en kanjis
        if (/^\d+$/.test(w)) return { word: w, items: [{ jp: integerToKanji(w), fr: `${w} en kanjis`, reading: '', word: true }] };
        let items = searchMeaning(w, dict, 4);
        // pluriel : « démons » → « démon »
        if (!items.length && /[sx]$/.test(w) && w.length > 3) items = searchMeaning(w.slice(0, -1), dict, 4);
        return { word: w, items };
      })
      .filter((g) => g.items.length > 0);
  }, [query, dict, frSentence]);

  if (error) return <ErrorState text={error} onRetry={load} />;
  if (!dict) return <Loader label="Ouverture du dictionnaire…" />;

  const copy = async (t: string) => {
    if (await copyToClipboard(t)) toast('Copié');
  };

  const glosses = tokens.map((t) => ({ t, g: glossOf(t, kanjiOf), read: tokenRomaji(t, kanjiOf) }));
  const plain = glosses
    .map(({ t, g }) => (t.kind === 'other' ? t.text.trim() : (g.fr ?? g.en ?? t.text) + (g.note ? ` (${g.note})` : '')))
    .filter((s) => s && !/^\(.*\)$/.test(s))
    .join(' · ');
  const hasEnglish = glosses.some(({ g }) => !g.fr && g.en);
  const jpRomaji =
    toJapanese.text && jpReady === toJapanese.text
      ? segment(jpReady)
          .map((t) => {
            if (t.kind === 'other') return [...t.text].map((ch) => JP_PUNCT[ch] ?? ch).join('');
            return tokenRomaji(t, kanjiOf);
          })
          .join(' ')
          .replace(/\s+([.,!?»])/g, '$1')
          .replace(/«\s+/g, '« ')
          .replace(/\s+/g, ' ')
          .trim()
      : undefined;
  const addMine = (jp: string) => setMine((m) => (m + jp).slice(0, MINE_MAX));
  const hasJapanese = tokens.some((t) => t.kind !== 'other');

  return (
    <div className="console translator">
      <header className="page-head">
        <p className="kicker">Outil</p>
        <h1>Traducteur de kanjis</h1>
        <p className="muted">
          Colle un kanji, un mot ou une phrase entière en japonais vus sur le serveur : la phrase est traduite en français, puis découpée en mots avec le sens de
          chacun et le détail de chaque kanji. Dans l’autre sens, écris un mot ou une phrase en français.
        </p>
      </header>

      <div className="segmented translator__modes" role="tablist" aria-label="Sens de la traduction">
        <button type="button" role="tab" aria-selected={mode === 'read'} className={mode === 'read' ? 'is-on' : ''} onClick={() => setMode('read')}>
          Japonais → français
        </button>
        <button type="button" role="tab" aria-selected={mode === 'search'} className={mode === 'search' ? 'is-on' : ''} onClick={() => setMode('search')}>
          Français → japonais
        </button>
      </div>

      {mode === 'read' ? (
        <>
          <section className="panel">
            <label className="field">
              <span>Texte japonais</span>
              <textarea className="translator__input" lang="ja" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="封印を解く" />
            </label>
            {!text.trim() ? (
              <p className="translator__examples">
                <span className="muted">Exemples :</span>
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" className="chip" lang="ja" onClick={() => setText(ex)}>
                    {ex}
                  </button>
                ))}
              </p>
            ) : (
              <button type="button" className="btn btn--ghost btn--sm translator__clear" onClick={() => setText('')}>
                Effacer
              </button>
            )}

            {hasJapanese && jpSentence && (
              <SentenceBlock
                state={toFrench}
                lang="fr"
                long={shown.trim().length > MAX_CHARS}
                note="Traduction automatique en ligne (MyMemory) : elle peut se tromper sur les termes du fuin, vérifie avec le mot à mot ci-dessous."
                onRetry={() => setRetry((r) => r + 1)}
              >
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy(toFrench.text ?? '')}>
                  Copier la phrase
                </button>
              </SentenceBlock>
            )}

            {hasJapanese && (
              <div className={`translator__result${loadingWords ? ' is-loading' : ''}`}>
                <p className="kicker">Traduction mot à mot</p>
                <div className="tr-gloss">
                  {glosses.map(({ t, g, read }, i) =>
                    t.kind === 'other' ? (
                      <span key={i} className="tr-tok tr-tok--sep">
                        {t.text}
                      </span>
                    ) : (
                      <span key={i} className={`tr-tok tr-tok--${t.kind}`}>
                        <small className="tr-tok__read">{read || ' '}</small>
                        <b className="tr-tok__jp" lang="ja">
                          {t.text}
                        </b>
                        <span className="tr-tok__fr">{g.fr ?? (g.en ? <i>{g.en}</i> : '?')}</span>
                        {g.note && <em className="tr-tok__note">{g.note}</em>}
                      </span>
                    ),
                  )}
                </div>
                <p className="translator__plain">{plain}</p>
                <div className="translator__actions">
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy(plain)}>
                    Copier le mot à mot
                  </button>
                  {loadingWords && <span className="muted small">Recherche des mots…</span>}
                  {wordsFailed && !loadingWords && <span className="muted small">Dictionnaire de mots injoignable : kanji par kanji seulement.</span>}
                </div>
                {hasEnglish && <p className="muted small translator__legend">En italique : sens en anglais (pas encore de traduction française pour ce mot).</p>}
              </div>
            )}
          </section>

          {words.length > 0 && (
            <section className="panel">
              <h2 className="panel__title">Mots</h2>
              <div className="tr-words">
                {words.map((t) => {
                  const base = t.base ?? t.text;
                  const reading = t.lex?.reading ?? t.items?.[0]?.reading ?? '';
                  const parts = [...base].filter((ch) => KANJI.test(ch));
                  return (
                    <div key={base} className="tr-word">
                      <span className="tr-word__jp" lang="ja">
                        {base}
                      </span>
                      <div className="tr-word__body">
                        <p className="tr-word__read">
                          <span lang="ja">{reading}</span> · {romaji(reading)}
                        </p>
                        {t.form && (
                          <p className="tr-word__form">
                            Dans le texte : <span lang="ja">{t.text}</span> ({t.form})
                          </p>
                        )}
                        {t.lex && <p className="tr-word__fr">{t.lex.fr}</p>}
                        {t.items?.length ? (
                          t.lex ? (
                            <details className="tr-word__en">
                              <summary>Sens détaillés (anglais)</summary>
                              <ul>
                                {t.items.map((it, i) => (
                                  <li key={i}>
                                    <span lang="ja">{it.reading}</span> : {it.meaning}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          ) : (
                            <div className="tr-word__en">
                              <span className="tr-tag">En anglais</span>
                              <ul>
                                {t.items.map((it, i) => (
                                  <li key={i}>
                                    {t.items!.length > 1 && <span lang="ja">{it.reading} : </span>}
                                    {it.meaning}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )
                        ) : null}
                        {parts.length > 1 && (
                          <p className="tr-word__parts">
                            {parts.map((k, i) => (
                              <span key={i}>
                                <b lang="ja">{k}</b> {kanjiMeaning(kanjiOf(k), 1) || '?'}
                              </span>
                            ))}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {kanjis.length > 0 && (
            <section className="panel">
              <h2 className="panel__title">Kanji par kanji</h2>
              <div className="tr-grid">
                {kanjis.map((k) => (
                  <KanjiCard key={k} k={k} info={kanjiOf(k)} words={words.map((w) => w.base ?? w.text).filter((w) => w !== k && w.includes(k))} />
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <>
          <section className="panel">
            <label className="field">
              <span>Mot ou phrase en français</span>
              <input
                className="input-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="âme, sceller… ou une phrase : Je scelle ton âme"
              />
            </label>
            {!query.trim() && (
              <p className="translator__examples">
                <span className="muted">Exemples :</span>
                {FR_EXAMPLES.map((ex) => (
                  <button key={ex} type="button" className="chip" onClick={() => setQuery(ex)}>
                    {ex}
                  </button>
                ))}
              </p>
            )}
            {frSentence && (
              <SentenceBlock
                state={toJapanese}
                lang="ja"
                sub={jpRomaji}
                long={query.trim().length > MAX_CHARS}
                note="Traduction automatique en ligne (MyMemory) : elle peut se tromper, vérifie le sens avec « Voir le mot à mot »."
                onRetry={() => setRetry((r) => r + 1)}
              >
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy(toJapanese.text ?? '')}>
                  Copier
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setText(toJapanese.text ?? '');
                    setMode('read');
                  }}
                >
                  Voir le mot à mot
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => addMine(toJapanese.text ?? '')}>
                  Ajouter à mon texte
                </button>
              </SentenceBlock>
            )}
            {mine && (
              <div className="translator__mine">
                <span className="kicker">Mon texte</span>
                <b lang="ja">{mine}</b>
                <div className="translator__actions">
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy(mine)}>
                    Copier
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      setText(mine);
                      setMode('read');
                    }}
                  >
                    Traduire
                  </button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMine([...mine].slice(0, -1).join(''))} aria-label="Effacer le dernier caractère">
                    ⌫
                  </button>
                  <button type="button" className="btn btn--ghost btn--sm btn--danger-text" onClick={() => setMine('')}>
                    Vider
                  </button>
                </div>
              </div>
            )}
          </section>
          {frSentence && groups.length > 0 && (
            <section className="panel">
              <h2 className="panel__title">Kanjis pour chaque mot</h2>
              <p className="muted small">Pour composer toi-même : clique sur un résultat pour l’ajouter à ton texte.</p>
              <div className="tr-groups">
                {groups.map((g) => (
                  <div key={g.word} className="tr-group">
                    <b className="tr-group__word">{g.word}</b>
                    <div className="tr-results tr-results--compact">
                      {g.items.map((r) => (
                        <button key={r.jp} type="button" className={`tr-result${r.word ? ' is-word' : ''}`} onClick={() => addMine(r.jp)} title="Ajouter à mon texte">
                          <span lang="ja">{r.jp}</span>
                          <b>{r.fr}</b>
                          <small>
                            {r.word ? 'Mot' : 'Kanji'}
                            {r.reading ? ` · ${readingLabel(r.reading)}` : ''}
                          </small>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          {!frSentence && query.trim().length >= 2 && (
            <section className="panel">
              <h2 className="panel__title">
                {results.length} résultat{results.length > 1 ? 's' : ''}
                {results.length === 60 ? ' (les plus courants)' : ''}
              </h2>
              {results.length === 0 ? (
                <p className="muted">Rien ne porte ce sens. Essaie un synonyme ou un mot plus court.</p>
              ) : (
                <>
                  <p className="muted small">Clique sur un résultat pour l’ajouter à ton texte.</p>
                  <div className="tr-results">
                    {results.map((r) => (
                      <button key={r.jp} type="button" className={`tr-result${r.word ? ' is-word' : ''}`} onClick={() => addMine(r.jp)} title="Ajouter à mon texte">
                        <span lang="ja">{r.jp}</span>
                        <b>{r.fr}</b>
                        <small>
                          {r.word ? 'Mot' : 'Kanji'}
                          {r.reading ? ` · ${readingLabel(r.reading)}` : ''}
                        </small>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}

      <p className="translator__credits muted small">
        Kanjis : KANJIDIC2 · mots : JMdict (sens en anglais), propriété de l’Electronic Dictionary Research and Development Group, utilisés selon{' '}
        <a href="https://www.edrdg.org/edrdg/licence.html" target="_blank" rel="noreferrer">
          sa licence
        </a>{' '}
        (
        <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.fr" target="_blank" rel="noreferrer">
          CC BY-SA 4.0
        </a>
        ) · lexique français : Fuinjutsu · phrases entières : traduction automatique{' '}
        <a href="https://mymemory.translated.net/" target="_blank" rel="noreferrer">
          MyMemory
        </a>
        .
      </p>
    </div>
  );
}
