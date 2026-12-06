-- Registriert sich eine Eltern-Person, soll keine "Neues Mitglied"-
-- Benachrichtigung verschickt werden. Trainer und Volti lösen sie
-- weiterhin aus.
--
-- Gefiltert wird direkt im Trigger (WHEN), damit für Eltern gar kein
-- Aufruf an die Edge Function "send-push" entsteht. Funktion
-- push_profiles() aus 0018 bleibt unverändert. Es werden keine Daten
-- verändert.
drop trigger if exists push_profiles on profiles;

create trigger push_profiles
after insert on profiles
for each row
when (new.rolle is distinct from 'eltern')
execute function public.push_profiles();
