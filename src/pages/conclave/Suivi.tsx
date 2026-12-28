import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, type SuiviData, type SuiviOptions, type SuiviRow, type SuiviStatus } from '../../lib/api';
import { normalize } from '../../lib/format';
import { Empty, ErrorState, Loader, Modal, useConfirm, useToast } from '../../components/ui';
import {
  errText,
  mjStyle,
  MjSelect,
  narr,
  RankSelect,
  resolveSeal,
  SealEditor,
  SealField,
  STATUS_LABEL,
  StatusSelect,
  STATUSES,
  SuiviHead,
  useSuivi,
  useSuiviActions,
  villageStyle,
  VillageSelect,
} from './suiviKit';

type SortKey = 'village' | 'name' | 'status' | 'rank' | 'mj' | 'seal';
type Filter<T> = T | 'none' | null;

const STATUS_ORDER: Record<SuiviStatus, number> = { actif: 0, pause: 1, inactif: 2 };

function sortRows(rows: SuiviRow[], options: SuiviOptions, key: SortKey, dir: 1 | -1): SuiviRow[] {
  const vpos = new Map(options.villages.map((v, i) => [v.id, i]));
  const mjName = new Map(options.mjs.map((m) => [m.id, m.name]));
  const byName = (a: SuiviRow, b: SuiviRow) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
  const big = 1e6;
  const val = (r: SuiviRow): number | string => {
    switch (key) {
      case 'village':
        return r.village_id == null ? big : vpos.get(r.village_id) ?? big - 1;
      case 'status':
        return STATUS_ORDER[r.status];
      case 'rank':
        return r.rank ?? 0;
      case 'mj':
        return r.mj_id ? normalize(mjName.get(r.mj_id) ?? '~') : '~~~';
      case 'seal':
        return r.current ? -r.current.narrations : 1;
      default:
        return normalize(r.name);
    }
  };
  return [...rows].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    const c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), 'fr');
    return c !== 0 ? c * dir : byName(a, b);
  });
}

// ---------------------------------------------------------------------------
// Ajout d'une personne
// ---------------------------------------------------------------------------
function AddModal({
  open,
  data,
  onClose,
  onAdded,
}: {
  open: boolean;
  data: SuiviData;
  onClose: () => void;
  onAdded: (row: SuiviRow) => void;
}) {
  const toast = useToast();
  const { options } = data;
  const [mode, setMode] = useState<'member' | 'name'>(data.members.length ? 'member' : 'name');
  const [memberId, setMemberId] = useState('');
  const [name, setName] = useState('');
  const [villageId, setVillageId] = useState<number | null>(null);
  const [rank, setRank] = useState<number | null>(null);
  const [status, setStatus] = useState<SuiviStatus>('actif');
  const [mjId, setMjId] = useState<string | null>(null);
  const [mjTouched, setMjTouched] = useState(false);
  const [seal, setSeal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setMemberId('');
    setName('');
    setVillageId(null);
    setRank(null);
    setStatus('actif');
    setMjId(null);
    setMjTouched(false);
    setSeal('');
    setError(null);
  };

  const pickVillage = (id: number | null) => {
    setVillageId(id);
    // MJ proposé : celui qui suit le plus d'élèves de ce village
    if (!mjTouched) setMjId(id ? options.village_mj[String(id)] ?? null : null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const row = await api.suiviSave({
        ...(mode === 'member' ? { member_id: memberId } : { name: name.trim(), rank }),
        ...(villageId ? { village_id: villageId } : {}),
        status,
        mj_id: mjId,
        ...(seal.trim() ? { seal: resolveSeal(seal, options.seals) } : {}),
      });
      toast(`${row.name} ajouté au tableau`);
      onAdded(row);
      reset();
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Ajouter une personne" kicker="Tableau de suivi">
      <form className="form" onSubmit={submit}>
        <div className="seg" role="tablist" aria-label="Type de personne">
          <button type="button" role="tab" aria-selected={mode === 'member'} className={`seg__btn${mode === 'member' ? ' is-on' : ''}`} onClick={() => setMode('member')}>
            Un compte du site
          </button>
          <button type="button" role="tab" aria-selected={mode === 'name'} className={`seg__btn${mode === 'name' ? ' is-on' : ''}`} onClick={() => setMode('name')}>
            Sans compte
          </button>
        </div>
        {mode === 'member' ? (
          <label className="field">
            <span>Compte</span>
            {data.members.length ? (
              <select value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
                <option value="">Choisir un shinobi…</option>
                {data.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · cercle {m.rank}
                    {m.is_conclave ? ' · Conclave' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <p className="muted small">Tous les comptes du site sont déjà dans le tableau.</p>
            )}
          </label>
        ) : (
          <div className="field-row">
            <label className="field">
              <span>Nom du personnage</span>
              <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="off" />
            </label>
            <label className="field field--narrow">
              <span>Cercle</span>
              <select value={rank ?? ''} onChange={(e) => setRank(e.target.value ? Number(e.target.value) : null)}>
                <option value="">Inconnu</option>
                {[1, 2, 3, 4, 5].map((r) => (
                  <option key={r} value={r}>
                    Cercle {r}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <div className="field-row">
          <label className="field">
            <span>Village</span>
            <select value={villageId ?? ''} onChange={(e) => pickVillage(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{mode === 'member' ? 'Celui du compte' : 'Sans village'}</option>
              {options.villages.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Statut</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as SuiviStatus)}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>MJ</span>
            <select
              value={mjId ?? ''}
              onChange={(e) => {
                setMjTouched(true);
                setMjId(e.target.value || null);
              }}
            >
              <option value="">Sans MJ</option>
              {options.mjs
                .filter((m) => m.is_conclave)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Sceau en cours (facultatif)</span>
          <SealField value={seal} onChange={setSeal} seals={options.seals} />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" className="btn btn--red" disabled={busy || (mode === 'member' && !memberId)}>
            Ajouter au tableau
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Une ligne du tableau
// ---------------------------------------------------------------------------
function SealCell({
  row,
  options,
  onSave,
  busy,
}: {
  row: SuiviRow;
  options: SuiviOptions;
  onSave: (seal: ReturnType<typeof resolveSeal>) => void;
  busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <SealEditor
        seals={options.seals}
        initial={row.current?.title ?? ''}
        label={`Sceau en cours de ${row.name}`}
        onCommit={(s) => {
          setEditing(false);
          onSave(s);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  const cur = row.current;
  return (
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
          {cur.slotted && !cur.has_slot && (
            <span className="tag tag--warn" title="Ce sceau demande un slot et aucun ne lui est attribué">
              slot ?
            </span>
          )}
          {cur.player_checked && (
            <span className="tag tag--ok" title="Le joueur l’a coché dans ses sceaux maîtrisés">
              ✓
            </span>
          )}
        </>
      ) : (
        <span>Choisir le sceau…</span>
      )}
    </button>
  );
}

function Row({
  row,
  options,
  actions,
  onRemove,
  onRank,
}: {
  row: SuiviRow;
  options: SuiviOptions;
  actions: ReturnType<typeof useSuiviActions>;
  onRemove: () => void;
  onRank: (rank: number | null) => void;
}) {
  const busy = actions.busy === row.id;
  return (
    <div className={`srow srow--${row.status}`} role="row">
      <div className="srow__name" role="cell">
        <Link to={`/conclave/suivi/eleve/${row.id}`} className="srow__link">
          {row.name}
        </Link>
        <small>
          {row.account === 'none' && <span className="tag tag--ghost">sans compte</span>}
          {row.account === 'inactive' && <span className="tag tag--warn">compte non activé</span>}
          {row.is_conclave && <span className="tag tag--red">Conclave</span>}
          {row.validated.length > 0 && (
            <span title={row.validated.map((v) => (v.source === 'joueur' ? `${v.title} (coché par le joueur)` : v.title)).join(' · ')}>
              {row.validated.length} validé{row.validated.length > 1 ? 's' : ''}
            </span>
          )}
        </small>
      </div>
      <div role="cell" data-label="Statut">
        <StatusSelect
          value={row.status}
          label={`Statut de ${row.name}`}
          disabled={busy}
          onChange={(status) => actions.save(row, { status }, `${row.name} : ${STATUS_LABEL[status].toLowerCase()}`)}
        />
      </div>
      <div role="cell" data-label="Village">
        <VillageSelect
          value={row.village_id}
          villages={options.villages}
          label={`Village de ${row.name}`}
          disabled={busy}
          onChange={(village_id) => actions.save(row, { village_id })}
        />
      </div>
      <div role="cell" data-label="Cercle">
        <RankSelect value={row.rank} label={`Cercle de ${row.name}`} allowNone={!row.member_id} disabled={busy} onChange={onRank} />
      </div>
      <div role="cell" data-label="MJ">
        <MjSelect value={row.mj_id} mjs={options.mjs} label={`MJ de ${row.name}`} disabled={busy} onChange={(mj_id) => actions.save(row, { mj_id })} />
      </div>
      <div role="cell" className="srow__seal" data-label="Sceau en cours">
        <SealCell row={row} options={options} busy={busy} onSave={(seal) => actions.save(row, { seal })} />
      </div>
      <div role="cell" className="srow__actions">
        <Link to={`/conclave/suivi/eleve/${row.id}`} className="btn btn--ghost btn--sm">
          Fiche
        </Link>
        <button type="button" className="icon-btn icon-btn--sm" onClick={onRemove} aria-label={`Retirer ${row.name} du tableau`} title="Retirer du tableau">
          ×
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function Suivi() {
  const { data, error, load, setRow } = useSuivi();
  const actions = useSuiviActions(setRow);
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [fVillage, setFVillage] = useState<Filter<number>>(null);
  const [fMj, setFMj] = useState<Filter<string>>(null);
  const [fStatus, setFStatus] = useState<SuiviStatus | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'village', dir: 1 });
  const [adding, setAdding] = useState(false);

  const shown = useMemo(() => {
    if (!data) return [];
    const nq = normalize(q.trim());
    const rows = data.rows.filter((r) => {
      if (nq && !normalize(`${r.name} ${r.current?.title ?? ''}`).includes(nq)) return false;
      if (fVillage === 'none' ? r.village_id != null : fVillage != null && r.village_id !== fVillage) return false;
      if (fMj === 'none' ? r.mj_id != null : fMj != null && r.mj_id !== fMj) return false;
      if (fStatus && r.status !== fStatus) return false;
      return true;
    });
    return sortRows(rows, data.options, sort.key, sort.dir);
  }, [data, q, fVillage, fMj, fStatus, sort]);

  if (error)
    return (
      <div className="console">
        <SuiviHead title="Suivi des élèves" text="Le tableau des MJ." />
        <ErrorState text={error} onRetry={load} />
      </div>
    );
  if (!data) return <Loader label="Ouverture du tableau…" />;
  const { options, rows } = data;

  const count = (pred: (r: SuiviRow) => boolean) => rows.filter(pred).length;
  const noVillage = count((r) => r.village_id == null);
  const noMj = count((r) => r.mj_id == null);
  const activeMjs = options.mjs.filter((m) => m.is_conclave || rows.some((r) => r.mj_id === m.id));
  const filtered = fVillage != null || fMj != null || fStatus != null || q.trim() !== '';

  const head = (key: SortKey, label: string) => (
    <button
      type="button"
      className={`srow__sort${sort.key === key ? ' is-on' : ''}`}
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))}
      aria-label={`Trier par ${label.toLowerCase()}`}
    >
      {label}
      {sort.key === key && <span aria-hidden="true">{sort.dir === 1 ? '▲' : '▼'}</span>}
    </button>
  );

  const changeRank = async (row: SuiviRow, rank: number | null) => {
    if (row.member_id) {
      if (!rank) return;
      const ok = await confirm({
        title: `Passer ${row.name} au cercle ${rank} ?`,
        text: `C’est le cercle de son compte : les fiches qu’il peut lire changent tout de suite.`,
        confirm: `Cercle ${rank}`,
      });
      if (!ok) return;
    }
    await actions.save(row, { rank }, rank ? `${row.name} → cercle ${rank}` : undefined);
  };

  const remove = async (row: SuiviRow) => {
    const ok = await confirm({
      title: `Retirer ${row.name} du tableau ?`,
      text: `${row.member_id ? 'Son compte n’est pas touché. ' : ''}Sa fiche de suivi (sceaux validés, narrations, notes) est effacée.`,
      confirm: 'Retirer',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.suiviDelete(row.id);
      toast(`${row.name} retiré du tableau`);
      await load();
    } catch (e) {
      toast(errText(e), 'error');
    }
  };

  return (
    <div className="console console--wide">
      <SuiviHead
        title="Suivi des élèves"
        text="Qui apprend quoi, avec quel MJ, et à combien de narrations il en est. Les joueurs ne voient jamais cette page."
      />

      <section className="panel suivi-summary">
        <div className="suivi-summary__group">
          <span className="suivi-summary__label">Villages</span>
          <div className="chips chips--tight">
            {options.villages.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`chip chip--color${fVillage === v.id ? ' is-picked' : ''}`}
                style={villageStyle(v)}
                onClick={() => setFVillage(fVillage === v.id ? null : v.id)}
              >
                {v.name} <b>{count((r) => r.village_id === v.id)}</b>
              </button>
            ))}
            {noVillage > 0 && (
              <button type="button" className={`chip${fVillage === 'none' ? ' is-on' : ''}`} onClick={() => setFVillage(fVillage === 'none' ? null : 'none')}>
                Sans village <b>{noVillage}</b>
              </button>
            )}
          </div>
        </div>
        <div className="suivi-summary__group">
          <span className="suivi-summary__label">MJ</span>
          <div className="chips chips--tight">
            {activeMjs.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`chip chip--mj${fMj === m.id ? ' is-picked' : ''}`}
                style={mjStyle(m)}
                onClick={() => setFMj(fMj === m.id ? null : m.id)}
              >
                {m.name} <b>{count((r) => r.mj_id === m.id)}</b>
              </button>
            ))}
            {noMj > 0 && (
              <button type="button" className={`chip${fMj === 'none' ? ' is-on' : ''}`} onClick={() => setFMj(fMj === 'none' ? null : 'none')}>
                Sans MJ <b>{noMj}</b>
              </button>
            )}
          </div>
        </div>
        <div className="suivi-summary__group">
          <span className="suivi-summary__label">Statut</span>
          <div className="chips chips--tight">
            {STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                className={`chip spill--${s}${fStatus === s ? ' is-picked' : ''}`}
                onClick={() => setFStatus(fStatus === s ? null : s)}
              >
                {STATUS_LABEL[s]} <b>{count((r) => r.status === s)}</b>
              </button>
            ))}
          </div>
        </div>
        <p className="suivi-summary__total">
          <b>{rows.length}</b> personne{rows.length > 1 ? 's' : ''} dans le tableau
          {filtered && (
            <>
              {' '}
              · {shown.length} affichée{shown.length > 1 ? 's' : ''}{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setQ('');
                  setFVillage(null);
                  setFMj(null);
                  setFStatus(null);
                }}
              >
                tout afficher
              </button>
            </>
          )}
        </p>
      </section>

      <section className="panel">
        <div className="panel__row">
          <input
            className="input-search"
            type="search"
            placeholder="Rechercher un nom ou un sceau…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Rechercher dans le tableau"
          />
          <button type="button" className="btn btn--red btn--sm" onClick={() => setAdding(true)}>
            + Ajouter une personne
          </button>
        </div>

        {rows.length === 0 ? (
          <Empty glyph="導">Le tableau est vide. Les joueurs inscrits dans Membres y entrent tout seuls.</Empty>
        ) : shown.length === 0 ? (
          <Empty glyph="導">Personne ne correspond à ces filtres.</Empty>
        ) : (
          <div className="stable" role="table" aria-label="Tableau de suivi">
            <div className="srow srow--head" role="row">
              <div role="columnheader">{head('name', 'Perso')}</div>
              <div role="columnheader">{head('status', 'Statut')}</div>
              <div role="columnheader">{head('village', 'Village')}</div>
              <div role="columnheader">{head('rank', 'Cercle')}</div>
              <div role="columnheader">{head('mj', 'MJ')}</div>
              <div role="columnheader">{head('seal', 'Sceau en cours')}</div>
              <div role="columnheader" />
            </div>
            {shown.map((r) => (
              <Row key={r.id} row={r} options={options} actions={actions} onRemove={() => remove(r)} onRank={(rank) => changeRank(r, rank)} />
            ))}
          </div>
        )}
      </section>

      <AddModal open={adding} data={data} onClose={() => setAdding(false)} onAdded={setRow} />
    </div>
  );
}
