import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../lib/session';
import { kanjiOf, loadKanjiDict, type KanjiInfo } from '../lib/kanjiDict';
import { Empty } from '../components/ui';

interface Hit {
  slug: string;
  title: string;
  category: string;
  glyph: string;
  kanji: string;
  found: string[];
  size: number;
}

/**
 * Retrouver un sceau par ses kanjis : on écrit (ou on colle) les kanjis aperçus en RP, et les
 * fiches qui les portent remontent. La recherche se fait dans le sommaire du membre connecté :
 * un joueur ne trouve que les sceaux de son cercle.
 */
export default function SealFinder() {
  const { categories, member } = useSession();
  const [text, setText] = useState('');
  const [dict, setDict] = useState<Map<string, KanjiInfo> | null>(null);
  const [showWeak, setShowWeak] = useState(false);

  useEffect(() => {
    loadKanjiDict()
      .then(setDict)
      .catch(() => setDict(null));
  }, []);

  const chars = useMemo(() => [...new Set(kanjiOf(text))], [text]);

  const hits = useMemo<Hit[]>(() => {
    if (!chars.length) return [];
    const out: Hit[] = [];
    for (const c of categories) {
      for (const p of c.pages) {
        if (p.kind !== 'seal') continue;
        const own = new Set(kanjiOf(`${p.kanji ?? ''} ${p.description ?? ''}`));
        const found = chars.filter((ch) => own.has(ch));
        if (found.length)
          out.push({ slug: p.slug, title: p.title, category: c.name, glyph: c.glyph, kanji: p.kanji ?? '', found, size: own.size });
      }
    }
    // le plus de kanjis retrouvés d'abord, puis le sceau qui en porte le moins d'autres
    return out.sort((a, b) => b.found.length - a.found.length || a.size - a.found.length - (b.size - b.found.length) || a.title.localeCompare(b.title, 'fr'));
  }, [chars, categories]);

  const locked = categories.filter((c) => !c.accessible && c.seal_count > 0);
  // avec trois kanjis ou plus, les sceaux qui n'en partagent qu'un (印 revient partout) passent à part
  const strong = chars.length >= 3 ? hits.filter((h) => h.found.length >= 2) : hits;
  const weak = chars.length >= 3 ? hits.filter((h) => h.found.length < 2) : [];
  const list = strong.length ? [...strong, ...(showWeak ? weak : [])] : weak;

  return (
    <div className="finder">
      <header className="page-head">
        <p className="kicker">Autre</p>
        <h1>Retrouver un sceau</h1>
        <p className="muted">
          Écris ou colle les kanjis d’un sceau aperçu en RP. Les fiches qui les portent apparaissent, de celle qui en a le plus à celle qui en a
          le moins.
        </p>
      </header>

      <section className="panel">
        <label className="field">
          <span>Kanjis du sceau</span>
          <textarea
            className="finder__input"
            lang="ja"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="呪印服従懲罰, ou tout le texte du RP"
            autoFocus
          />
        </label>
        {chars.length > 0 ? (
          <ul className="finder__chars" aria-label="Kanjis lus">
            {chars.map((ch) => {
              const info = dict?.get(ch);
              return (
                <li key={ch} className={hits.some((h) => h.found.includes(ch)) ? 'is-found' : ''}>
                  <span lang="ja">{ch}</span>
                  <small>{info?.meanings.slice(0, 2).join(', ') || ' '}</small>
                </li>
              );
            })}
          </ul>
        ) : (
          text.trim() !== '' && <p className="muted small">Aucun kanji dans ce texte : seuls les kanjis servent à la recherche.</p>
        )}
      </section>

      {chars.length > 0 &&
        (hits.length ? (
          <ol className="finder__results">
            {list.map((h) => {
              const exact = h.found.length === chars.length && h.size === chars.length;
              return (
                <li key={h.slug}>
                  <Link to={`/${h.slug}`} className="finder__hit">
                    <span className="finder__glyph" aria-hidden="true">
                      {h.glyph}
                    </span>
                    <span className="finder__text">
                      <b>{h.title}</b>
                      <small>{h.category}</small>
                    </span>
                    {h.kanji && (
                      <span className="finder__kanji" lang="ja">
                        {[...h.kanji].map((ch, i) =>
                          h.found.includes(ch) ? <mark key={i}>{ch}</mark> : <span key={i}>{ch}</span>,
                        )}
                      </span>
                    )}
                    <span className={`finder__score${exact ? ' is-exact' : ''}`}>
                      {exact ? 'Tous ses kanjis' : `${h.found.length} kanji${h.found.length > 1 ? 's' : ''} sur ${chars.length}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        ) : (
          <Empty glyph="探">Aucun sceau de ton grimoire ne porte ces kanjis.</Empty>
        ))}

      {strong.length > 0 && weak.length > 0 && (
        <p className="finder__more">
          <button type="button" className="link-btn" onClick={() => setShowWeak((v) => !v)}>
            {showWeak ? 'Masquer' : 'Voir aussi'} les {weak.length} sceau{weak.length > 1 ? 'x' : ''} qui n’ont qu’un kanji en commun
          </button>
        </p>
      )}

      {chars.length > 0 && locked.length > 0 && !member?.is_conclave && (
        <p className="muted small finder__note">Les sceaux des cercles que tu n’as pas encore atteints ne sont pas cherchés.</p>
      )}
    </div>
  );
}
