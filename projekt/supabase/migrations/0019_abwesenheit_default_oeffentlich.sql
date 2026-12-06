-- Neue Abwesenheiten sind standardmässig öffentlich (Grund für die ganze
-- Gruppe sichtbar). Wer den Grund nur dem Trainer zeigen will, aktiviert
-- den Privat-Schalter beim Eintragen selbst.
--
-- Ändert bewusst NUR den Default für künftige Zeilen. Bestehende Einträge
-- behalten ihren gespeicherten ist_privat-Wert (kein UPDATE).
alter table abwesenheiten
  alter column ist_privat set default false;
