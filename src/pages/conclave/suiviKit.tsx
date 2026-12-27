// Pièces communes du tableau de suivi, des fiches des MJ et de la fiche d'un élève.
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { NavLink } from 'react-router-dom';
import {
  api,
  type SuiviData,
  type SuiviMj,
  type SuiviPatch,
  type SuiviRow,
  type SuiviSealInput,
  type SuiviSealOption,
  type SuiviStatus,
  type SuiviVillage,
} from '../../lib/api';
import { normalize, RANKS } from '../../lib/format';
import { Modal, useConfirm, useToast } from '../../components/ui';

export const STATUSES: SuiviStatus[] = ['actif', 'pause', 'inactif'];
export const STATUS_LABEL: Record<SuiviStatus, string> = { actif: 'Actif', pause: 'En pause', inactif: 'Inactif' };

export const narr = (n: number) => `${n} narration${n > 1 ? 's' : ''}`;
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Texte lisible (clair ou foncé) sur un fond de couleur #rrggbb */
export function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return '#fff';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#16121a' : '#fff';
}

export const villageStyle = (v: SuiviVillage | null | undefined): CSSProperties | undefined =>
  v ? { backgroundColor: v.color, color: inkOn(v.color), borderColor: v.color } : undefined;

const MJ_PALETTE = ['#e5484d', '#5cb8ff', '#b8a6ea', '#f5a524', '#3ccfa3', '#f472b6', '#a3e635', '#94a3b8'];

/** Couleur d'un MJ : la sienne, sinon une couleur stable tirée de son identifiant */
export function mjColor(mj: Pick<SuiviMj, 'id' | 'color'> | null | undefined): string {
  if (!mj) return '#5f5954';
  if (mj.color) return mj.color;
  let h = 0;
  for (const ch of mj.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return MJ_PALETTE[h % MJ_PALETTE.length];
}

export const mjStyle = (mj: SuiviMj | null | undefined): CSSProperties | undefined => {
  if (!mj) return undefined;
  const c = mjColor(mj);
  return { borderColor: c, backgroundColor: `${c}26`, ['--dot' as string]: c };
};

export function VillagePill({ village }: { village?: SuiviVillage | null }) {
  if (!village) return <span className="vpill vpill--none">Sans village</span>;
  return (
    <span className="vpill" style={villageStyle(village)}>
      {village.name}
    </span>
  );
}

export function MjPill({ mj }: { mj?: SuiviMj | null }) {
  if (!mj) return <span className="mjpill mjpill--none">Sans MJ</span>;
  return (
    <span className="mjpill" style={mjStyle(mj)}>
      {mj.name}
    </span>
  );
}

export function StatusPill({ status }: { status: SuiviStatus }) {
  return <span className={`spill spill--${status}`}>{STATUS_LABEL[status]}</span>;
}

// ---------------------------------------------------------------------------
// Listes déroulantes en pastilles
// ---------------------------------------------------------------------------
export function StatusSelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: SuiviStatus;
  onChange: (s: SuiviStatus) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <select
      className={`pill-select spill--${value}`}
      value={value}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as SuiviStatus)}
    >
      {STATUSES.map((s) => (
        <option key={s} value={s}>
          {STATUS_LABEL[s]}
        </option>
      ))}
    </select>
  );
}

export function VillageSelect({
  value,
  villages,
  onChange,
  label,
  disabled,
}: {
  value: number | null;
  villages: SuiviVillage[];
  onChange: (id: number | null) => void;
  label: string;
  disabled?: boolean;
}) {
  const v = villages.find((x) => x.id === value) ?? null;
  return (
    <select
      className={`pill-select${v ? '' : ' pill-select--empty'}`}
      style={villageStyle(v)}
      value={value ?? ''}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">Sans village</option>
      {villages.map((x) => (
        <option key={x.id} value={x.id}>
          {x.name}
        </option>
      ))}
    </select>
  );
}

export function MjSelect({
  value,
  mjs,
  onChange,
  label,
  disabled,
}: {
  value: string | null;
  mjs: SuiviMj[];
  onChange: (id: string | null) => void;
  label: string;
  disabled?: boolean;
}) {
  const mj = mjs.find((x) => x.id === value) ?? null;
  return (
    <select
      className={`pill-select pill-select--mj${mj ? '' : ' pill-select--empty'}`}
      style={mjStyle(mj)}
      value={value ?? ''}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">Sans MJ</option>
      {mjs
        .filter((x) => x.is_conclave || x.id === value)
        .map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
    </select>
  );
}

export function RankSelect({
  value,
  onChange,
  label,
  allowNone,
  disabled,
}: {
  value: number | null;
  onChange: (r: number | null) => void;
  label: string;
  allowNone?: boolean;
  disabled?: boolean;
}) {
  return (
    <select
      className={`pill-select pill-select--rank${value ? '' : ' pill-select--empty'}`}
      value={value ?? ''}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      {(allowNone || !value) && <option value="">?</option>}
      {RANKS.map((r) => (
        <option key={r} value={r}>
          Cercle {r}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Sceaux : saisie avec la liste des fiches du grimoire
// ---------------------------------------------------------------------------
/** Nom saisi → une fiche du site si le titre correspond, sinon un nom libre (null : aucun) */
export function resolveSeal(text: string, seals: SuiviSealOption[]): SuiviSealInput | null {
  const t = text.trim();
  if (!t) return null;
  const k = normalize(t);
  const hit = seals.find((s) => normalize(s.title) === k);
  return hit ? { page_id: hit.id, label: hit.title } : { label: t };
}

export function SealDatalist({ id, seals }: { id: string; seals: SuiviSealOption[] }) {
  return (
    <datalist id={id}>
      {seals.map((s) => (
        <option key={s.id} value={s.title}>
          {`${s.category}${s.slotted ? ' · slot' : ''}${s.hidden ? ' · brouillon' : ''}`}
        </option>
      ))}
    </datalist>
  );
}

/** Champ de formulaire contrôlé pour un sceau */
export function SealField({
  value,
  onChange,
  seals,
  placeholder = 'Nom du sceau',
  label,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  seals: SuiviSealOption[];
  placeholder?: string;
  label?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <>
      <input
        list={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        autoFocus={autoFocus}
        maxLength={160}
      />
      <SealDatalist id={id} seals={seals} />
    </>
  );
}

/** Édition sur place du sceau en cours : Entrée ou sortie du champ enregistre, Échap annule */
export function SealEditor({
  seals,
  initial,
  onCommit,
  onCancel,
  label,
}: {
  seals: SuiviSealOption[];
  initial: string;
  onCommit: (seal: SuiviSealInput | null) => void;
  onCancel: () => void;
  label: string;
}) {
  const id = useId();
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save && normalize(v.trim()) !== normalize(initial.trim())) onCommit(resolveSeal(v, seals));
    else onCancel();
  };
  return (
    <span className="seal-editor">
      <input
        list={id}
        value={v}
        autoFocus
        aria-label={label}
        placeholder="Nom du sceau (vide : aucun)"
        maxLength={160}
        autoComplete="off"
        onChange={(e) => setV(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
          }
        }}
      />
      <SealDatalist id={id} seals={seals} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// En-tête et onglets
// ---------------------------------------------------------------------------
export function SuiviHead({ title, text }: { title: string; text: string }) {
  const tab = ({ isActive }: { isActive: boolean }) => `tab${isActive ? ' is-on' : ''}`;
  return (
    <>
      <header className="page-head">
        <p className="kicker">Console du Conclave</p>
        <h1>{title}</h1>
        <p className="muted">{text}</p>
      </header>
      <nav className="tabs">
        <NavLink to="/conclave/suivi" end className={tab}>
          Tableau de suivi
        </NavLink>
        <NavLink to="/conclave/suivi/fiches" className={tab}>
          Fiches des MJ
        </NavLink>
      </nav>
    </>
  );
}

// ---------------------------------------------------------------------------
// Données et actions
// ---------------------------------------------------------------------------
export function useSuivi() {
  const [data, setData] = useState<SuiviData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.suivi());
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // une action renvoie la ligne à jour : on la remplace sans tout recharger
  const setRow = useCallback(
    (row: SuiviRow) =>
      setData((d) =>
        d
          ? {
              ...d,
              rows: d.rows.some((r) => r.id === row.id) ? d.rows.map((r) => (r.id === row.id ? row : r)) : [...d.rows, row],
              members: d.members.filter((m) => m.id !== row.member_id),
            }
          : d,
      ),
    [],
  );
  return { data, error, load, setRow };
}

/** Qui suit l'élève, quand ce n'est pas le MJ connecté (fiches des autres) : on demande confirmation */
export type Guard = { mjName: string | null } | null;

const guardText = (row: SuiviRow, g: Guard) =>
  g ? (g.mjName ? ` ${row.name} est suivi par ${g.mjName}, pas par toi.` : ` ${row.name} n’a pas de MJ.`) : '';

export function useSuiviActions(setRow: (row: SuiviRow) => void) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<number | null>(null);

  const run = useCallback(
    async (rowId: number, fn: () => Promise<void>) => {
      setBusy(rowId);
      try {
        await fn();
      } catch (e) {
        toast(errText(e), 'error');
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );

  const narration = (row: SuiviRow, value: 1 | 2, guard: Guard = null) =>
    run(row.id, async () => {
      const what = value === 2 ? 'Narration qui compte double' : 'Narration validée';
      if (guard && !(await confirm({ title: `${what} pour ${row.name} ?`, text: guardText(row, guard).trim(), confirm: what })))
        return;
      const r = await api.suiviNarration(row.id, value);
      setRow(r.row);
      toast(`${value === 2 ? 'Narration double (+2)' : 'Narration validée (+1)'} · ${row.name} : ${narr(r.row.current?.narrations ?? 0)}`, 'ok', {
        label: 'Annuler',
        run: () =>
          void api
            .suiviNarrationDelete(r.narration_id)
            .then((x) => {
              setRow(x.row);
              toast(`Narration annulée · ${row.name}`, 'info');
            })
            .catch((e) => toast(errText(e), 'error')),
      });
    });

  const validate = (row: SuiviRow, guard: Guard = null) =>
    run(row.id, async () => {
      const cur = row.current;
      if (!cur) return;
      const ok = await confirm({
        title: `Valider « ${cur.title} » pour ${row.name} ?`,
        text: `${narr(cur.narrations)} sur ce sceau. Il passe dans ses sceaux validés.${
          cur.slotted && !cur.has_slot ? ' Attention : ce sceau demande un slot et aucun ne lui est attribué.' : ''
        }${guardText(row, guard)}`,
        confirm: 'Sceau validé',
      });
      if (!ok) return;
      const r = await api.suiviValidate(row.id);
      setRow(r.row);
      toast(`${r.title} validé pour ${row.name}`, 'ok', {
        label: 'Annuler',
        run: () =>
          void api
            .suiviSealSave({ id: r.seal_id, state: 'en_cours' })
            .then((x) => {
              setRow(x.row);
              toast(`Validation annulée · ${row.name}`, 'info');
            })
            .catch((e) => toast(errText(e), 'error')),
      });
    });

  const save = (row: SuiviRow, patch: SuiviPatch, okText?: string) =>
    run(row.id, async () => {
      setRow(await api.suiviSave({ ...patch, id: row.id }));
      if (okText) toast(okText);
    });

  return { busy, narration, validate, save };
}

// ---------------------------------------------------------------------------
// Couleur : enregistrée une demi-seconde après le dernier changement
// ---------------------------------------------------------------------------
export function ColorInput({ value, onCommit, label }: { value: string; onCommit: (c: string) => void; label: string }) {
  const [v, setV] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => setV(value), [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <input
      type="color"
      className="color-input"
      value={v}
      aria-label={label}
      title={label}
      onChange={(e) => {
        const c = e.target.value;
        setV(c);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => onCommit(c), 500);
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Ajout d'un sceau validé (validé avant le site, ou oublié)
// ---------------------------------------------------------------------------
const today = () => new Date().toISOString().slice(0, 10);

export function AddValidatedModal({
  row,
  seals,
  onClose,
  onSaved,
}: {
  row: SuiviRow | null;
  seals: SuiviSealOption[];
  onClose: () => void;
  onSaved: (row: SuiviRow) => void;
}) {
  const toast = useToast();
  const [seal, setSeal] = useState('');
  const [count, setCount] = useState('');
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSeal('');
    setCount('');
    setDate(today());
    setError(null);
  }, [row?.id]);
  if (!row) return <Modal open={false} onClose={onClose} title="" />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const s = resolveSeal(seal, seals);
    if (!s) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.suiviSealSave({
        suivi_id: row.id,
        ...s,
        ...(count.trim() !== '' ? { narrations: Math.max(0, Number(count) || 0) } : {}),
        validated_at: date || today(),
      });
      toast(`${s.label} ajouté aux sceaux validés de ${row.name}`);
      onSaved(r.row);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Sceau validé pour ${row.name}`} kicker="Fiche de suivi">
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Sceau</span>
          <SealField value={seal} onChange={setSeal} seals={seals} autoFocus />
        </label>
        <div className="field-row">
          <label className="field">
            <span>Narrations faites (facultatif)</span>
            <input type="number" min={0} max={999} value={count} onChange={(e) => setCount(e.target.value)} placeholder="ex. 3" />
          </label>
          <label className="field">
            <span>Validé le</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} max={today()} />
          </label>
        </div>
        <p className="muted small">Si c’est le sceau qu’il apprend en ce moment, il est validé avec ses narrations.</p>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" className="btn btn--red" disabled={busy || !seal.trim()}>
            Ajouter aux sceaux validés
          </button>
        </div>
      </form>
    </Modal>
  );
}
