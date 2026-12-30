import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type SuiviMj as SuiviMjInfo, type SuiviOptions, type SuiviRow } from '../../lib/api';
import { formatDate, normalize, timeAgo } from '../../lib/format';
import { Empty, ErrorState, Loader, useToast } from '../../components/ui';
import {
  AddValidatedModal,
  ColorInput,
  errText,
  type Guard,
  mjColor,
  mjStyle,
  MjPill,
  narr,
  SealEditor,
  StatusPill,
  SuiviHead,
  useSuivi,
  useSuiviActions,
  VillagePill,
} from './suiviKit';

const STATUS_ORDER = { actif: 0, pause: 1, inactif: 2 } as const;

function sortForMj(rows: SuiviRow[], options: SuiviOptions) {
  const vpos = new Map(options.villages.map((v, i) => [v.id, i]));
  return [...rows].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      (a.village_id == null ? 999 : vpos.get(a.village_id) ?? 998) - (b.village_id == null ? 999 : vpos.get(b.village_id) ?? 998) ||
      a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }),
  );
}

function MjRow({
  row,
  options,
  actions,
  guard,
  onAddValidated,
  showMj,
}: {
  row: SuiviRow;
  options: SuiviOptions;
  actions: ReturnType<typeof useSuiviActions>;
  guard: Guard;
  onAddValidated: () => void;
  /** affiche le MJ de l'élève (résultats de recherche hors de ma fiche) */
  showMj?: SuiviMjInfo | null | false;
}) {
  const [editing, setEditing] = useState(false);
  const busy = actions.busy === row.id;
  const cur = row.current;
  const village = options.villages.find((v) => v.id === row.village_id) ?? null;
  const fiche = `/conclave/suivi/eleve/${row.id}`;
  return (
    <article className={`mj-row mj-row--${row.status}`}>
      <div className="mj-row__who">
        <Link to={fiche} className="mj-row__name">
          {row.name}
        </Link>
        <span className="mj-row__tags">
          {showMj !== undefined && showMj !== false && <MjPill mj={showMj} />}
          <VillagePill village={village} />
          {row.rank != null && <span className="rank-tag">Cercle {row.rank}</span>}
          {row.status !== 'actif' && <StatusPill status={row.status} />}
        </span>
      </div>

      <div className="mj-row__seal">
        <span className="mj-row__label">Sceau en cours</span>
        {editing ? (
          <SealEditor
            seals={options.seals}
            initial={cur?.title ?? ''}
            label={`Sceau en cours de ${row.name}`}
            onCommit={(seal) => {
              setEditing(false);
              void actions.save(row, { seal });
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <button
            type="button"
            className={`seal-cell${cur ? '' : ' seal-cell--empty'}`}
            onClick={() => setEditing(true)}
            disabled={busy}
            title={cur ? 'Changer le sceau en cours' : 'Choisir le sceau qu’il apprend'}
          >
            {cur ? (
              <>
                <span className="seal-cell__title">{cur.title}</span>
                <span className={`narr-badge${cur.narrations ? '' : ' is-zero'}`}>{narr(cur.narrations)}</span>
              </>
            ) : (
              <span>Choisir le sceau qu’il apprend…</span>
            )}
          </button>
        )}
        {cur && (
          <small className="muted">
            {cur.last_at ? `Dernière narration ${timeAgo(cur.last_at)}` : `Commencé ${timeAgo(cur.started_at)}`}
            {cur.slotted && !cur.has_slot && <span className="tag tag--warn">slot à attribuer</span>}
            {cur.player_checked && (
              <span className="tag tag--ok" title="Le joueur l’a coché dans ses sceaux maîtrisés">
                coché par le joueur
              </span>
            )}
          </small>
        )}
      </div>

      <div className="mj-row__btns">
        <button
          type="button"
          className="btn btn--red btn--sm"
          disabled={!cur || busy}
          onClick={() => actions.narration(row, 1, guard)}
          title={cur ? 'Ajoute 1 narration au sceau en cours' : 'Choisis d’abord le sceau qu’il apprend'}
        >
          Narration validée <b>+1</b>
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm btn--double"
          disabled={!cur || busy}
          onClick={() => actions.narration(row, 2, guard)}
          title={cur ? 'Ajoute 2 narrations au sceau en cours' : 'Choisis d’abord le sceau qu’il apprend'}
        >
          Narration compte double <b>+2</b>
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm btn--ok"
          disabled={!cur || busy}
          onClick={() => actions.validate(row, guard)}
        >
          ✓ Sceau validé
        </button>
      </div>

      <div className="mj-row__done">
        <span className="mj-row__label">Sceaux validés · {row.validated.length}</span>
        {row.validated.map((v) => (
          <span
            key={v.id}
            className={`seal-chip${v.source === 'joueur' ? ' seal-chip--checked' : ''}`}
            title={`${narr(v.narrations)}${v.validated_at ? ` · ${v.source === 'joueur' ? 'coché par le joueur' : 'validé'} le ${formatDate(v.validated_at)}` : ''}`}
          >
            {v.title}
            {v.source === 'joueur' && <small> · coché</small>}
          </span>
        ))}
        <button type="button" className="link-btn" onClick={onAddValidated}>
          + ajouter un sceau validé
        </button>
        <span className="mj-row__total">{narr(row.narrations_total)} au total</span>
      </div>
    </article>
  );
}

export default function SuiviMj() {
  const { data, error, load, setRow } = useSuivi();
  const actions = useSuiviActions(setRow);
  const toast = useToast();
  const [mode, setMode] = useState<'mine' | 'others'>('mine');
  const [other, setOther] = useState<string | null>(null);
  // recherche gardée dans l'adresse : elle reste après un passage par la fiche d'un élève
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const setQ = (v: string) => setParams(v ? { q: v } : {}, { replace: true });
  const pickMode = (m: 'mine' | 'others') => {
    setMode(m);
    if (q) setQ('');
  };
  const [showOff, setShowOff] = useState(false);
  const [adding, setAdding] = useState<SuiviRow | null>(null);

  if (error)
    return (
      <div className="console">
        <SuiviHead title="Fiches des MJ" text="Les élèves de chaque MJ." />
        <ErrorState text={error} onRetry={load} />
      </div>
    );
  if (!data) return <Loader label="Ouverture des fiches…" />;
  const { me, rows, options } = data;

  const myMj = options.mjs.find((m) => m.id === me) ?? null;
  const others = options.mjs.filter((m) => m.id !== me && (m.is_conclave || rows.some((r) => r.mj_id === m.id)));
  const countOf = (id: string) => rows.filter((r) => (id === 'none' ? !r.mj_id : r.mj_id === id)).length;
  // fiche des autres : celle choisie, sinon le premier MJ qui a des élèves
  const shownOther = other ?? others.find((m) => countOf(m.id) > 0)?.id ?? (countOf('none') ? 'none' : others[0]?.id ?? 'none');
  const target = mode === 'mine' ? me : shownOther;
  const targetMj = options.mjs.find((m) => m.id === target) ?? null;
  const list = rows.filter((r) => (target === 'none' ? !r.mj_id : r.mj_id === target));
  const off = list.filter((r) => r.status === 'inactif').length;
  const visible = sortForMj(
    list.filter((r) => showOff || r.status !== 'inactif'),
    options,
  );
  const guard: Guard = mode === 'mine' ? null : { mjName: targetMj?.name ?? null };
  const inProgress = list.filter((r) => r.current).length;

  // recherche dans toutes les fiches : mes élèves d'abord, puis ceux des autres MJ (avec confirmation)
  const nq = normalize(q.trim());
  const hits = nq ? rows.filter((r) => normalize(`${r.name} ${r.current?.title ?? ''}`).includes(nq)) : [];
  const hitsMine = sortForMj(hits.filter((r) => r.mj_id === me), options);
  const hitsOthers = sortForMj(hits.filter((r) => r.mj_id !== me), options);
  const mjOf = (r: SuiviRow) => options.mjs.find((m) => m.id === r.mj_id) ?? null;

  return (
    <div className="console console--wide">
      <SuiviHead
        title="Fiches des MJ"
        text="Chaque MJ valide ici les narrations et les sceaux de ses élèves. Les joueurs n’ont jamais accès à leur fiche."
      />

      <div className="mj-tools">
        <div className="seg seg--big" role="tablist" aria-label="Quelle fiche">
          <button
            type="button"
            role="tab"
            aria-selected={!nq && mode === 'mine'}
            className={`seg__btn${!nq && mode === 'mine' ? ' is-on' : ''}`}
            onClick={() => pickMode('mine')}
          >
            Voir ma fiche
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!nq && mode === 'others'}
            className={`seg__btn${!nq && mode === 'others' ? ' is-on' : ''}`}
            onClick={() => pickMode('others')}
          >
            Voir celle des autres
          </button>
        </div>
        <input
          className="input-search mj-tools__search"
          type="search"
          placeholder="Retrouver un élève ou un sceau en cours…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          aria-label="Retrouver un élève dans toutes les fiches des MJ"
        />
      </div>

      {nq ? (
        <section className="mj-search" aria-live="polite">
          {hits.length === 0 ? (
            <Empty glyph="師">Personne ne correspond à « {q.trim()} », dans aucune fiche.</Empty>
          ) : (
            <>
              <p className="muted small">
                {hits.length} élève{hits.length > 1 ? 's' : ''} pour « {q.trim()} », toutes fiches confondues. Échap pour revenir aux fiches.
              </p>
              {hitsMine.length > 0 && (
                <>
                  <h2 className="mj-search__title">Mes élèves · {hitsMine.length}</h2>
                  <div className="mj-list">
                    {hitsMine.map((r) => (
                      <MjRow key={r.id} row={r} options={options} actions={actions} guard={null} onAddValidated={() => setAdding(r)} />
                    ))}
                  </div>
                </>
              )}
              {hitsOthers.length > 0 && (
                <>
                  <h2 className="mj-search__title">Chez les autres MJ · {hitsOthers.length}</h2>
                  <p className="muted small">Chaque narration ou validation te demande confirmation, pour ne pas te tromper d’élève.</p>
                  <div className="mj-list">
                    {hitsOthers.map((r) => (
                      <MjRow
                        key={r.id}
                        row={r}
                        options={options}
                        actions={actions}
                        guard={{ mjName: mjOf(r)?.name ?? null }}
                        showMj={mjOf(r)}
                        onAddValidated={() => setAdding(r)}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      ) : mode === 'mine' ? (
        <section className="panel mj-head">
          <div>
            <h2 className="panel__title">
              Ma fiche <MjPill mj={myMj} />
            </h2>
            <p className="muted small">
              {list.length} élève{list.length > 1 ? 's' : ''} · {inProgress} sceau{inProgress > 1 ? 'x' : ''} en cours
            </p>
          </div>
          {myMj && (
            <label className="mj-head__color">
              <span>Ma couleur dans le tableau</span>
              <ColorInput
                value={mjColor(myMj)}
                label="Ma couleur de MJ"
                onCommit={(c) =>
                  void api
                    .suiviMjColor(me, c)
                    .then(load)
                    .catch((e) => toast(errText(e), 'error'))
                }
              />
            </label>
          )}
        </section>
      ) : (
        <section className="panel mj-head mj-head--others">
          <div className="chips chips--tight">
            {others.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`chip chip--mj${shownOther === m.id ? ' is-picked' : ''}`}
                style={mjStyle(m)}
                onClick={() => setOther(m.id)}
              >
                {m.name} <b>{countOf(m.id)}</b>
              </button>
            ))}
            <button type="button" className={`chip${shownOther === 'none' ? ' is-on' : ''}`} onClick={() => setOther('none')}>
              Sans MJ <b>{countOf('none')}</b>
            </button>
          </div>
          <p className="notice">
            {shownOther === 'none' ? 'Élèves sans MJ.' : `Fiche de ${targetMj?.name ?? 'ce MJ'}.`} Chaque narration ou validation te demande
            confirmation, pour ne pas te tromper d’élève.
          </p>
        </section>
      )}

      {nq ? null : visible.length === 0 ? (
        <Empty glyph="師">
          {mode === 'mine'
            ? 'Aucun élève ne t’est attribué. Choisis-toi comme MJ dans le tableau de suivi.'
            : 'Aucun élève sur cette fiche.'}
        </Empty>
      ) : (
        <div className="mj-list">
          {visible.map((r) => (
            <MjRow key={r.id} row={r} options={options} actions={actions} guard={guard} onAddValidated={() => setAdding(r)} />
          ))}
        </div>
      )}
      {!nq && off > 0 && (
        <p className="mj-off">
          <button type="button" className="link-btn" onClick={() => setShowOff((v) => !v)}>
            {showOff ? 'Masquer' : 'Afficher'} les inactifs ({off})
          </button>
        </p>
      )}

      <AddValidatedModal row={adding} seals={options.seals} onClose={() => setAdding(null)} onSaved={setRow} />
    </div>
  );
}
