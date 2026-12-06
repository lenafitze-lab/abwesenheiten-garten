-- Einladungscodes werden ab jetzt ausschliesslich serverseitig geprüft.
-- Bisher standen die Codes als Konstanten im Frontend (und damit im
-- ausgelieferten JavaScript), und die Rolle wurde vom Client frei in
-- profiles geschrieben. Neu:
--   * Tabelle "einladungscodes" - für Clients weder les- noch schreibbar.
--   * RPC "einladungscode_pruefen" - verrät nur, ob ein Code gültig ist und
--     welche Rollen er erlaubt (für den Registrierungs-Flow).
--   * RPC "profil_anlegen" - legt das eigene Profil an und prüft dabei den
--     Code erneut; Rolle und Gruppe kommen aus dem Code, nicht vom Client.
--   * Direkter Insert in profiles durch Clients ist nicht mehr erlaubt.
--   * Rolle und Gruppe eines bestehenden Profils kann ein Client nicht
--     mehr selbst ändern (sonst liesse sich die Prüfung umgehen).
--
-- WICHTIG: Diese Migration legt KEINE Codes an. Lokal kommen Test-Codes
-- aus supabase/seed.sql. Für die produktive Datenbank die echten Codes
-- separat (z.B. im Supabase SQL-Editor) eintragen - nie ins Repo:
--   insert into einladungscodes (code, gruppe_id, erlaubte_rollen)
--   select '<NEUER-CODE>', id, array['volti','eltern'] from gruppen where name = 'Garten Sen. 1';

create table einladungscodes (
  code text primary key check (code = upper(trim(code)) and length(code) >= 6),
  gruppe_id uuid not null references gruppen(id) on delete cascade,
  erlaubte_rollen text[] not null check (
    cardinality(erlaubte_rollen) >= 1
    and erlaubte_rollen <@ array['trainer', 'volti', 'eltern']
  ),
  aktiv boolean not null default true,
  erstellt_am timestamptz not null default now()
);

-- RLS an, aber bewusst ohne Policies: anon/authenticated sehen nichts.
alter table einladungscodes enable row level security;
revoke all on table einladungscodes from anon, authenticated;

-- ============ Code prüfen (vor dem Konto-Anlegen) ============
-- Gibt bei ungültigem/inaktivem Code null zurück, sonst die erlaubten
-- Rollen. Muss für anon aufrufbar sein, da zu diesem Zeitpunkt noch kein
-- Konto existiert.
create or replace function public.einladungscode_pruefen(p_code text)
returns text[]
language sql
security definer
set search_path = public
stable
as $$
  select erlaubte_rollen
  from einladungscodes
  where code = upper(trim(p_code))
    and aktiv;
$$;

revoke all on function public.einladungscode_pruefen(text) from public;
grant execute on function public.einladungscode_pruefen(text) to anon, authenticated;

-- ============ Eigenes Profil anlegen ============
create or replace function public.profil_anlegen(
  p_code text,
  p_rolle text,
  p_vorname text,
  p_nachname text,
  p_bild text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_eintrag einladungscodes%rowtype;
begin
  if v_uid is null then
    raise exception 'Nicht angemeldet.' using errcode = '42501';
  end if;

  if exists (select 1 from profiles where id = v_uid) then
    raise exception 'Profil existiert bereits.' using errcode = '23505';
  end if;

  select * into v_eintrag
  from einladungscodes
  where code = upper(trim(p_code))
    and aktiv;

  if not found then
    raise exception 'Ungültiger Einladungscode.' using errcode = '22023';
  end if;

  if not (lower(p_rolle) = any (v_eintrag.erlaubte_rollen)) then
    raise exception 'Diese Rolle ist mit diesem Einladungscode nicht erlaubt.' using errcode = '42501';
  end if;

  if coalesce(trim(p_vorname), '') = '' or coalesce(trim(p_nachname), '') = '' then
    raise exception 'Vor- und Nachname sind Pflichtfelder.' using errcode = '22023';
  end if;

  insert into profiles (id, rolle, vorname, nachname, bild, gruppe_id)
  values (v_uid, lower(p_rolle), trim(p_vorname), trim(p_nachname), p_bild, v_eintrag.gruppe_id);
end;
$$;

revoke all on function public.profil_anlegen(text, text, text, text, text) from public;
grant execute on function public.profil_anlegen(text, text, text, text, text) to authenticated;

-- ============ profiles absichern ============
-- Ohne diese Policy darf ein Client keine profiles-Zeile mehr direkt
-- einfügen (z.B. mit rolle = 'trainer' an der Code-Prüfung vorbei).
drop policy if exists "Eigenes Profil anlegen" on profiles;

-- "Eigenes Profil bearbeiten" erlaubt Updates der eigenen Zeile - ohne
-- diesen Trigger könnte sich ein Volti per API selbst zum Trainer machen.
-- Gilt nur für Aufrufe aus der App (anon/authenticated); service_role
-- (Edge Functions, Dashboard) und direkte DB-Zugriffe sind nicht betroffen.
create or replace function public.profiles_rolle_gruppe_schuetzen()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated')
     and (new.rolle is distinct from old.rolle or new.gruppe_id is distinct from old.gruppe_id) then
    raise exception 'Rolle und Gruppe können nicht geändert werden.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profiles_rolle_gruppe_schuetzen
before update on profiles
for each row execute function public.profiles_rolle_gruppe_schuetzen();
