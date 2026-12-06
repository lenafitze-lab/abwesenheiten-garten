import {
  baueNachricht,
  bauePersoenlicheNachricht,
  baueSwPayload,
  bestimmeTerminEreignis,
  Empfaengerprofil,
  planeVersand,
  PushEreignis,
  TerminZeile,
} from '../../../supabase/functions/send-push/push-logik';

// Die Logik lebt bei der Edge Function (Deno), ist aber bewusst frei von
// Deno-APIs, damit sie hier mit Vitest getestet werden kann.

const JETZT = new Date('2026-10-17T10:00:00Z');

function termin(teil: Partial<TerminZeile> = {}): TerminZeile {
  return {
    id: 'event-1',
    gruppe_id: 'gruppe-1',
    typ: 'training',
    titel: 'Abendtraining',
    // Di, 20.10.2026, 18:00 Zürcher Zeit (Sommerzeit bis 25.10. -> UTC+2)
    start: '2026-10-20T16:00:00+00:00',
    ende: '2026-10-20T17:30:00+00:00',
    ist_dauerauftrag: false,
    verfalldatum: null,
    ausnahme_von_id: null,
    bemerkung: null,
    abgesagt: false,
    ...teil,
  };
}

const GRUPPE: Empfaengerprofil[] = [
  { id: 'trainer-1', rolle: 'trainer' },
  { id: 'volti-anna', rolle: 'volti' },
  { id: 'volti-ben', rolle: 'volti' },
  { id: 'eltern-1', rolle: 'eltern' },
];

function statusEreignis(
  art: 'abmeldung' | 'anmeldung',
  ausloeserName: string | null = null,
): Extract<PushEreignis, { art: 'abmeldung' | 'anmeldung' }> {
  return { art, termin: termin(), name: 'Anna', betroffenerId: 'volti-anna', ausloeserName };
}

describe('Push-Empfänger', () => {
  it.each(['abmeldung', 'anmeldung'] as const)('%s durch die Person selbst: alle anderen inkl. Eltern', (art) => {
    const versaende = planeVersand(GRUPPE, statusEreignis(art), 'volti-anna');
    expect(versaende).toHaveLength(1);
    expect(versaende[0].empfaenger).toEqual(['trainer-1', 'volti-ben', 'eltern-1']);
  });

  it('Trainer meldet Anna ab: Anna bekommt eine persönliche Nachricht, alle anderen die allgemeine, der Trainer keine', () => {
    const versaende = planeVersand(GRUPPE, statusEreignis('abmeldung', 'Lena'), 'trainer-1');
    expect(versaende).toEqual([
      { empfaenger: ['volti-anna'], nachricht: expect.objectContaining({ titel: 'Du wurdest abgemeldet' }) },
      { empfaenger: ['volti-ben', 'eltern-1'], nachricht: expect.objectContaining({ titel: 'Abmeldung' }) },
    ]);
  });

  it.each(['neu', 'geaendert', 'abgesagt', 'reaktiviert', 'geloescht'] as const)(
    'Termin "%s": alle Rollen inkl. Eltern',
    (art) => {
      const versaende = planeVersand(GRUPPE, { art, termin: termin(), serie: false }, null);
      expect(versaende[0].empfaenger).toEqual(['trainer-1', 'volti-anna', 'volti-ben', 'eltern-1']);
    },
  );

  it('Termin: der Trainer, der ihn erstellt hat, bekommt selbst keine Nachricht', () => {
    const versaende = planeVersand(GRUPPE, { art: 'neu', termin: termin(), serie: false }, 'trainer-1');
    expect(versaende[0].empfaenger).not.toContain('trainer-1');
  });

  it('Neues Mitglied: alle anderen der Gruppe, aber nicht das neue Mitglied selbst', () => {
    const ereignis: PushEreignis = { art: 'mitglied', gruppeId: 'gruppe-1', mitgliedId: 'volti-ben', name: 'Ben Beispiel', rolle: 'volti' };
    const versaende = planeVersand(GRUPPE, ereignis, 'volti-ben');
    expect(versaende).toEqual([
      {
        empfaenger: ['trainer-1', 'volti-anna', 'eltern-1'],
        nachricht: expect.objectContaining({ text: 'Ben Beispiel ist der Gruppe als Volti beigetreten.' }),
      },
    ]);
  });

  it('kein Versand, wenn niemand ausser der auslösenden Person in der Gruppe ist', () => {
    const versaende = planeVersand([{ id: 'trainer-1', rolle: 'trainer' }], { art: 'neu', termin: termin(), serie: false }, 'trainer-1');
    expect(versaende).toEqual([]);
  });
});

describe('Push-Ereignis aus Änderungen an trainings_anlaesse', () => {
  it('neuer einmaliger Termin -> "neu"', () => {
    expect(bestimmeTerminEreignis('INSERT', termin(), null, JETZT)).toMatchObject({ art: 'neu', serie: false });
  });

  it('neue Serie -> genau ein "neu"-Ereignis für die Basiszeile, keines für die Wochen-Instanzen', () => {
    const basis = termin({ id: 'basis-1', ist_dauerauftrag: true });
    expect(bestimmeTerminEreignis('INSERT', basis, null, JETZT)).toMatchObject({ art: 'neu', serie: true });
    expect(bestimmeTerminEreignis('INSERT', termin({ ausnahme_von_id: 'basis-1' }), null, JETZT)).toBeNull();
  });

  it('Absage -> "abgesagt", Reaktivieren -> "reaktiviert"', () => {
    const offen = termin();
    const abgesagt = termin({ abgesagt: true });
    expect(bestimmeTerminEreignis('UPDATE', abgesagt, offen, JETZT)?.art).toBe('abgesagt');
    expect(bestimmeTerminEreignis('UPDATE', offen, abgesagt, JETZT)?.art).toBe('reaktiviert');
  });

  it('Zeitstempel im Postgres- und im ISO-Format gelten als gleich (keine Schein-Änderung)', () => {
    const alt = termin({ start: '2026-10-20 16:00:00+00', ende: '2026-10-20 17:30:00+00' });
    expect(bestimmeTerminEreignis('UPDATE', termin(), alt, JETZT)).toBeNull();
  });

  it('geänderte Uhrzeit -> "geaendert"', () => {
    const neu = termin({ start: '2026-10-20T16:30:00+00:00' });
    expect(bestimmeTerminEreignis('UPDATE', neu, termin(), JETZT)?.art).toBe('geaendert');
  });

  it('"Serie löschen" (Verfalldatum der Basiszeile auf gestern) -> ein "geloescht" für die ganze Serie', () => {
    const alt = termin({ ist_dauerauftrag: true });
    const neu = termin({ ist_dauerauftrag: true, verfalldatum: '2026-10-16' });
    expect(bestimmeTerminEreignis('UPDATE', neu, alt, JETZT)).toMatchObject({ art: 'geloescht', serie: true });
  });

  it('Änderungen an bereits vergangenen Einzelterminen werden nicht gemeldet', () => {
    const vorbei = termin({ start: '2026-10-01T16:00:00+00:00', ende: '2026-10-01T17:30:00+00:00' });
    expect(bestimmeTerminEreignis('DELETE', null, vorbei, JETZT)).toBeNull();
  });
});

describe('Push-Texte', () => {
  it('Abmeldung nennt Name, Datum und Uhrzeit, aber nie einen Grund', () => {
    const nachricht = baueNachricht(statusEreignis('abmeldung'));
    expect(nachricht.text).toBe('Anna hat sich für das Training vom Di, 20.10. um 18:00 abgemeldet.');
    expect(nachricht.url).toBe('tabs/abwesenheiten?termin=event-1');
  });

  it('Wiederanmeldung', () => {
    expect(baueNachricht(statusEreignis('anmeldung'))).toMatchObject({
      titel: 'Wieder angemeldet',
      text: 'Anna hat sich für das Training vom Di, 20.10. um 18:00 wieder angemeldet.',
    });
  });

  it('Status durch Trainer geändert: allgemeine und persönliche Nachricht nennen den Trainer', () => {
    expect(baueNachricht(statusEreignis('abmeldung', 'Lena')).text).toBe(
      'Lena hat Anna für das Training vom Di, 20.10. um 18:00 abgemeldet.',
    );
    expect(bauePersoenlicheNachricht(statusEreignis('anmeldung', 'Lena'))).toMatchObject({
      titel: 'Du wurdest angemeldet',
      text: 'Lena hat dich für das Training vom Di, 20.10. um 18:00 wieder angemeldet.',
    });
  });

  it('Serie: eine Nachricht mit Wochentag und Uhrzeit', () => {
    const nachricht = baueNachricht({ art: 'neu', termin: termin({ ist_dauerauftrag: true }), serie: true });
    expect(nachricht.titel).toBe('Neue Serie');
    expect(nachricht.text).toBe('Training «Abendtraining» jeden Dienstag 18:00');
  });

  it('Absage eines einzelnen Termins', () => {
    const nachricht = baueNachricht({ art: 'abgesagt', termin: termin(), serie: false });
    expect(nachricht).toEqual({
      titel: 'Training abgesagt',
      text: '«Abendtraining» am Di, 20.10. um 18:00 fällt aus.',
      url: 'tabs/abwesenheiten?termin=event-1',
    });
  });

  it('mehrtägiger Anlass: Zeitraum statt Uhrzeit', () => {
    const anlass = termin({ typ: 'anlass', titel: 'Turnier Bern', start: '2026-10-24T07:00:00+00:00', ende: '2026-10-25T15:00:00+00:00' });
    expect(baueNachricht({ art: 'neu', termin: anlass, serie: false })).toMatchObject({
      titel: 'Neuer Anlass',
      text: '«Turnier Bern» vom Sa, 24.10. bis So, 25.10.',
    });
  });

  it('Texte verwenden Schweizer Schreibweise (kein ß)', () => {
    const arten = ['neu', 'geaendert', 'abgesagt', 'reaktiviert', 'geloescht'] as const;
    for (const art of arten) {
      for (const serie of [true, false]) {
        const { titel, text } = baueNachricht({ art, termin: termin({ ist_dauerauftrag: serie }), serie });
        expect(`${titel} ${text}`).not.toContain('ß');
      }
    }
  });

  it('Payload im Format des Angular Service Workers mit relativer URL (Base-Path von GitHub Pages)', () => {
    const payload = baueSwPayload({ titel: 'T', text: 'B', url: 'tabs/abwesenheiten?termin=event-1' });
    expect(payload).toMatchObject({
      notification: {
        title: 'T',
        body: 'B',
        data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: 'tabs/abwesenheiten?termin=event-1' } } },
      },
    });
  });
});
