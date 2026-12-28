-- =====================================================================
--  修  Migration 017 — Les sceaux cochés « je maîtrise » arrivent sur la fiche de suivi
-- ---------------------------------------------------------------------
--  À exécuter UNE FOIS dans Supabase → SQL Editor (après la 016).
--  Peut être relancée sans risque.
--  · Un joueur qui coche « Je maîtrise ce sceau » (sur la fiche du grimoire ou dans
--    Mes sceaux maîtrisés) le retrouve dans les sceaux validés de sa fiche de suivi,
--    marqué « coché par le joueur ». S'il le décoche, le sceau repart de la fiche.
--  · Le sceau qu'il apprend avec un MJ reste en cours : la fiche signale seulement qu'il l'a coché.
--    Quand le MJ le valide, la ligne « coché par le joueur » se fond dans la sienne.
--  · Un MJ peut confirmer un sceau coché : il ne dépend plus alors de la coche.
--  · Les fiches restent réservées au Conclave. Les coches des membres du Conclave ne vont
--    sur aucune fiche et restent visibles d'eux seuls.
--  · Premier passage : les coches déjà faites arrivent sur les fiches.
-- =====================================================================

-- ---------------------------------------------------------------------
--  Coches → fiche de suivi
-- ---------------------------------------------------------------------
-- Un sceau coché (p_on) ou décoché par un joueur : sa fiche de suivi suit.
-- Coché : il entre dans ses sceaux validés, marqué « coché par le joueur », sauf s'il y est
-- déjà ou s'il est son sceau en cours (le MJ garde la main sur un apprentissage en cours).
-- Un sceau laissé de côté revient avec ses narrations.
-- Décoché : la ligne « coché par le joueur » repart, ou reste de côté si elle a des narrations.
create or replace function fuin.suivi_mastery_sync(p_member_id uuid, p_page_id integer, p_on boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_member fuin.members;
  v_sid    integer;
  v_page   fuin.pages;
  v_at     timestamptz;
  x        fuin.suivi_seals;
begin
  select * into v_member from fuin.members where id = p_member_id;
  if v_member.id is null or v_member.is_conclave then return; end if;
  select id into v_sid from fuin.suivi where member_id = p_member_id;
  if v_sid is null then return; end if;
  if p_on then
    select * into v_page from fuin.pages where id = p_page_id and kind = 'seal';
    if v_page.id is null then return; end if;
    if exists (select 1 from fuin.suivi_seals y
                where y.suivi_id = v_sid and y.page_id = p_page_id and y.state in ('valide', 'en_cours')) then
      return;
    end if;
    v_at := coalesce((select w.created_at from fuin.masteries w where w.member_id = p_member_id and w.page_id = p_page_id), now());
    -- un sceau laissé de côté (recoché, ou commencé avec un MJ) revient avec ses narrations
    select * into x from fuin.suivi_seals y
     where y.suivi_id = v_sid and y.page_id = p_page_id and y.state = 'abandonne'
     order by (y.source = 'joueur') desc, y.started_at desc, y.id desc limit 1;
    if x.id is not null then
      update fuin.suivi_seals
         set state = 'valide', source = 'joueur', validated_at = v_at, validated_by = null
       where id = x.id;
    else
      insert into fuin.suivi_seals(suivi_id, page_id, label, state, started_at, validated_at, source)
      values (v_sid, p_page_id, coalesce(nullif(left(btrim(v_page.title), 160), ''), 'Sceau ' || p_page_id),
              'valide', v_at, v_at, 'joueur');
    end if;
  else
    for x in select * from fuin.suivi_seals y
              where y.suivi_id = v_sid and y.page_id = p_page_id and y.state = 'valide' and y.source = 'joueur' loop
      if x.extra = 0 and not exists (select 1 from fuin.suivi_narrations n where n.seal_id = x.id) then
        delete from fuin.suivi_seals where id = x.id;
      else
        update fuin.suivi_seals set state = 'abandonne', validated_at = null, validated_by = null where id = x.id;
      end if;
    end loop;
  end if;
  update fuin.suivi set updated_at = now() where id = v_sid;
end $$;

-- Tous les sceaux cochés d'un compte (quand il entre dans le tableau de suivi)
create or replace function fuin.suivi_mastery_sync_all(p_member_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  for r in select w.page_id from fuin.masteries w where w.member_id = p_member_id order by w.created_at, w.page_id loop
    perform fuin.suivi_mastery_sync(p_member_id, r.page_id, true);
  end loop;
end $$;

-- Sur une fiche, un sceau validé par un MJ absorbe la ligne « coché par le joueur » du même
-- sceau (ses éventuelles narrations passent sur la ligne du MJ)
create or replace function fuin.suivi_absorb_checked(p_suivi_id integer) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select y.id as checked_id, y.extra as checked_extra,
           (select min(z.id) from fuin.suivi_seals z
             where z.suivi_id = p_suivi_id and z.page_id = y.page_id
               and z.state = 'valide' and z.source = 'mj') as keep_id
      from fuin.suivi_seals y
     where y.suivi_id = p_suivi_id and y.page_id is not null and y.state = 'valide' and y.source = 'joueur'
  loop
    continue when r.keep_id is null;
    update fuin.suivi_narrations set seal_id = r.keep_id where seal_id = r.checked_id;
    update fuin.suivi_seals set extra = extra + r.checked_extra where id = r.keep_id;
    delete from fuin.suivi_seals where id = r.checked_id;
  end loop;
end $$;

create or replace function fuin.masteries_to_suivi() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform fuin.suivi_mastery_sync(new.member_id, new.page_id, true);
    return new;
  end if;
  perform fuin.suivi_mastery_sync(old.member_id, old.page_id, false);
  return old;
end $$;

-- Origine d'un sceau validé : un MJ, ou la coche du joueur. Au premier passage,
-- les coches déjà faites arrivent sur les fiches.
do $$
declare r record;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'fuin' and table_name = 'suivi_seals' and column_name = 'source') then
    alter table fuin.suivi_seals add column source text not null default 'mj';
    alter table fuin.suivi_seals add constraint suivi_seals_source_check check (source in ('mj', 'joueur'));
    for r in select distinct w.member_id from fuin.masteries w loop
      perform fuin.suivi_mastery_sync_all(r.member_id);
    end loop;
  end if;
end $$;

drop trigger if exists masteries_to_suivi on fuin.masteries;
create trigger masteries_to_suivi after insert or delete on fuin.masteries
  for each row execute function fuin.masteries_to_suivi();

-- Un sceau effacé du grimoire emporte les coches des joueurs : leurs lignes « coché par le joueur »
-- partent avec lui, sauf celles où un MJ a compté des narrations (elles gardent le nom du sceau)
create or replace function fuin.pages_gone_suivi() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from fuin.suivi_seals x
   where x.page_id = old.id and x.source = 'joueur' and x.state = 'valide' and x.extra = 0
     and not exists (select 1 from fuin.suivi_narrations n where n.seal_id = x.id);
  return old;
end $$;

drop trigger if exists pages_gone_suivi on fuin.pages;
create trigger pages_gone_suivi before delete on fuin.pages
  for each row execute function fuin.pages_gone_suivi();

-- ---------------------------------------------------------------------
--  Fonctions du suivi qui connaissent maintenant les sceaux cochés
-- ---------------------------------------------------------------------
-- Une ligne du tableau, telle que la console l'affiche
create or replace function fuin.suivi_json(s fuin.suivi) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id,
    'member_id', s.member_id,
    'name', coalesce(mb.display_name, s.name),
    'rank', case when mb.id is null then s.rank else mb.rank end,
    'village_id', case when mb.id is null then s.village_id else mb.village_id end,
    'is_conclave', coalesce(mb.is_conclave, false),
    'account', case when mb.id is null then 'none' when mb.password_hash is null then 'inactive' else 'active' end,
    'status', s.status,
    'mj_id', s.mj_id,
    'notes', s.notes,
    'current', (
      select jsonb_build_object(
        'id', c.id, 'page_id', c.page_id, 'slug', p.slug, 'title', coalesce(p.title, c.label),
        'slotted', p.id is not null and fuin.is_slotted(p.id),
        'has_slot', exists (select 1 from fuin.slot_assignments a where a.page_id = c.page_id and a.member_id = s.member_id),
        'started_at', c.started_at,
        'narrations', fuin.suivi_seal_narrations(c),
        'last_at', (select max(n.created_at) from fuin.suivi_narrations n where n.seal_id = c.id),
        'player_checked', exists (select 1 from fuin.masteries w join fuin.members wm on wm.id = w.member_id
                                   where w.member_id = s.member_id and w.page_id = c.page_id and not wm.is_conclave))
        from fuin.suivi_seals c
        left join fuin.pages p on p.id = c.page_id
       where c.suivi_id = s.id and c.state = 'en_cours'),
    'validated', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id, 'page_id', v.page_id, 'slug', p.slug, 'title', coalesce(p.title, v.label),
        'validated_at', v.validated_at, 'narrations', fuin.suivi_seal_narrations(v), 'source', v.source)
        order by v.validated_at nulls first, v.id)
        from fuin.suivi_seals v
        left join fuin.pages p on p.id = v.page_id
       where v.suivi_id = s.id and v.state = 'valide'), '[]'::jsonb),
    'narrations_total', (select coalesce(sum(fuin.suivi_seal_narrations(x)), 0) from fuin.suivi_seals x where x.suivi_id = s.id),
    'created_at', s.created_at,
    'updated_at', s.updated_at
  )
  from (select 1) as one
  left join fuin.members mb on mb.id = s.member_id
$$;

-- Place un compte dans le tableau de suivi : sa ligne s'il en a une, sinon la ligne sans compte
-- qui porte déjà son nom (importée du tableur), sinon une nouvelle ligne. Renvoie l'id de la ligne.
create or replace function fuin.suivi_attach(p_member fuin.members, p_mj_id uuid default null) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id  integer;
  v_row fuin.suivi;
begin
  select id into v_id from fuin.suivi where member_id = p_member.id;
  if v_id is not null then
    if p_mj_id is not null then
      update fuin.suivi set mj_id = p_mj_id, updated_at = now() where id = v_id;
    end if;
    return v_id;
  end if;
  select * into v_row from fuin.suivi
   where member_id is null and fuin.name_key(name) = p_member.login_key
   order by id limit 1;
  if v_row.id is not null then
    update fuin.members set village_id = coalesce(village_id, v_row.village_id) where id = p_member.id;
    update fuin.suivi
       set member_id = p_member.id, status = 'actif', mj_id = coalesce(p_mj_id, mj_id),
           village_id = null, rank = null, updated_at = now()
     where id = v_row.id;
    perform fuin.suivi_mastery_sync_all(p_member.id);
    return v_row.id;
  end if;
  insert into fuin.suivi(member_id, mj_id) values (p_member.id, p_mj_id) returning id into v_id;
  perform fuin.suivi_mastery_sync_all(p_member.id);
  return v_id;
end $$;

-- Ajoute (sans id) ou modifie une ligne. Seules les clés présentes changent :
-- member_id | name, status, mj_id, village_id, rank, notes, seal ({page_id} | {label} | null).
-- Pour un compte du site, village et cercle sont ceux du compte (le cercle ouvre les fiches).
create or replace function public.fuin_suivi_save(p_token text, p_row jsonb)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m         fuin.members;
  s         fuin.suivi;
  v_member  fuin.members;
  v_id      integer := nullif(p_row ->> 'id', '')::integer;
  v_new     boolean := false;
  v_changes jsonb := '{}'::jsonb;
  v_status  text;
  v_mj      uuid;
  v_vid     integer;
  v_old_vid integer;
  v_rank    integer;
  v_seal    jsonb;
begin
  m := fuin.require_conclave(p_token);
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    perform fuin.fail('FU422', 'Ligne invalide.');
  end if;

  if v_id is null then
    if nullif(p_row ->> 'member_id', '') is not null then
      select * into v_member from fuin.members where id = (p_row ->> 'member_id')::uuid;
      if not found then perform fuin.fail('FU404', 'Shinobi introuvable.'); end if;
    else
      if length(btrim(coalesce(p_row ->> 'name', ''))) = 0 then
        perform fuin.fail('FU422', 'Le nom est obligatoire.');
      end if;
      -- un compte du site porte ce nom : la ligne lui est liée
      select * into v_member from fuin.members where login_key = fuin.name_key(p_row ->> 'name');
      if not found and exists (select 1 from fuin.suivi x
                                where x.member_id is null and fuin.name_key(x.name) = fuin.name_key(p_row ->> 'name')) then
        perform fuin.fail('FU409', 'Cette personne est déjà dans le tableau.');
      end if;
    end if;
    if v_member.id is not null then
      if exists (select 1 from fuin.suivi x where x.member_id = v_member.id) then
        perform fuin.fail('FU409', v_member.display_name || ' est déjà dans le tableau.');
      end if;
      insert into fuin.suivi(member_id) values (v_member.id) returning * into s;
      perform fuin.suivi_mastery_sync_all(v_member.id);
    else
      insert into fuin.suivi(name) values (left(btrim(p_row ->> 'name'), 80)) returning * into s;
    end if;
    v_new := true;
  else
    select * into s from fuin.suivi where id = v_id for update;
    if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
    if s.member_id is not null then
      select * into v_member from fuin.members where id = s.member_id;
    end if;
    if p_row ? 'name' and s.member_id is null then
      if length(btrim(coalesce(p_row ->> 'name', ''))) = 0 then
        perform fuin.fail('FU422', 'Le nom est obligatoire.');
      end if;
      if left(btrim(p_row ->> 'name'), 80) <> s.name then
        v_changes := v_changes || jsonb_build_object('name', jsonb_build_array(s.name, left(btrim(p_row ->> 'name'), 80)));
        update fuin.suivi set name = left(btrim(p_row ->> 'name'), 80) where id = s.id;
      end if;
    end if;
  end if;

  if p_row ? 'status' then
    v_status := p_row ->> 'status';
    if v_status is null or v_status not in ('actif', 'pause', 'inactif') then
      perform fuin.fail('FU422', 'Statut inconnu (actif, pause ou inactif).');
    end if;
    if v_status <> s.status and not v_new then
      v_changes := v_changes || jsonb_build_object('status', jsonb_build_array(s.status, v_status));
    end if;
    update fuin.suivi set status = v_status where id = s.id;
  end if;

  if p_row ? 'mj_id' then
    v_mj := nullif(p_row ->> 'mj_id', '')::uuid;
    if v_mj is not null and not exists (select 1 from fuin.members where id = v_mj and is_conclave) then
      perform fuin.fail('FU422', 'Le MJ doit être membre du Conclave.');
    end if;
    if v_mj is distinct from s.mj_id and not v_new then
      v_changes := v_changes || jsonb_build_object('mj', jsonb_build_array(
        (select x.display_name from fuin.members x where x.id = s.mj_id),
        (select x.display_name from fuin.members x where x.id = v_mj)));
    end if;
    update fuin.suivi set mj_id = v_mj where id = s.id;
  end if;

  if p_row ? 'village_id' then
    v_vid := nullif(p_row ->> 'village_id', '')::integer;
    if v_vid is not null and not exists (select 1 from fuin.villages where id = v_vid) then
      perform fuin.fail('FU404', 'Village introuvable.');
    end if;
    if v_member.id is not null then
      v_old_vid := v_member.village_id;
      update fuin.members set village_id = v_vid, updated_at = now() where id = v_member.id;
    else
      v_old_vid := s.village_id;
      update fuin.suivi set village_id = v_vid where id = s.id;
    end if;
    if v_vid is distinct from v_old_vid and not v_new then
      v_changes := v_changes || jsonb_build_object('village', jsonb_build_array(
        (select v.name from fuin.villages v where v.id = v_old_vid),
        (select v.name from fuin.villages v where v.id = v_vid)));
    end if;
  end if;

  if p_row ? 'rank' then
    v_rank := nullif(p_row ->> 'rank', '')::integer;
    if v_member.id is not null then
      if v_rank is null or v_rank not between 1 and 5 then
        perform fuin.fail('FU422', 'Le cercle doit être compris entre 1 et 5.');
      end if;
      if v_rank <> v_member.rank then
        update fuin.members set rank = v_rank, updated_at = now() where id = v_member.id;
        perform fuin.log(m, 'member.update', v_member.display_name,
          jsonb_build_object('rank', jsonb_build_array(v_member.rank, v_rank)));
      end if;
    else
      if v_rank is not null and v_rank not between 1 and 5 then
        perform fuin.fail('FU422', 'Le cercle doit être compris entre 1 et 5.');
      end if;
      update fuin.suivi set rank = v_rank where id = s.id;
    end if;
  end if;

  if p_row ? 'notes' then
    update fuin.suivi set notes = left(coalesce(p_row ->> 'notes', ''), 4000) where id = s.id;
  end if;

  if p_row ? 'seal' then
    v_seal := fuin.suivi_set_current(s.id, case when jsonb_typeof(p_row -> 'seal') = 'object' then p_row -> 'seal' end);
    if (v_seal ->> 0) is distinct from (v_seal ->> 1) and not v_new then
      v_changes := v_changes || jsonb_build_object('seal', v_seal);
    end if;
  end if;

  update fuin.suivi set updated_at = now() where id = s.id returning * into s;
  if v_new then
    perform fuin.log(m, 'suivi.add', fuin.suivi_name(s));
  elsif v_changes <> '{}'::jsonb then
    perform fuin.log(m, 'suivi.update', fuin.suivi_name(s), v_changes);
  end if;
  return fuin.suivi_json(s)::json;
end $$;

-- Lie une ligne sans compte à un compte du site. Si le compte avait déjà sa ligne,
-- les deux sont fusionnées (sceaux, narrations et notes passent sur celle-ci).
create or replace function public.fuin_suivi_link(p_token text, p_id integer, p_member_id uuid)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m        fuin.members;
  s        fuin.suivi;
  v_other  fuin.suivi;
  v_member fuin.members;
begin
  m := fuin.require_conclave(p_token);
  select * into s from fuin.suivi where id = p_id for update;
  if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
  if s.member_id is not null then perform fuin.fail('FU422', 'Cette ligne est déjà liée à un compte.'); end if;
  select * into v_member from fuin.members where id = p_member_id;
  if not found then perform fuin.fail('FU404', 'Shinobi introuvable.'); end if;
  select * into v_other from fuin.suivi where member_id = p_member_id for update;
  if v_other.id is not null then
    if exists (select 1 from fuin.suivi_seals where suivi_id = s.id and state = 'en_cours') then
      update fuin.suivi_seals set state = 'abandonne' where suivi_id = v_other.id and state = 'en_cours';
    end if;
    update fuin.suivi_seals set suivi_id = s.id where suivi_id = v_other.id;
    update fuin.suivi
       set mj_id = coalesce(s.mj_id, v_other.mj_id),
           notes = left(case when s.notes = '' then v_other.notes
                             when v_other.notes = '' then s.notes
                             else s.notes || E'\n\n' || v_other.notes end, 4000)
     where id = s.id;
    delete from fuin.suivi where id = v_other.id;
  end if;
  update fuin.members set village_id = coalesce(village_id, s.village_id) where id = p_member_id;
  update fuin.suivi set member_id = p_member_id, village_id = null, rank = null, updated_at = now()
   where id = s.id returning * into s;
  perform fuin.suivi_mastery_sync_all(p_member_id);
  perform fuin.suivi_absorb_checked(s.id);
  perform fuin.log(m, 'suivi.link', v_member.display_name, jsonb_build_object('name', s.name));
  return fuin.suivi_json(s)::json;
end $$;

-- Valide le sceau en cours : il passe dans les sceaux validés de la fiche
create or replace function public.fuin_suivi_validate(p_token text, p_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m       fuin.members;
  s       fuin.suivi;
  v_cur   fuin.suivi_seals;
  v_title text;
begin
  m := fuin.require_conclave(p_token);
  select * into s from fuin.suivi where id = p_id;
  if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
  select * into v_cur from fuin.suivi_seals where suivi_id = s.id and state = 'en_cours';
  if v_cur.id is null then perform fuin.fail('FU422', 'Aucun sceau en cours à valider.'); end if;
  update fuin.suivi_seals set state = 'valide', validated_at = now(), validated_by = m.id, source = 'mj'
   where id = v_cur.id returning * into v_cur;
  -- le joueur avait déjà coché ce sceau : sa ligne « coché par le joueur » se fond dans celle-ci
  perform fuin.suivi_absorb_checked(s.id);
  select * into v_cur from fuin.suivi_seals where id = v_cur.id;
  update fuin.suivi set updated_at = now() where id = s.id returning * into s;
  v_title := coalesce((select p.title from fuin.pages p where p.id = v_cur.page_id), v_cur.label);
  perform fuin.log(m, 'suivi.validate', fuin.suivi_name(s),
    jsonb_build_object('seal', v_title, 'narrations', fuin.suivi_seal_narrations(v_cur)));
  return json_build_object('row', fuin.suivi_json(s), 'seal_id', v_cur.id, 'title', v_title);
end $$;

-- Sceau de la fiche : ajout d'un sceau validé (sans id : {suivi_id, page_id | label, narrations?, validated_at?})
-- ou correction ({id, page_id | label?, narrations?, validated_at?, state?, source: 'mj' pour confirmer})
create or replace function public.fuin_suivi_seal_save(p_token text, p_seal jsonb)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m       fuin.members;
  s       fuin.suivi;
  x       fuin.suivi_seals;
  v_pid   integer;
  v_label text;
  v_n     integer;
  v_at    timestamptz;
  v_state text;
  v_prev  text;
  v_confirmed boolean := false;
begin
  m := fuin.require_conclave(p_token);
  if p_seal is null or jsonb_typeof(p_seal) <> 'object' then
    perform fuin.fail('FU422', 'Sceau invalide.');
  end if;

  if nullif(p_seal ->> 'id', '') is null then
    select * into s from fuin.suivi where id = nullif(p_seal ->> 'suivi_id', '')::integer;
    if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
    select r.o_page_id, r.o_label into v_pid, v_label from fuin.suivi_resolve_seal(p_seal) r;
    if v_label is null then perform fuin.fail('FU422', 'Indique le sceau validé.'); end if;
    if exists (select 1 from fuin.suivi_seals y
                where y.suivi_id = s.id and y.state = 'valide' and y.source = 'mj'
                  and ((v_pid is not null and y.page_id = v_pid)
                       or (v_pid is null and y.page_id is null and fuin.name_key(y.label) = fuin.name_key(v_label)))) then
      perform fuin.fail('FU409', 'Ce sceau est déjà dans ses sceaux validés.');
    end if;
    v_at := coalesce(nullif(p_seal ->> 'validated_at', '')::timestamptz, now());
    -- le même sceau était coché par le joueur, en cours ou laissé de côté : il est validé avec ses narrations
    select * into x from fuin.suivi_seals y
     where y.suivi_id = s.id and (y.state in ('en_cours', 'abandonne') or (y.state = 'valide' and y.source = 'joueur'))
       and ((v_pid is not null and y.page_id = v_pid)
            or (v_pid is null and y.page_id is null and fuin.name_key(y.label) = fuin.name_key(v_label)))
     order by (y.state = 'en_cours') desc, (y.state = 'valide') desc, y.started_at desc limit 1;
    if x.id is not null then
      update fuin.suivi_seals set state = 'valide', validated_at = v_at, validated_by = m.id, source = 'mj'
       where id = x.id returning * into x;
    else
      insert into fuin.suivi_seals(suivi_id, page_id, label, state, started_at, validated_at, validated_by)
      values (s.id, v_pid, v_label, 'valide', v_at, v_at, m.id) returning * into x;
    end if;
    perform fuin.suivi_absorb_checked(s.id);
    select * into x from fuin.suivi_seals where id = x.id;
    if nullif(p_seal ->> 'narrations', '') is not null then
      v_n := greatest(0, (p_seal ->> 'narrations')::integer);
      update fuin.suivi_seals
         set extra = v_n - coalesce((select sum(n.value)::integer from fuin.suivi_narrations n where n.seal_id = x.id), 0)
       where id = x.id returning * into x;
    end if;
    perform fuin.log(m, 'suivi.validate', fuin.suivi_name(s),
      jsonb_build_object('seal', v_label, 'narrations', fuin.suivi_seal_narrations(x)));
  else
    select * into x from fuin.suivi_seals where id = (p_seal ->> 'id')::integer for update;
    if not found then perform fuin.fail('FU404', 'Sceau introuvable sur cette fiche.'); end if;
    select * into s from fuin.suivi where id = x.suivi_id;
    v_prev := x.state;
    if p_seal ? 'page_id' or p_seal ? 'label' then
      select r.o_page_id, r.o_label into v_pid, v_label from fuin.suivi_resolve_seal(p_seal) r;
      if v_label is null then perform fuin.fail('FU422', 'Indique le sceau.'); end if;
      update fuin.suivi_seals set page_id = v_pid, label = v_label where id = x.id returning * into x;
    end if;
    if p_seal ? 'narrations' then
      v_n := greatest(0, coalesce(nullif(p_seal ->> 'narrations', '')::integer, 0));
      update fuin.suivi_seals
         set extra = v_n - coalesce((select sum(n.value)::integer from fuin.suivi_narrations n where n.seal_id = x.id), 0)
       where id = x.id returning * into x;
    end if;
    -- un MJ confirme un sceau coché par le joueur : il ne dépend plus de la coche
    if p_seal ->> 'source' = 'mj' and x.source = 'joueur' then
      update fuin.suivi_seals set source = 'mj', validated_by = coalesce(validated_by, m.id)
       where id = x.id returning * into x;
      v_confirmed := x.state = 'valide';
    end if;
    if p_seal ? 'validated_at' and x.state = 'valide' and nullif(p_seal ->> 'validated_at', '') is not null then
      update fuin.suivi_seals set validated_at = (p_seal ->> 'validated_at')::timestamptz where id = x.id returning * into x;
    end if;
    if p_seal ? 'state' then
      v_state := p_seal ->> 'state';
      if v_state is null or v_state not in ('en_cours', 'valide', 'abandonne') then
        perform fuin.fail('FU422', 'État inconnu.');
      end if;
      if v_state <> x.state then
        if v_state = 'en_cours' and exists (select 1 from fuin.suivi_seals y
                                             where y.suivi_id = s.id and y.state = 'en_cours' and y.id <> x.id) then
          perform fuin.fail('FU409', 'Un autre sceau est déjà en cours : change-le d''abord.');
        end if;
        update fuin.suivi_seals
           set state = v_state, source = 'mj',
               validated_at = case when v_state = 'valide' then coalesce(validated_at, now()) end,
               validated_by = case when v_state = 'valide' then coalesce(validated_by, m.id) end
         where id = x.id returning * into x;
      end if;
    end if;
    if x.state = 'valide' and x.source = 'mj' then
      perform fuin.suivi_absorb_checked(s.id);
      select * into x from fuin.suivi_seals where id = x.id;
    end if;
    if x.state = 'valide' and (v_prev <> 'valide' or v_confirmed) then
      perform fuin.log(m, 'suivi.validate', fuin.suivi_name(s),
        jsonb_build_object('seal', coalesce((select p.title from fuin.pages p where p.id = x.page_id), x.label),
                           'narrations', fuin.suivi_seal_narrations(x)));
    elsif v_prev = 'valide' and x.state <> 'valide' then
      perform fuin.log(m, 'suivi.unvalidate', fuin.suivi_name(s),
        jsonb_build_object('seal', coalesce((select p.title from fuin.pages p where p.id = x.page_id), x.label)));
    end if;
  end if;
  update fuin.suivi set updated_at = now() where id = s.id returning * into s;
  return json_build_object('row', fuin.suivi_json(s), 'seal_id', x.id);
end $$;

-- Fiche complète d'un élève : tous ses sceaux, l'historique des narrations, ses slots
create or replace function public.fuin_suivi_fiche(p_token text, p_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  s fuin.suivi;
begin
  m := fuin.require_conclave(p_token);
  select * into s from fuin.suivi where id = p_id;
  if not found then perform fuin.fail('FU404', 'Fiche introuvable.'); end if;
  return json_build_object(
    'me', m.id,
    'row', fuin.suivi_json(s),
    'seals', coalesce((
      select json_agg(json_build_object(
        'id', x.id, 'page_id', x.page_id, 'slug', p.slug, 'title', coalesce(p.title, x.label),
        'state', x.state, 'narrations', fuin.suivi_seal_narrations(x), 'extra', x.extra,
        'started_at', x.started_at, 'validated_at', x.validated_at,
        'validated_by', vb.display_name,
        'source', x.source,
        'player_checked', exists (select 1 from fuin.masteries w join fuin.members wm on wm.id = w.member_id
                                   where w.member_id = s.member_id and w.page_id = x.page_id and not wm.is_conclave),
        'log', coalesce((
          select json_agg(json_build_object('id', n.id, 'value', n.value, 'mj_id', n.mj_id,
                                            'mj', mm.display_name, 'created_at', n.created_at)
                 order by n.created_at desc, n.id desc)
            from fuin.suivi_narrations n
            left join fuin.members mm on mm.id = n.mj_id
           where n.seal_id = x.id), '[]'::json)
      ) order by (x.state = 'en_cours') desc, coalesce(x.validated_at, x.started_at) desc, x.id desc)
        from fuin.suivi_seals x
        left join fuin.pages p on p.id = x.page_id
        left join fuin.members vb on vb.id = x.validated_by
       where x.suivi_id = s.id), '[]'::json),
    'slots', coalesce((
      select json_agg(json_build_object('title', p.title, 'slug', p.slug, 'village', v.name) order by p.title)
        from fuin.slot_assignments a
        join fuin.pages p on p.id = a.page_id
        join fuin.villages v on v.id = a.village_id
       where s.member_id is not null and a.member_id = s.member_id), '[]'::json),
    'members', coalesce((
      select json_agg(json_build_object('id', x.id, 'name', x.display_name, 'rank', x.rank,
                                        'in_suivi', exists (select 1 from fuin.suivi y where y.member_id = x.id))
             order by x.display_name)
        from fuin.members x
       where s.member_id is null), '[]'::json),
    'options', fuin.suivi_options()
  );
end $$;

-- ---------------------------------------------------------------------
--  Droits : seules les fonctions public.fuin_* sont appelables par le site
-- ---------------------------------------------------------------------
revoke all on all tables in schema fuin from public;
revoke all on all functions in schema fuin from public;

do $$
declare
  f record;
  has_anon boolean := exists (select 1 from pg_roles where rolname = 'anon');
  has_auth boolean := exists (select 1 from pg_roles where rolname = 'authenticated');
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'fuin\_%'
  loop
    execute format('revoke all on function %s from public', f.sig);
    if has_anon then execute format('grant execute on function %s to anon', f.sig); end if;
    if has_auth then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
  -- les fonctions internes ne doivent jamais être exposées
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'fuin'
  loop
    if has_anon then execute format('revoke all on function %s from anon', f.sig); end if;
    if has_auth then execute format('revoke all on function %s from authenticated', f.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

select 'Migration 017 appliquée : les sceaux cochés « je maîtrise » sont sur les fiches de suivi ('
       || (select count(*) from fuin.suivi_seals where source = 'joueur') || ' sceaux cochés par les joueurs).'
       as resultat;
