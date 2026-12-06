-- ============================================================
-- Lokale Testdaten - NUR für `supabase db reset` auf der lokalen
-- Entwicklungsdatenbank. Alle Codes, E-Mails und Passwörter sind
-- Fake-Werte und dürfen nie produktiv verwendet werden.
--
-- Testkonten (Passwort jeweils: test1234)
--   trainer@test.local   Trainer
--   volti@test.local     Volti  (Abwesenheit PRIVAT)
--   volti2@test.local    Volti  (Abwesenheit ÖFFENTLICH)
--   eltern@test.local    Eltern
--
-- Einladungscodes (Fake)
--   TEST-TRAINER-0000   -> Rolle Trainer
--   TEST-GRUPPE-0000    -> Rolle Volti oder Eltern (Auswahl)
--   TEST-INAKTIV-0000   -> deaktiviert, muss abgelehnt werden
-- ============================================================

-- ---------- Einladungscodes ----------
insert into einladungscodes (code, gruppe_id, erlaubte_rollen, aktiv)
select v.code, g.id, v.rollen, v.aktiv
from gruppen g
cross join (values
  ('TEST-TRAINER-0000', array['trainer'],          true),
  ('TEST-GRUPPE-0000',  array['volti', 'eltern'],  true),
  ('TEST-INAKTIV-0000', array['volti', 'eltern'],  false)
) as v(code, rollen, aktiv)
where g.name = 'Garten Sen. 1';

-- ---------- Auth-Benutzer ----------
-- Feste UUIDs, damit die Testdaten unten darauf verweisen können.
-- Die leeren Token-Spalten müssen '' statt NULL sein, sonst schlägt der
-- Login über GoTrue fehl.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
)
select
  '00000000-0000-0000-0000-000000000000',
  u.id,
  'authenticated',
  'authenticated',
  u.email,
  extensions.crypt('test1234', extensions.gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  now(),
  now(),
  '', '', '', ''
from (values
  ('11111111-1111-1111-1111-111111111111'::uuid, 'trainer@test.local'),
  ('22222222-2222-2222-2222-222222222222'::uuid, 'volti@test.local'),
  ('33333333-3333-3333-3333-333333333333'::uuid, 'volti2@test.local'),
  ('44444444-4444-4444-4444-444444444444'::uuid, 'eltern@test.local')
) as u(id, email);

insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
select
  gen_random_uuid(),
  u.id,
  u.id::text,
  'email',
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  now(), now(), now()
from auth.users u
where u.email like '%@test.local';

-- ---------- Profile ----------
-- Direkt als Datenbank-Owner eingefügt (Seed läuft ohne RLS), daher am
-- RPC "profil_anlegen" vorbei - für Testdaten in Ordnung.
insert into profiles (id, rolle, vorname, nachname, gruppe_id)
select p.id, p.rolle, p.vorname, p.nachname, g.id
from gruppen g
cross join (values
  ('11111111-1111-1111-1111-111111111111'::uuid, 'trainer', 'Tina',    'Trainer'),
  ('22222222-2222-2222-2222-222222222222'::uuid, 'volti',   'Vera',    'Privat'),
  ('33333333-3333-3333-3333-333333333333'::uuid, 'volti',   'Valentin','Offen'),
  ('44444444-4444-4444-4444-444444444444'::uuid, 'eltern',  'Erika',   'Eltern')
) as p(id, rolle, vorname, nachname)
where g.name = 'Garten Sen. 1';

-- ---------- Trainings ----------
-- Eines in der Zukunft (Tab "Bevorstehend") und eines in der Vergangenheit
-- (Tab "Abgeschlossen"), beide mit je einer privaten und einer öffentlichen
-- Abwesenheit.
insert into trainings_anlaesse (id, gruppe_id, typ, titel, start, ende)
select t.id, g.id, 'training', t.titel, t.start, t.start + interval '2 hours'
from gruppen g
cross join (values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, 'Training (Test, bevorstehend)',
     date_trunc('day', now()) + interval '2 days 18 hours'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid, 'Training (Test, abgeschlossen)',
     date_trunc('day', now()) - interval '2 days' + interval '18 hours')
) as t(id, titel, start)
where g.name = 'Garten Sen. 1';

-- ---------- Abwesenheiten ----------
insert into abwesenheiten (event_id, profile_id, status, grund, ist_privat, gemeldet_von)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '22222222-2222-2222-2222-222222222222', 'abwesend', 'Arzttermin',  true,  '22222222-2222-2222-2222-222222222222'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-3333-3333-333333333333', 'abwesend', 'Ferien',      false, '33333333-3333-3333-3333-333333333333'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 'abwesend', 'Familienfest', true,  '22222222-2222-2222-2222-222222222222'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '33333333-3333-3333-3333-333333333333', 'abwesend', 'Schulreise',  false, '33333333-3333-3333-3333-333333333333');
