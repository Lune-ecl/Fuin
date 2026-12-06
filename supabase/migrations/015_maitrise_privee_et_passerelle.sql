-- =====================================================================
--  修  Migration 015 — Sceaux maîtrisés privés, coche du sommaire, Passerelle
-- ---------------------------------------------------------------------
--  À exécuter UNE FOIS dans Supabase → SQL Editor (après la 014).
--  Peut être relancée sans risque.
--  · Les sceaux qu'un shinobi coche « Je maîtrise ce sceau » ne sont visibles
--    que de lui-même : plus de liste « Maîtrisé par » sur la page d'un sceau
--    (même pour le Conclave), plus de compte ni de liste dans la console des
--    membres, plus de ligne dans le journal (et les anciennes sont effacées).
--  · Le sommaire reçoit, pour le shinobi connecté seulement, les sceaux qu'il
--    maîtrise : une coche verte s'affiche à gauche de leur nom.
--  · Nouvelle catégorie « Passerelle du 2ème au 3ème cercle », rangée entre
--    le deuxième et le troisième cercle, avec la fiche du désenclavement
--    (son adresse ne change pas : les liens déjà partagés marchent toujours).
-- =====================================================================

-- ---------------------------------------------------------------------
--  Sceaux maîtrisés : visibles du seul shinobi
-- ---------------------------------------------------------------------
-- Une fiche (sceau, index de cercle ou dossier) : sans la liste de ceux qui la maîtrisent
create or replace function public.fuin_page(p_token text, p_slug text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  p fuin.pages;
  c fuin.categories;
begin
  m := fuin.session_member(p_token);
  select * into p from fuin.pages where slug = trim(both '/' from coalesce(p_slug, ''));
  if not found then
    perform fuin.fail('FU404', 'Archive introuvable.');
  end if;
  select * into c from fuin.categories where id = p.category_id;

  if not fuin.can_view_page(m, c, p) then
    -- brouillons, sceaux MJ et catégories du Conclave : leur existence n'est jamais révélée
    if p.hidden or c.conclave_only or p.badge is not distinct from 'mj' then
      perform fuin.fail('FU404', 'Archive introuvable.');
    end if;
    perform fuin.fail('FU403', 'Archive scellée.', json_build_object(
      'category', c.name,
      'min_rank', greatest(c.min_rank, coalesce(p.min_rank, 1)),
      'conclave_only', c.conclave_only or p.badge is not distinct from 'mj'
    )::text);
  end if;

  return json_build_object(
    'page', json_build_object(
      'id', p.id, 'slug', p.slug, 'title', p.title, 'nav_title', coalesce(nullif(p.nav_title, ''), p.title),
      'kind', p.kind, 'badge', p.badge, 'kanji', p.kanji, 'icon_svg', p.icon_svg,
      'description', p.description, 'content_md', fuin.strip_secret(m, p.content_md), 'hidden', p.hidden,
      'min_rank', greatest(c.min_rank, coalesce(p.min_rank, 1)), 'updated_at', p.updated_at,
      'mastered', exists (select 1 from fuin.masteries w where w.member_id = m.id and w.page_id = p.id),
      'category', json_build_object('slug', c.slug, 'name', c.name, 'glyph', c.glyph,
        'index_slug', (select q.slug from fuin.pages q where q.category_id = c.id and q.kind = 'index' order by q.position limit 1))
    ),
    'slot', fuin.slot_json(p.id, m.is_conclave),
    'children', case when p.kind = 'index' then coalesce((
        select json_agg(json_build_object(
          'slug', q.slug, 'title', q.title, 'description', q.description, 'badge', q.badge,
          'kanji', q.kanji, 'icon_svg', q.icon_svg, 'slotted', fuin.is_slotted(q.id), 'hidden', q.hidden,
          'mastered', exists (select 1 from fuin.masteries w where w.member_id = m.id and w.page_id = q.id)
        ) order by q.position, q.title)
        from fuin.pages q
        where q.category_id = c.id and q.kind = 'seal' and fuin.can_view_page(m, c, q)
      ), '[]'::json) else null end,
    'related', coalesce((
        select json_agg(json_build_object('slug', r.slug, 'title', r.title, 'kanji', r.kanji))
        from (
          select q.slug, q.title, q.kanji
            from fuin.pages q
           where q.category_id = c.id and q.kind <> 'index' and q.id <> p.id and fuin.can_view_page(m, c, q)
           order by (q.position > p.position) desc, q.position, q.title
           limit 3
        ) r
      ), '[]'::json)
  );
end $$;

-- Le Conclave ne consulte plus les sceaux maîtrisés d'un shinobi
drop function if exists public.fuin_admin_member_masteries(text, uuid);

-- Liste des membres pour le Conclave : sans le nombre de sceaux maîtrisés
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
      'is_me', x.id = m.id
    ) order by x.is_conclave desc, x.rank desc, x.display_name)
    from fuin.members x
  ), '[]'::json);
end $$;

-- Cocher ou décocher un sceau maîtrisé : rien n'est écrit dans le journal du Conclave
create or replace function public.fuin_mastery_set(p_token text, p_page_id integer, p_on boolean)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  m fuin.members;
  p fuin.pages;
  c fuin.categories;
  v_on boolean := coalesce(p_on, false);
begin
  m := fuin.session_member(p_token);
  select * into p from fuin.pages where id = p_page_id;
  if not found or p.kind <> 'seal' then perform fuin.fail('FU404', 'Sceau introuvable.'); end if;
  select * into c from fuin.categories where id = p.category_id;
  if not fuin.can_view_page(m, c, p) then perform fuin.fail('FU404', 'Sceau introuvable.'); end if;
  if v_on then
    insert into fuin.masteries(member_id, page_id) values (m.id, p.id) on conflict do nothing;
  else
    delete from fuin.masteries where member_id = m.id and page_id = p.id;
  end if;
  return json_build_object('ok', true, 'mastered', v_on,
                           'total', (select count(*) from fuin.masteries where member_id = m.id));
end $$;

-- Les anciennes lignes du journal qui disaient qui maîtrise quoi
delete from fuin.audit_log where action in ('mastery.add', 'mastery.remove');

-- ---------------------------------------------------------------------
--  Sommaire : les sceaux maîtrisés du shinobi connecté
-- ---------------------------------------------------------------------
create or replace function public.fuin_bootstrap(p_token text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare m fuin.members;
begin
  m := fuin.session_member(p_token);
  return json_build_object(
    'member', fuin.member_json(m),
    'requests_pending', case when m.is_conclave
                          then (select count(*) from fuin.seal_requests where status = 'pending') end,
    'suggestions_new', case when m.is_conclave
                         then (select count(*) from fuin.suggestions where status = 'new') end,
    'active_trames', coalesce((select json_agg(json_build_object('id', t.id, 'title', t.title) order by t.started_at)
                                 from fuin.trames t
                                where t.status = 'active' and fuin.trame_visible(t, m)), '[]'::json),
    'categories', coalesce((
      select json_agg(json_build_object(
        'id', c.id, 'slug', c.slug, 'name', c.name, 'glyph', c.glyph, 'tagline', c.tagline,
        'min_rank', c.min_rank, 'conclave_only', c.conclave_only, 'show_on_home', c.show_on_home,
        'accessible', fuin.can_view_category(m, c),
        'seal_count', (select count(*) from fuin.pages p where p.category_id = c.id and p.kind = 'seal'
                         and not p.hidden and p.badge is distinct from 'mj'),
        'pages', case when fuin.can_view_category(m, c) then coalesce((
            select json_agg(json_build_object(
              'slug', p.slug, 'title', p.title, 'nav_title', coalesce(nullif(p.nav_title, ''), p.title),
              'kind', p.kind, 'badge', p.badge, 'kanji', p.kanji, 'hidden', p.hidden,
              'description', p.description, 'slotted', fuin.is_slotted(p.id),
              -- sceaux que le shinobi connecté maîtrise (coche verte du sommaire) : jamais ceux des autres
              'mastered', p.kind = 'seal' and exists (select 1 from fuin.masteries w where w.member_id = m.id and w.page_id = p.id)
            ) order by p.position, p.title)
            from fuin.pages p
            where p.category_id = c.id and fuin.can_view_page(m, c, p)
          ), '[]'::json) else '[]'::json end
      ) order by c.position, c.name)
      from fuin.categories c
      where m.is_conclave or not c.conclave_only   -- les catégories du Conclave n'existent pas pour les joueurs
    ), '[]'::json)
  );
end $$;

-- ---------------------------------------------------------------------
--  Catégorie « Passerelle du 2ème au 3ème cercle »
-- ---------------------------------------------------------------------
-- Créée une seule fois : si elle existe déjà (même modifiée par le Conclave), on n'y touche plus.
do $$
declare
  v_rank smallint;
  v_after integer;
  v_id integer;
begin
  select id into v_id from fuin.categories where slug = 'passerelle-2-3';
  if v_id is null then
    -- cercle minimum : celui de la fiche du désenclavement aujourd'hui (rien ne devient visible plus tôt)
    select min(greatest(c.min_rank, coalesce(p.min_rank, 1)))::smallint into v_rank
      from fuin.pages p join fuin.categories c on c.id = p.category_id
     where p.kind = 'seal' and (p.slug ~ 'desenclav' or p.title ilike '%senclav%')
       and c.slug in ('deuxieme-cercle', 'troisieme-cercle');
    -- rangée juste après le deuxième cercle : on renumérote les catégories de 10 en 10 sans changer leur ordre
    update fuin.categories c set position = r.n * 10
      from (select id, row_number() over (order by position, name) as n from fuin.categories) r
     where r.id = c.id;
    select position into v_after from fuin.categories where slug = 'deuxieme-cercle';
    insert into fuin.categories(slug, name, glyph, tagline, min_rank, conclave_only, show_on_home, position)
    values ('passerelle-2-3', 'Passerelle du 2ème au 3ème cercle', '橋',
            'Le désenclavement, du deuxième au troisième cercle.', coalesce(v_rank, 3), false, false,
            coalesce(v_after + 5, (select coalesce(max(position), 0) + 10 from fuin.categories)))
    returning id into v_id;
  end if;
  -- la fiche du désenclavement y passe, seulement si la passerelle est encore vide
  -- (installation neuve : le fichier d'import l'a rangée dans le troisième cercle).
  -- Son adresse ne change pas : les liens des autres fiches continuent de marcher.
  if not exists (select 1 from fuin.pages where category_id = v_id) then
    update fuin.pages p set category_id = v_id, position = 1
      from fuin.categories c
     where c.id = p.category_id and c.slug in ('deuxieme-cercle', 'troisieme-cercle')
       and p.kind = 'seal' and (p.slug ~ 'desenclav' or p.title ilike '%senclav%');
  end if;
end $$;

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

select 'Migration 015 appliquée : sceaux maîtrisés privés, coche du sommaire. '
       || coalesce((select 'Passerelle : ' || string_agg(p.title, ', ' order by p.position)
                      from fuin.pages p join fuin.categories c on c.id = p.category_id
                     where c.slug = 'passerelle-2-3'),
                   'Passerelle prête, mais aucune fiche du désenclavement trouvée : déplace-la depuis l''éditeur de sceaux (champ Catégorie).')
       as resultat;
