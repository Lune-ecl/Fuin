-- =====================================================================
--  導  Migration 016 — Tableau de suivi des élèves, villages des comptes
-- ---------------------------------------------------------------------
--  À exécuter UNE FOIS dans Supabase → SQL Editor (après la 015).
--  Peut être relancée sans risque.
--  · Chaque compte reçoit un village (modifiable dans Console → Membres).
--    Le village n'est jamais envoyé aux joueurs : seul le Conclave le voit.
--  · Couleur de chaque village et de chaque MJ (pastilles du tableau).
--  · Tableau de suivi (Console → Suivi) : nom, village, cercle, statut
--    (actif, en pause, inactif), MJ, sceau en cours et ses narrations.
--    Un joueur inscrit y entre tout seul, avec le MJ choisi à l'inscription.
--  · Fiche de chaque élève : sceaux validés, narrations faites, notes.
--    Réservée au Conclave : un joueur ne voit jamais sa fiche.
--  · Premier passage : tous les joueurs déjà inscrits entrent dans le tableau.
-- =====================================================================

-- ---------------------------------------------------------------------
--  Tables
-- ---------------------------------------------------------------------
-- Couleur de la pastille d'un village (#rrggbb)
alter table fuin.villages add column if not exists color text;

-- Village d'un compte (Conclave seulement) et couleur d'un MJ dans le tableau de suivi
alter table fuin.members add column if not exists village_id integer references fuin.villages(id) on delete set null;
alter table fuin.members add column if not exists mj_color text;

-- Une ligne par élève suivi : un compte du site, ou une personne sans compte
-- (nom, village et cercle ne servent alors qu'aux personnes sans compte)
create table if not exists fuin.suivi (
  id          serial primary key,
  member_id   uuid unique references fuin.members(id) on delete set null,
  name        text not null default '' check (length(name) <= 80),
  village_id  integer references fuin.villages(id) on delete set null,
  rank        smallint check (rank between 1 and 5),
  status      text not null default 'actif' check (status in ('actif', 'pause', 'inactif')),
  mj_id       uuid references fuin.members(id) on delete set null,
  notes       text not null default '' check (length(notes) <= 4000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint suivi_has_name check (member_id is not null or length(btrim(name)) > 0)
);
create index if not exists suivi_mj_idx on fuin.suivi(mj_id);

-- Sceaux d'un élève : celui qu'il apprend (un seul à la fois), ceux qui sont validés,
-- et ceux commencés puis laissés de côté (gardés pour leurs narrations)
create table if not exists fuin.suivi_seals (
  id            serial primary key,
  suivi_id      integer not null references fuin.suivi(id) on delete cascade,
  page_id       integer references fuin.pages(id) on delete set null,
  label         text not null check (length(btrim(label)) between 1 and 160),
  state         text not null default 'en_cours' check (state in ('en_cours', 'valide', 'abandonne')),
  extra         integer not null default 0,   -- narrations comptées à la main (sceau validé avant le site)
  started_at    timestamptz not null default now(),
  validated_at  timestamptz,
  validated_by  uuid references fuin.members(id) on delete set null
);
create unique index if not exists suivi_seals_current_idx on fuin.suivi_seals(suivi_id) where state = 'en_cours';
create index if not exists suivi_seals_suivi_idx on fuin.suivi_seals(suivi_id, state);

-- Narrations validées par un MJ : 1, ou 2 quand elle compte double
create table if not exists fuin.suivi_narrations (
  id          serial primary key,
  seal_id     integer not null references fuin.suivi_seals(id) on delete cascade,
  value       smallint not null default 1 check (value in (1, 2)),
  mj_id       uuid references fuin.members(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists suivi_narrations_seal_idx on fuin.suivi_narrations(seal_id, created_at desc);

alter table fuin.suivi            enable row level security;
alter table fuin.suivi_seals      enable row level security;
alter table fuin.suivi_narrations enable row level security;

-- ---------------------------------------------------------------------
--  Couleurs des villages
-- ---------------------------------------------------------------------
-- Couleur par défaut d'un village : les villages connus ont la leur (Ame en violet et Kiri
-- en bleu, pour ne jamais les confondre), les autres prennent une couleur encore libre.
create or replace function fuin.village_default_color(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    case fuin.name_key(p_name)
      when 'ame' then '#8b5cf6'
      when 'kiri' then '#2f7de1'
      when 'konoha' then '#24894d'
      when 'suna' then '#e2b84c'
      when 'kumo' then '#cfd8e3'
      when 'iwa' then '#a0714f'
      when 'oto' then '#d14fa8'
      when 'taki' then '#22a89a'
      when 'kusa' then '#8cc63f'
      when 'uzushio' then '#e8743b'
      when 'yuki' then '#9fd8ef'
    end,
    (select u.c from unnest(array['#e8743b', '#22a89a', '#d14fa8', '#a0714f', '#8cc63f', '#9fd8ef', '#f06292', '#cfd8e3'])
                     with ordinality as u(c, i)
      where u.c not in (select v.color from fuin.villages v where v.color is not null)
      order by u.i limit 1),
    '#8a827c')
$$;

do $$
declare r record;
begin
  for r in select id, name from fuin.villages where color is null order by position, id loop
    update fuin.villages set color = fuin.village_default_color(r.name) where id = r.id;
  end loop;
end $$;

-- ---------------------------------------------------------------------
--  Suivi : fonctions internes
-- ---------------------------------------------------------------------
-- Narrations d'un sceau de la fiche (celles des MJ + celles comptées à la main)
create or replace function fuin.suivi_seal_narrations(x fuin.suivi_seals) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(0, x.extra + coalesce((select sum(n.value)::integer from fuin.suivi_narrations n where n.seal_id = x.id), 0))
$$;

-- Nom affiché d'une ligne : celui du compte s'il existe
create or replace function fuin.suivi_name(s fuin.suivi) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select mb.display_name from fuin.members mb where mb.id = s.member_id), s.name)
$$;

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
        'last_at', (select max(n.created_at) from fuin.suivi_narrations n where n.seal_id = c.id))
        from fuin.suivi_seals c
        left join fuin.pages p on p.id = c.page_id
       where c.suivi_id = s.id and c.state = 'en_cours'),
    'validated', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id, 'page_id', v.page_id, 'slug', p.slug, 'title', coalesce(p.title, v.label),
        'validated_at', v.validated_at, 'narrations', fuin.suivi_seal_narrations(v))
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

-- Listes utiles à la console : villages, MJ (membres du Conclave), sceaux du grimoire,
-- et le MJ qui suit le plus d'élèves de chaque village (proposé à l'inscription)
create or replace function fuin.suivi_options() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'villages', coalesce((
      select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'color', coalesce(v.color, '#8a827c'))
             order by v.position, v.name)
        from fuin.villages v), '[]'::jsonb),
    'mjs', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.display_name, 'color', x.mj_color,
                                          'is_conclave', x.is_conclave)
             order by x.display_name)
        from fuin.members x
       where x.is_conclave or x.id in (select s.mj_id from fuin.suivi s where s.mj_id is not null)), '[]'::jsonb),
    'seals', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'slug', p.slug, 'title', p.title, 'kanji', p.kanji,
                                          'category', c.name, 'rank', c.min_rank, 'hidden', p.hidden,
                                          'slotted', fuin.is_slotted(p.id))
             order by c.position, p.position, p.title)
        from fuin.pages p
        join fuin.categories c on c.id = p.category_id
       where p.kind = 'seal'), '[]'::jsonb),
    'village_mj', coalesce((
      select jsonb_object_agg(t.vid::text, t.mj_id)
        from (select distinct on (x.vid) x.vid, x.mj_id
                from (select coalesce(mb.village_id, s.village_id) as vid, s.mj_id
                        from fuin.suivi s
                        left join fuin.members mb on mb.id = s.member_id
                       where s.mj_id is not null) x
               where x.vid is not null
               group by x.vid, x.mj_id
               order by x.vid, count(*) desc, x.mj_id) t), '{}'::jsonb)
  )
$$;

-- Sceau demandé ({page_id} ou {label}) : une fiche du site si le nom correspond, sinon un nom libre
create or replace function fuin.suivi_resolve_seal(p_seal jsonb, out o_page_id integer, out o_label text)
language plpgsql stable security definer set search_path = '' as $$
declare v_page fuin.pages;
begin
  o_label := left(btrim(coalesce(p_seal ->> 'label', '')), 160);
  if nullif(p_seal ->> 'page_id', '') is not null then
    select * into v_page from fuin.pages p where p.id = (p_seal ->> 'page_id')::integer and p.kind = 'seal';
  end if;
  if v_page.id is null and o_label <> '' then
    select * into v_page from fuin.pages p
     where p.kind = 'seal' and fuin.name_key(p.title) = fuin.name_key(o_label)
     order by p.hidden, p.id limit 1;
  end if;
  if v_page.id is not null then
    o_page_id := v_page.id;
    o_label := v_page.title;
  end if;
  if o_label = '' then o_label := null; end if;
end $$;

-- Change le sceau en cours d'un élève. L'ancien est effacé s'il n'a aucune narration, sinon
-- gardé de côté ; un sceau déjà commencé reprend avec ses narrations. Renvoie [ancien, nouveau].
create or replace function fuin.suivi_set_current(p_suivi_id integer, p_seal jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_cur   fuin.suivi_seals;
  v_old   fuin.suivi_seals;
  v_pid   integer;
  v_label text;
  v_was   text;
begin
  if p_seal is not null and jsonb_typeof(p_seal) = 'object' then
    select r.o_page_id, r.o_label into v_pid, v_label from fuin.suivi_resolve_seal(p_seal) r;
  end if;
  select * into v_cur from fuin.suivi_seals where suivi_id = p_suivi_id and state = 'en_cours';
  v_was := coalesce((select p.title from fuin.pages p where p.id = v_cur.page_id), v_cur.label);
  if v_cur.id is not null and v_label is not null
     and ((v_pid is not null and v_cur.page_id = v_pid)
          or (v_pid is null and v_cur.page_id is null and fuin.name_key(v_cur.label) = fuin.name_key(v_label))) then
    return jsonb_build_array(v_was, v_was);
  end if;
  if v_cur.id is not null then
    if v_cur.extra = 0 and not exists (select 1 from fuin.suivi_narrations n where n.seal_id = v_cur.id) then
      delete from fuin.suivi_seals where id = v_cur.id;
    else
      update fuin.suivi_seals set state = 'abandonne' where id = v_cur.id;
    end if;
  end if;
  if v_label is null then
    return jsonb_build_array(v_was, null);
  end if;
  select * into v_old from fuin.suivi_seals y
   where y.suivi_id = p_suivi_id and y.state = 'abandonne'
     and ((v_pid is not null and y.page_id = v_pid)
          or (v_pid is null and y.page_id is null and fuin.name_key(y.label) = fuin.name_key(v_label)))
   order by y.started_at desc limit 1;
  if v_old.id is not null then
    update fuin.suivi_seals set state = 'en_cours' where id = v_old.id;
    v_label := coalesce((select p.title from fuin.pages p where p.id = v_old.page_id), v_old.label);
  else
    insert into fuin.suivi_seals(suivi_id, page_id, label, state) values (p_suivi_id, v_pid, v_label, 'en_cours');
  end if;
  return jsonb_build_array(v_was, v_label);
end $$;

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
    return v_row.id;
  end if;
  insert into fuin.suivi(member_id, mj_id) values (p_member.id, p_mj_id) returning id into v_id;
  return v_id;
end $$;

-- Un compte supprimé garde sa ligne de suivi (et son historique), en inactif et sans compte
create or replace function fuin.suivi_member_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update fuin.suivi
     set member_id = null, name = left(old.display_name, 80), rank = old.rank,
         village_id = old.village_id, status = 'inactif', updated_at = now()
   where member_id = old.id;
  return old;
end $$;

drop trigger if exists suivi_member_gone on fuin.members;
create trigger suivi_member_gone before delete on fuin.members
  for each row execute function fuin.suivi_member_gone();

-- ---------------------------------------------------------------------
--  Membres : village, inscription dans le tableau de suivi
-- ---------------------------------------------------------------------
create or replace function public.fuin_admin_members(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare m fuin.members;
begin
  m := fuin.require_conclave(p_token);
  return coalesce((
    select json_agg(json_build_object(
      'id', x.id, 'prenom', x.prenom, 'nom', x.nom, 'display_name', x.display_name,
      'rank', x.rank, 'is_conclave', x.is_conclave, 'active', x.password_hash is not null,
      'locked', x.locked_until is not null and x.locked_until > now(),
      'last_login_at', x.last_login_at, 'created_at', x.created_at,
      'slots', (select count(*) from fuin.slot_assignments a where a.member_id = x.id),
      'village_id', x.village_id,
      'suivi_id', (select s.id from fuin.suivi s where s.member_id = x.id),
      'is_me', x.id = m.id
    ) order by x.is_conclave desc, x.rank desc, x.display_name)
    from fuin.members x
  ), '[]'::json);
end $$;

drop function if exists public.fuin_admin_member_create(text, text, text, integer, boolean, text);
create or replace function public.fuin_admin_member_create(
  p_token text, p_prenom text, p_nom text, p_rank integer, p_is_conclave boolean, p_password text default null,
  p_village_id integer default null, p_mj_id uuid default null
) returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  v_new fuin.members;
  v_password text := nullif(btrim(coalesce(p_password, '')), '');
  v_suivi integer;
begin
  m := fuin.require_conclave(p_token);
  if length(btrim(coalesce(p_prenom, ''))) = 0 then
    perform fuin.fail('FU422', 'Le prénom RP est obligatoire.');
  end if;
  if p_rank is null or p_rank not between 1 and 5 then
    perform fuin.fail('FU422', 'Le cercle doit être compris entre 1 et 5.');
  end if;
  if fuin.name_key(p_prenom || ' ' || coalesce(p_nom, '')) = '' then
    perform fuin.fail('FU422', 'Le nom RP doit contenir au moins une lettre ou un chiffre.');
  end if;
  if exists (select 1 from fuin.members where login_key = fuin.name_key(p_prenom || ' ' || coalesce(p_nom, ''))) then
    perform fuin.fail('FU409', 'Un shinobi porte déjà ce nom RP.');
  end if;
  if p_village_id is not null and not exists (select 1 from fuin.villages where id = p_village_id) then
    perform fuin.fail('FU404', 'Village introuvable.');
  end if;
  if p_mj_id is not null and not exists (select 1 from fuin.members where id = p_mj_id and is_conclave) then
    perform fuin.fail('FU422', 'Le MJ doit être membre du Conclave.');
  end if;
  if v_password is null then
    v_password := fuin.gen_password();
  end if;
  v_new := fuin.upsert_member(p_prenom, coalesce(p_nom, ''), v_password, p_rank::smallint, coalesce(p_is_conclave, false));
  if p_village_id is not null then
    update fuin.members set village_id = p_village_id where id = v_new.id returning * into v_new;
  end if;
  -- un joueur entre tout seul dans le tableau de suivi, avec le MJ choisi
  if not v_new.is_conclave then
    v_suivi := fuin.suivi_attach(v_new, p_mj_id);
    select * into v_new from fuin.members where id = v_new.id;
  end if;
  perform fuin.log(m, 'member.create', v_new.display_name,
    jsonb_build_object('rank', v_new.rank, 'conclave', v_new.is_conclave,
                       'village', (select v.name from fuin.villages v where v.id = v_new.village_id)));
  return json_build_object('member', fuin.member_json(v_new), 'password', v_password, 'suivi_id', v_suivi);
end $$;

create or replace function public.fuin_admin_member_update(
  p_token text, p_id uuid, p_prenom text, p_nom text, p_rank integer, p_is_conclave boolean
) returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  v_old fuin.members;
  v_new fuin.members;
begin
  m := fuin.require_conclave(p_token);
  select * into v_old from fuin.members where id = p_id;
  if not found then perform fuin.fail('FU404', 'Shinobi introuvable.'); end if;
  if length(btrim(coalesce(p_prenom, ''))) = 0 then
    perform fuin.fail('FU422', 'Le prénom RP est obligatoire.');
  end if;
  if p_rank is null or p_rank not between 1 and 5 then
    perform fuin.fail('FU422', 'Le cercle doit être compris entre 1 et 5.');
  end if;
  if p_id = m.id and not coalesce(p_is_conclave, false) then
    perform fuin.fail('FU422', 'Tu ne peux pas te retirer toi-même du Conclave.');
  end if;
  if fuin.name_key(p_prenom || ' ' || coalesce(p_nom, '')) = '' then
    perform fuin.fail('FU422', 'Le nom RP doit contenir au moins une lettre ou un chiffre.');
  end if;
  if exists (select 1 from fuin.members
              where login_key = fuin.name_key(p_prenom || ' ' || coalesce(p_nom, '')) and id <> p_id) then
    perform fuin.fail('FU409', 'Un shinobi porte déjà ce nom RP.');
  end if;
  update fuin.members
     set prenom = btrim(p_prenom), nom = btrim(coalesce(p_nom, '')), rank = p_rank,
         is_conclave = coalesce(p_is_conclave, false), updated_at = now()
   where id = p_id
  returning * into v_new;
  -- un membre qui quitte le Conclave redevient un joueur suivi
  if v_old.is_conclave and not v_new.is_conclave then
    perform fuin.suivi_attach(v_new);
  end if;
  perform fuin.log(m, 'member.update', v_new.display_name, jsonb_build_object(
    'rank', jsonb_build_array(v_old.rank, v_new.rank),
    'conclave', jsonb_build_array(v_old.is_conclave, v_new.is_conclave),
    'name', case when v_old.display_name <> v_new.display_name then jsonb_build_array(v_old.display_name, v_new.display_name) end));
  return fuin.member_json(v_new);
end $$;

-- Village d'un compte (null : aucun)
create or replace function public.fuin_admin_member_village(p_token text, p_id uuid, p_village_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  v_old fuin.members;
begin
  m := fuin.require_conclave(p_token);
  select * into v_old from fuin.members where id = p_id;
  if not found then perform fuin.fail('FU404', 'Shinobi introuvable.'); end if;
  if p_village_id is not null and not exists (select 1 from fuin.villages where id = p_village_id) then
    perform fuin.fail('FU404', 'Village introuvable.');
  end if;
  update fuin.members set village_id = p_village_id, updated_at = now() where id = p_id;
  if v_old.village_id is distinct from p_village_id then
    perform fuin.log(m, 'member.update', v_old.display_name, jsonb_build_object('village', jsonb_build_array(
      (select v.name from fuin.villages v where v.id = v_old.village_id),
      (select v.name from fuin.villages v where v.id = p_village_id))));
  end if;
  return json_build_object('ok', true, 'village_id', p_village_id);
end $$;

-- ---------------------------------------------------------------------
--  Villages : couleur
-- ---------------------------------------------------------------------
create or replace function public.fuin_admin_slots(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare m fuin.members;
begin
  m := fuin.require_conclave(p_token);
  return json_build_object(
    'villages', coalesce((select json_agg(json_build_object('id', v.id, 'name', v.name, 'position', v.position,
                  'color', coalesce(v.color, '#8a827c'))
                  order by v.position, v.name) from fuin.villages v), '[]'::json),
    'members', coalesce((select json_agg(json_build_object('id', x.id, 'name', x.display_name, 'rank', x.rank,
                  'is_conclave', x.is_conclave) order by x.display_name) from fuin.members x), '[]'::json),
    'seals', coalesce((
      select json_agg(json_build_object(
        'page_id', p.id, 'slug', p.slug, 'title', p.title, 'badge', p.badge, 'hidden', p.hidden,
        'category', json_build_object('slug', c.slug, 'name', c.name, 'glyph', c.glyph),
        'flagged', s.page_id is not null,
        'notes', coalesce(s.notes, ''),
        'caps', coalesce((select json_agg(json_build_object('village_id', sc.village_id, 'cap', sc.cap))
                   from fuin.slot_caps sc where sc.page_id = p.id), '[]'::json),
        'assignments', coalesce((select json_agg(json_build_object(
                     'id', a.id, 'village_id', a.village_id, 'member_id', a.member_id,
                     'member_name', mm.display_name, 'note', a.note, 'assigned_at', a.assigned_at)
                     order by a.assigned_at)
                   from fuin.slot_assignments a join fuin.members mm on mm.id = a.member_id
                  where a.page_id = p.id), '[]'::json)
      ) order by c.position, p.position, p.title)
      from fuin.pages p
      join fuin.categories c on c.id = p.category_id
      left join fuin.slot_seals s on s.page_id = p.id
      where p.kind = 'seal'
    ), '[]'::json)
  );
end $$;

create or replace function public.fuin_admin_village_save(p_token text, p_id integer, p_name text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  v_id integer;
begin
  m := fuin.require_conclave(p_token);
  if length(btrim(coalesce(p_name, ''))) = 0 then perform fuin.fail('FU422', 'Nom de village requis.'); end if;
  if exists (select 1 from fuin.villages where lower(name) = lower(btrim(p_name)) and id is distinct from p_id) then
    perform fuin.fail('FU409', 'Ce village existe déjà.');
  end if;
  if p_id is null then
    insert into fuin.villages(name, position, color)
    values (btrim(p_name), coalesce((select max(position) from fuin.villages), 0) + 1,
            fuin.village_default_color(btrim(p_name)))
    returning id into v_id;
    perform fuin.log(m, 'village.add', btrim(p_name));
  else
    update fuin.villages set name = btrim(p_name) where id = p_id returning id into v_id;
    if v_id is null then perform fuin.fail('FU404', 'Village introuvable.'); end if;
    perform fuin.log(m, 'village.rename', btrim(p_name));
  end if;
  return json_build_object('id', v_id);
end $$;

-- Couleur d'un village (#rrggbb ; null : couleur par défaut)
create or replace function public.fuin_admin_village_color(p_token text, p_id integer, p_color text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  v_id integer;
begin
  m := fuin.require_conclave(p_token);
  if p_color is not null and p_color !~ '^#[0-9a-fA-F]{6}$' then
    perform fuin.fail('FU422', 'Couleur invalide (format #rrggbb).');
  end if;
  update fuin.villages set color = null where id = p_id returning id into v_id;
  if v_id is null then perform fuin.fail('FU404', 'Village introuvable.'); end if;
  update fuin.villages
     set color = coalesce(lower(p_color), fuin.village_default_color(name))
   where id = p_id;
  return json_build_object('ok', true, 'color', (select color from fuin.villages where id = p_id));
end $$;

-- ---------------------------------------------------------------------
--  Tableau de suivi (Conclave seulement)
-- ---------------------------------------------------------------------
create or replace function public.fuin_suivi(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare m fuin.members;
begin
  m := fuin.require_conclave(p_token);
  return json_build_object(
    'me', m.id,
    'rows', coalesce((select json_agg(fuin.suivi_json(s) order by s.id) from fuin.suivi s), '[]'::json),
    'members', coalesce((
      select json_agg(json_build_object('id', x.id, 'name', x.display_name, 'rank', x.rank,
                                        'is_conclave', x.is_conclave) order by x.display_name)
        from fuin.members x
       where not exists (select 1 from fuin.suivi s where s.member_id = x.id)), '[]'::json),
    'options', fuin.suivi_options()
  );
end $$;

-- Villages, MJ et sceaux (formulaire d'inscription des membres)
create or replace function public.fuin_suivi_options(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare m fuin.members;
begin
  m := fuin.require_conclave(p_token);
  return (fuin.suivi_options() || jsonb_build_object('me', m.id))::json;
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

-- Retire une ligne (le compte n'est pas touché ; l'historique de la ligne est effacé)
create or replace function public.fuin_suivi_delete(p_token text, p_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  s fuin.suivi;
begin
  m := fuin.require_conclave(p_token);
  select * into s from fuin.suivi where id = p_id;
  if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
  perform fuin.log(m, 'suivi.remove', fuin.suivi_name(s));
  delete from fuin.suivi where id = p_id;
  return json_build_object('ok', true);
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
  perform fuin.log(m, 'suivi.link', v_member.display_name, jsonb_build_object('name', s.name));
  return fuin.suivi_json(s)::json;
end $$;

-- Narration validée par le MJ connecté (1, ou 2 quand elle compte double), sur le sceau en cours
create or replace function public.fuin_suivi_narration(p_token text, p_id integer, p_value integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m     fuin.members;
  s     fuin.suivi;
  v_cur fuin.suivi_seals;
  v_nid integer;
begin
  m := fuin.require_conclave(p_token);
  if p_value is null or p_value not in (1, 2) then
    perform fuin.fail('FU422', 'Une narration compte pour 1, ou pour 2 quand elle compte double.');
  end if;
  select * into s from fuin.suivi where id = p_id;
  if not found then perform fuin.fail('FU404', 'Ligne du tableau introuvable.'); end if;
  select * into v_cur from fuin.suivi_seals where suivi_id = s.id and state = 'en_cours';
  if v_cur.id is null then
    perform fuin.fail('FU422', 'Choisis d''abord le sceau qu''il apprend.');
  end if;
  insert into fuin.suivi_narrations(seal_id, value, mj_id) values (v_cur.id, p_value, m.id) returning id into v_nid;
  update fuin.suivi set updated_at = now() where id = s.id returning * into s;
  return json_build_object('narration_id', v_nid, 'row', fuin.suivi_json(s));
end $$;

-- Annule une narration
create or replace function public.fuin_suivi_narration_delete(p_token text, p_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m     fuin.members;
  s     fuin.suivi;
  v_sid integer;
begin
  m := fuin.require_conclave(p_token);
  select x.suivi_id into v_sid
    from fuin.suivi_narrations n join fuin.suivi_seals x on x.id = n.seal_id
   where n.id = p_id;
  if v_sid is null then perform fuin.fail('FU404', 'Narration introuvable.'); end if;
  delete from fuin.suivi_narrations where id = p_id;
  update fuin.suivi set updated_at = now() where id = v_sid returning * into s;
  return json_build_object('row', fuin.suivi_json(s));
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
  update fuin.suivi_seals set state = 'valide', validated_at = now(), validated_by = m.id
   where id = v_cur.id returning * into v_cur;
  update fuin.suivi set updated_at = now() where id = s.id returning * into s;
  v_title := coalesce((select p.title from fuin.pages p where p.id = v_cur.page_id), v_cur.label);
  perform fuin.log(m, 'suivi.validate', fuin.suivi_name(s),
    jsonb_build_object('seal', v_title, 'narrations', fuin.suivi_seal_narrations(v_cur)));
  return json_build_object('row', fuin.suivi_json(s), 'seal_id', v_cur.id, 'title', v_title);
end $$;

-- Sceau de la fiche : ajout d'un sceau validé (sans id : {suivi_id, page_id | label, narrations?, validated_at?})
-- ou correction ({id, page_id | label?, narrations?, validated_at?, state?})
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
                where y.suivi_id = s.id and y.state = 'valide'
                  and ((v_pid is not null and y.page_id = v_pid)
                       or (v_pid is null and y.page_id is null and fuin.name_key(y.label) = fuin.name_key(v_label)))) then
      perform fuin.fail('FU409', 'Ce sceau est déjà dans ses sceaux validés.');
    end if;
    v_at := coalesce(nullif(p_seal ->> 'validated_at', '')::timestamptz, now());
    -- le même sceau était en cours (ou laissé de côté) : il est validé avec ses narrations
    select * into x from fuin.suivi_seals y
     where y.suivi_id = s.id and y.state in ('en_cours', 'abandonne')
       and ((v_pid is not null and y.page_id = v_pid)
            or (v_pid is null and y.page_id is null and fuin.name_key(y.label) = fuin.name_key(v_label)))
     order by (y.state = 'en_cours') desc, y.started_at desc limit 1;
    if x.id is not null then
      update fuin.suivi_seals set state = 'valide', validated_at = v_at, validated_by = m.id
       where id = x.id returning * into x;
    else
      insert into fuin.suivi_seals(suivi_id, page_id, label, state, started_at, validated_at, validated_by)
      values (s.id, v_pid, v_label, 'valide', v_at, v_at, m.id) returning * into x;
    end if;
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
           set state = v_state,
               validated_at = case when v_state = 'valide' then coalesce(validated_at, now()) end,
               validated_by = case when v_state = 'valide' then coalesce(validated_by, m.id) end
         where id = x.id returning * into x;
      end if;
    end if;
    if x.state = 'valide' and v_prev <> 'valide' then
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

-- Retire un sceau de la fiche (et ses narrations)
create or replace function public.fuin_suivi_seal_delete(p_token text, p_id integer)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  s fuin.suivi;
  x fuin.suivi_seals;
begin
  m := fuin.require_conclave(p_token);
  select * into x from fuin.suivi_seals where id = p_id;
  if not found then perform fuin.fail('FU404', 'Sceau introuvable sur cette fiche.'); end if;
  delete from fuin.suivi_seals where id = p_id;
  update fuin.suivi set updated_at = now() where id = x.suivi_id returning * into s;
  if x.state = 'valide' then
    perform fuin.log(m, 'suivi.unvalidate', fuin.suivi_name(s),
      jsonb_build_object('seal', coalesce((select p.title from fuin.pages p where p.id = x.page_id), x.label)));
  end if;
  return json_build_object('row', fuin.suivi_json(s));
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

-- Couleur d'un MJ dans le tableau (#rrggbb ; null : couleur automatique)
create or replace function public.fuin_suivi_mj_color(p_token text, p_mj_id uuid, p_color text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m    fuin.members;
  v_id uuid;
begin
  m := fuin.require_conclave(p_token);
  if p_color is not null and p_color !~ '^#[0-9a-fA-F]{6}$' then
    perform fuin.fail('FU422', 'Couleur invalide (format #rrggbb).');
  end if;
  update fuin.members set mj_color = lower(p_color) where id = coalesce(p_mj_id, m.id) returning id into v_id;
  if v_id is null then perform fuin.fail('FU404', 'MJ introuvable.'); end if;
  return json_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
--  Premier passage : chaque joueur déjà inscrit entre dans le tableau
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from fuin.suivi) then
    insert into fuin.suivi(member_id)
    select id from fuin.members where not is_conclave order by display_name;
  end if;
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

select 'Migration 016 appliquée : tableau de suivi (' || (select count(*) from fuin.suivi) || ' élèves), '
       || 'villages des comptes (' || (select count(*) from fuin.villages) || ' villages), fiches des élèves.'
       as resultat;
