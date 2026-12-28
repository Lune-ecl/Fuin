import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type SuiviFiche, type SuiviFicheSeal, type SuiviRow } from '../../lib/api';
import { formatDate, timeAgo } from '../../lib/format';
import { ErrorState, Loader, useConfirm, useToast } from '../../components/ui';
import {
  AddValidatedModal,
  errText,
  MjSelect,
  narr,
  RankSelect,
  SealEditor,
  STATUS_LABEL,
  StatusSelect,
  useSuiviActions,
  VillageSelect,
} from './suiviKit';

const seen = (s: SuiviFicheSeal) => (s.page_id && s.slug ? <Link to={`/${s.slug}`}>{s.title}</Link> : <span>{s.title}</span>);

/** Nombre de narrations corrigé à la main */
function CountEditor({ seal, onSave }: { seal: SuiviFicheSeal; onSave: (n: number) => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(String(seal.narrations));
  useEffect(() => setV(String(seal.narrations)), [seal.narrations]);
  if (!open)
    return (
      <button type="button" className="narr-badge narr-badge--btn" onClick={() => setOpen(true)} title="Corriger le nombre de narrations">
        {narr(seal.narrations)} ✎
      </button>
    );
  return (
    <form
      className="count-editor"
      onSubmit={(e) => {
        e.preventDefault();
        setOpen(false);
        const n = Math.max(0, Number(v) || 0);
        if (n !== seal.narrations) onSave(n);
      }}
    >
      <input type="number" min={0} max={999} value={v} onChange={(e) => setV(e.target.value)} autoFocus aria-label={`Narrations pour ${seal.title}`} />
      <button type="submit" className="btn btn--ghost btn--sm">
        OK
      </button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setOpen(false)}>
        Annuler
      </button>
    </form>
  );
}

export default function SuiviEleve() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<SuiviFiche | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingSeal, setEditingSeal] = useState(false);
  const [adding, setAdding] = useState<SuiviRow | null>(null);
  const [notes, setNotes] = useState('');
  const [linkTo, setLinkTo] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const f = await api.suiviFiche(Number(id));
      setData(f);
      setNotes(f.row.notes);
    } catch (e) {
      setError(errText(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  // chaque action recharge la fiche (sceaux et historique des narrations compris)
  const actions = useSuiviActions(() => void load());

  if (error)
    return (
      <div className="console">
        <header className="page-head">
          <p className="crumb">
            <Link to="/conclave/suivi">← Tableau de suivi</Link>
          </p>
        </header>
        <ErrorState text={error} onRetry={load} />
      </div>
    );
  if (!data) return <Loader label="Ouverture de la fiche…" />;
  const { row, options, seals } = data;
  const cur = seals.find((s) => s.state === 'en_cours') ?? null;
  const done = seals.filter((s) => s.state === 'valide');
  const checked = done.filter((s) => s.source === 'joueur').length;
  const aside = seals.filter((s) => s.state === 'abandonne');
  const mj = options.mjs.find((m) => m.id === row.mj_id) ?? null;
  const busy = actions.busy === row.id;

  const sealAction = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok);
      await load();
    } catch (e) {
      toast(errText(e), 'error');
    }
  };

  const unvalidate = async (s: SuiviFicheSeal) => {
    const back = cur ? 'abandonne' : 'en_cours';
    const ok = await confirm({
      title: `Annuler la validation de « ${s.title} » ?`,
      text: cur
        ? `Le sceau quitte ses sceaux validés et reste de côté avec ses narrations (${cur.title} est déjà en cours).`
        : 'Le sceau redevient son sceau en cours, avec ses narrations.',
      confirm: 'Annuler la validation',
    });
    if (ok) await sealAction(() => api.suiviSealSave({ id: s.id, state: back }), 'Validation annulée');
  };

  const removeSeal = async (s: SuiviFicheSeal) => {
    const ok = await confirm({
      title: `Retirer « ${s.title} » de sa fiche ?`,
      text:
        s.source === 'joueur' && s.state === 'valide'
          ? `Le sceau quitte la fiche, mais ${row.name} le garde coché dans ses sceaux maîtrisés. S’il le décoche puis le recoche, il reviendra ici.`
          : `Le sceau et ses ${narr(s.narrations)} sont effacés de la fiche.`,
      confirm: 'Retirer',
      danger: true,
    });
    if (ok) await sealAction(() => api.suiviSealDelete(s.id), 'Sceau retiré de la fiche');
  };

  // un sceau coché par le joueur devient un sceau validé par un MJ : il ne dépend plus de la coche
  const confirmChecked = (s: SuiviFicheSeal) =>
    sealAction(() => api.suiviSealSave({ id: s.id, source: 'mj' }), `${s.title} confirmé : il reste sur la fiche même si le joueur le décoche`);

  const removeRow = async () => {
    const ok = await confirm({
      title: `Retirer ${row.name} du tableau ?`,
      text: `${row.member_id ? 'Son compte n’est pas touché. ' : ''}Cette fiche (sceaux validés, narrations, notes) est effacée.`,
      confirm: 'Retirer',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.suiviDelete(row.id);
      toast(`${row.name} retiré du tableau`);
      navigate('/conclave/suivi');
    } catch (e) {
      toast(errText(e), 'error');
    }
  };

  const changeRank = async (rank: number | null) => {
    if (row.member_id) {
      if (!rank) return;
      const ok = await confirm({
        title: `Passer ${row.name} au cercle ${rank} ?`,
        text: 'C’est le cercle de son compte : les fiches qu’il peut lire changent tout de suite.',
        confirm: `Cercle ${rank}`,
      });
      if (!ok) return;
    }
    await actions.save(row, { rank }, rank ? `${row.name} → cercle ${rank}` : undefined);
  };

  const link = async () => {
    const m = data.members.find((x) => x.id === linkTo);
    if (!m) return;
    const ok = await confirm({
      title: `Lier cette ligne au compte ${m.name} ?`,
      text: m.in_suivi
        ? `${m.name} a déjà sa ligne dans le tableau : les deux sont fusionnées (sceaux, narrations et notes réunis ici).`
        : 'La ligne prend le nom, le cercle et le village du compte.',
      confirm: 'Lier au compte',
    });
    if (ok) await sealAction(() => api.suiviLink(row.id, m.id), `Ligne liée au compte ${m.name}`);
  };

  return (
    <div className="console">
      <header className="page-head">
        <p className="crumb">
          <Link to="/conclave/suivi">← Tableau de suivi</Link> · <Link to="/conclave/suivi/fiches">Fiches des MJ</Link>
        </p>
        <p className="kicker">Fiche de suivi · réservée au Conclave</p>
        {renaming === null ? (
          <h1 className="fiche-name">
            {row.name}
            {!row.member_id && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setRenaming(row.name)}>
                Renommer
              </button>
            )}
          </h1>
        ) : (
          <form
            className="fiche-rename"
            onSubmit={(e) => {
              e.preventDefault();
              const name = renaming.trim();
              setRenaming(null);
              if (name && name !== row.name) void actions.save(row, { name }, `Renommé : ${name}`);
            }}
          >
            <input value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={80} required autoFocus aria-label="Nouveau nom" />
            <button type="submit" className="btn btn--red btn--sm">
              Enregistrer
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setRenaming(null)}>
              Annuler
            </button>
          </form>
        )}
        <p className="muted">
          {row.account === 'none'
            ? 'Sans compte sur le site.'
            : row.account === 'inactive'
              ? 'Compte du site pas encore activé.'
              : 'Compte du site actif.'}{' '}
          {mj ? `Suivi par ${mj.name}.` : 'Pas encore de MJ.'} Le joueur ne voit jamais cette fiche.
        </p>
      </header>

      <section className="panel fiche-fields">
        <label className="fiche-field">
          <span>Statut</span>
          <StatusSelect value={row.status} label="Statut" disabled={busy} onChange={(status) => actions.save(row, { status }, `Statut : ${STATUS_LABEL[status].toLowerCase()}`)} />
        </label>
        <label className="fiche-field">
          <span>Village</span>
          <VillageSelect value={row.village_id} villages={options.villages} label="Village" disabled={busy} onChange={(village_id) => actions.save(row, { village_id }, 'Village enregistré')} />
        </label>
        <label className="fiche-field">
          <span>Cercle</span>
          <RankSelect value={row.rank} label="Cercle" allowNone={!row.member_id} disabled={busy} onChange={changeRank} />
        </label>
        <label className="fiche-field">
          <span>MJ</span>
          <MjSelect value={row.mj_id} mjs={options.mjs} label="MJ" disabled={busy} onChange={(mj_id) => actions.save(row, { mj_id }, 'MJ enregistré')} />
        </label>
      </section>

      <div className="stats stats--3">
        <div className="stat">
          <b>{done.length}</b>
          <span>sceau{done.length > 1 ? 'x' : ''} validé{done.length > 1 ? 's' : ''}</span>
        </div>
        <div className="stat">
          <b>{row.narrations_total}</b>
          <span>narration{row.narrations_total > 1 ? 's' : ''} faite{row.narrations_total > 1 ? 's' : ''}</span>
        </div>
        <div className="stat">
          <b>{cur ? cur.narrations : '—'}</b>
          <span>{cur ? `sur ${cur.title}` : 'aucun sceau en cours'}</span>
        </div>
      </div>

      <section className="panel">
        <div className="panel__row">
          <h2 className="panel__title">Sceau en cours</h2>
          {!editingSeal && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditingSeal(true)}>
              {cur ? 'Changer de sceau' : 'Choisir le sceau'}
            </button>
          )}
        </div>
        {editingSeal && (
          <div className="fiche-seal-edit">
            <SealEditor
              seals={options.seals}
              initial={cur?.title ?? ''}
              label="Sceau en cours"
              onCommit={(seal) => {
                setEditingSeal(false);
                void actions.save(row, { seal }, seal ? `Sceau en cours : ${seal.label}` : 'Plus de sceau en cours');
              }}
              onCancel={() => setEditingSeal(false)}
            />
            <p className="muted small">Entrée pour enregistrer, Échap pour annuler. Un sceau qui a déjà des narrations est gardé de côté.</p>
          </div>
        )}
        {cur ? (
          <>
            <p className="fiche-current">
              <b>{seen(cur)}</b> <span className="narr-badge">{narr(cur.narrations)}</span>{' '}
              <small className="muted">commencé le {formatDate(cur.started_at)}</small>
            </p>
            {cur.player_checked && <p className="fiche-checked">✓ {row.name} l’a déjà coché dans ses sceaux maîtrisés.</p>}
            {row.current?.slotted && !row.current.has_slot && (
              <p className="notice notice--warn">
                Ce sceau demande un slot et aucun n’est attribué à {row.name}. <Link to="/conclave/slots">Voir les slots</Link>
              </p>
            )}
            <div className="mj-row__btns">
              <button type="button" className="btn btn--red btn--sm" disabled={busy} onClick={() => actions.narration(row, 1)}>
                Narration validée <b>+1</b>
              </button>
              <button type="button" className="btn btn--ghost btn--sm btn--double" disabled={busy} onClick={() => actions.narration(row, 2)}>
                Narration compte double <b>+2</b>
              </button>
              <button type="button" className="btn btn--ghost btn--sm btn--ok" disabled={busy} onClick={() => actions.validate(row)}>
                ✓ Sceau validé
              </button>
            </div>
            {cur.log.length > 0 && (
              <ol className="narr-log">
                {cur.log.map((n) => (
                  <li key={n.id}>
                    <span className={`narr-log__value${n.value === 2 ? ' is-double' : ''}`}>+{n.value}</span>
                    <span>
                      {n.value === 2 ? 'Narration qui compte double' : 'Narration validée'} par <b>{n.mj ?? 'un ancien MJ'}</b>
                    </span>
                    <small title={formatDate(n.created_at, true)}>{timeAgo(n.created_at)}</small>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-label="Annuler cette narration"
                      title="Annuler cette narration"
                      onClick={async () => {
                        if (await confirm({ title: 'Annuler cette narration ?', text: `Elle valait ${n.value}.`, confirm: 'Annuler la narration' }))
                          await sealAction(() => api.suiviNarrationDelete(n.id), 'Narration annulée');
                      }}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {cur.extra !== 0 && <p className="muted small">Dont {cur.extra} narration(s) comptée(s) à la main.</p>}
          </>
        ) : (
          !editingSeal && <p className="muted">Aucun sceau en cours. Choisis le sceau qu’il apprend pour compter ses narrations.</p>
        )}
      </section>

      <section className="panel">
        <div className="panel__row">
          <h2 className="panel__title">Sceaux validés · {done.length}</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAdding(row)}>
            + Ajouter un sceau validé
          </button>
        </div>
        {checked > 0 && (
          <p className="muted small">
            {checked === 1 ? '1 sceau coché' : `${checked} sceaux cochés`} par {row.name} dans ses sceaux maîtrisés, sans validation d’un MJ.
            « Confirmer » le garde sur la fiche même s’il le décoche ensuite.
          </p>
        )}
        {done.length === 0 ? (
          <p className="muted">Aucun sceau validé pour l’instant. Ceux que le joueur coche dans ses sceaux maîtrisés arrivent ici.</p>
        ) : (
          <ul className="fiche-seals">
            {done.map((s) => (
              <li key={s.id} className={s.source === 'joueur' ? 'is-checked' : undefined}>
                <div className="fiche-seals__title">
                  <b>{seen(s)}</b>
                  <small className="muted">
                    {s.source === 'joueur' ? (
                      <>coché par le joueur le {formatDate(s.validated_at)}</>
                    ) : (
                      <>
                        validé le {formatDate(s.validated_at)}
                        {s.validated_by ? ` par ${s.validated_by}` : ''}
                      </>
                    )}
                  </small>
                </div>
                <CountEditor seal={s} onSave={(n) => void sealAction(() => api.suiviSealSave({ id: s.id, narrations: n }), 'Narrations corrigées')} />
                <div className="fiche-seals__actions">
                  {s.source === 'joueur' ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm btn--ok"
                      title="Le sceau reste sur la fiche même si le joueur le décoche"
                      onClick={() => void confirmChecked(s)}
                    >
                      ✓ Confirmer
                    </button>
                  ) : (
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => unvalidate(s)}>
                      Annuler la validation
                    </button>
                  )}
                  <button type="button" className="icon-btn icon-btn--sm" aria-label={`Retirer ${s.title}`} title="Retirer de la fiche" onClick={() => removeSeal(s)}>
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {aside.length > 0 && (
        <section className="panel">
          <h2 className="panel__title">Commencés puis laissés de côté</h2>
          <ul className="fiche-seals">
            {aside.map((s) => (
              <li key={s.id}>
                <div className="fiche-seals__title">
                  <b>{seen(s)}</b>
                  <small className="muted">{s.source === 'joueur' ? 'décoché par le joueur' : `commencé le ${formatDate(s.started_at)}`}</small>
                </div>
                <span className="narr-badge">{narr(s.narrations)}</span>
                <div className="fiche-seals__actions">
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={!!cur}
                    title={cur ? 'Un autre sceau est en cours' : 'Reprendre ce sceau'}
                    onClick={() => void sealAction(() => api.suiviSealSave({ id: s.id, state: 'en_cours' }), 'Sceau repris')}
                  >
                    Reprendre
                  </button>
                  <button type="button" className="icon-btn icon-btn--sm" aria-label={`Retirer ${s.title}`} title="Retirer de la fiche" onClick={() => removeSeal(s)}>
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel">
        <h2 className="panel__title">Notes des MJ</h2>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void actions.save(row, { notes }, 'Notes enregistrées');
          }}
        >
          <label className="field">
            <span>Visibles du Conclave seulement</span>
            <textarea rows={4} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Points à travailler, accords passés…" />
          </label>
          <div className="form-actions">
            <button type="submit" className="btn btn--ghost btn--sm" disabled={busy || notes === row.notes}>
              Enregistrer les notes
            </button>
          </div>
        </form>
      </section>

      {data.slots.length > 0 && (
        <section className="panel">
          <h2 className="panel__title">Slots</h2>
          <ul className="fiche-slots">
            {data.slots.map((s) => (
              <li key={s.slug}>
                <Link to={`/${s.slug}`}>{s.title}</Link> <span className="muted">· {s.village}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!row.member_id && data.members.length > 0 && (
        <section className="panel">
          <h2 className="panel__title">Lier à un compte du site</h2>
          <p className="muted small">Pour une personne inscrite sous un autre nom (faute de frappe, nom changé…).</p>
          <div className="inline-form">
            <select value={linkTo} onChange={(e) => setLinkTo(e.target.value)} aria-label="Compte à lier">
              <option value="">Choisir un compte…</option>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · cercle {m.rank}
                  {m.in_suivi ? ' · déjà dans le tableau (fusion)' : ''}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn--ghost btn--sm" disabled={!linkTo} onClick={link}>
              Lier au compte
            </button>
          </div>
        </section>
      )}

      <p className="fiche-danger">
        <button type="button" className="btn btn--ghost btn--sm btn--danger-text" onClick={removeRow}>
          Retirer {row.name} du tableau
        </button>
      </p>

      <AddValidatedModal row={adding} seals={options.seals} onClose={() => setAdding(null)} onSaved={() => void load()} />
    </div>
  );
}
