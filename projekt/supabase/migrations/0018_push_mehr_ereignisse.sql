-- Mehr Push-Benachrichtigungen (Empfänger*innen und Texte bestimmt
-- weiterhin die Edge Function "send-push"):
--   * Abwesenheiten: nicht mehr nur der Wechsel auf "abwesend", sondern
--     jeder Statuswechsel - also auch, wenn sich jemand wieder anmeldet.
--   * Neues Mitglied: Registrierung in der Gruppe (Insert in profiles).

-- Ersetzt die Funktion aus 0016; der Trigger "push_abwesenheiten"
-- (after insert or update of status) bleibt bestehen.
create or replace function public.push_abwesenheiten()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- Ohne Zeile gilt man als "anwesend" (Default). Eine neue Zeile mit
    -- "anwesend" ändert also nichts und wird nicht gemeldet.
    if new.status is distinct from 'abwesend' then
      return null;
    end if;
  elsif new.status is not distinct from old.status then
    return null;
  end if;

  -- Der Grund wird bewusst NICHT mitgeschickt.
  perform public.push_ausloesen(jsonb_build_object(
    'tabelle', 'abwesenheiten',
    'operation', tg_op,
    'record', jsonb_build_object(
      'event_id', new.event_id,
      'profile_id', new.profile_id,
      'kind_profile_id', new.kind_profile_id,
      'status', new.status
    ),
    'old_record', null,
    'ausloeser_id', auth.uid()
  ));
  return null;
end;
$$;

create or replace function public.push_profiles()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.push_ausloesen(jsonb_build_object(
    'tabelle', 'profiles',
    'operation', tg_op,
    'record', jsonb_build_object(
      'id', new.id,
      'vorname', new.vorname,
      'nachname', new.nachname,
      'rolle', new.rolle,
      'gruppe_id', new.gruppe_id
    ),
    'old_record', null,
    'ausloeser_id', auth.uid()
  ));
  return null;
end;
$$;

create trigger push_profiles
after insert on profiles
for each row execute function public.push_profiles();
