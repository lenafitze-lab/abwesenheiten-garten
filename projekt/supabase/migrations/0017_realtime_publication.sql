-- Schaltet Supabase Realtime für die Tabellen ein, auf die die App live
-- lauscht (AbsenzenService.abonniereEvent, PacklisteService.abonniereGruppe).
-- Auf der alten DB war das nur im Dashboard angeklickt und fehlte deshalb
-- nach dem Umzug auf die neue DB: Abmeldungen und abgehakte Packlisten-
-- Items erschienen erst nach einem Neustart der App.
do $$
declare
  tabelle text;
begin
  foreach tabelle in array array['abwesenheiten', 'packliste_items'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = tabelle
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tabelle);
    end if;
  end loop;
end;
$$;

-- Ohne "replica identity full" enthalten UPDATE/DELETE-Events nur den
-- Primärschlüssel der alten Zeile; die Filter der App (event_id bzw.
-- gruppe_id) brauchen aber die vollständige Zeile.
alter table abwesenheiten replica identity full;
alter table packliste_items replica identity full;
