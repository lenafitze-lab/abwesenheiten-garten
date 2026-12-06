// Reine Logik der "send-push" Edge Function: welches Ereignis ausgelöst
// wurde, wer es bekommt und wie die Nachricht lautet. Bewusst ohne Imports
// und ohne Deno-APIs, damit dieselbe Datei auch in den Vitest-Unit-Tests
// der Angular-App läuft (siehe src/app/services/push-logik.spec.ts).

export type Rolle = 'trainer' | 'volti' | 'eltern';
export type TerminTyp = 'training' | 'anlass' | 'turnier';

/** Zeile aus trainings_anlaesse, wie sie der Datenbank-Trigger mitschickt. */
export interface TerminZeile {
  id: string;
  gruppe_id: string | null;
  typ: TerminTyp | null;
  titel: string;
  start: string;
  ende: string | null;
  ist_dauerauftrag: boolean | null;
  verfalldatum: string | null;
  ausnahme_von_id: string | null;
  bemerkung: string | null;
  abgesagt: boolean | null;
}

export type TerminAktion = 'neu' | 'geaendert' | 'abgesagt' | 'reaktiviert' | 'geloescht';
export type StatusAktion = 'abmeldung' | 'anmeldung';

export type PushEreignis =
  | {
      /** abmeldung = Wechsel auf "abwesend", anmeldung = Wechsel von "abwesend" zurück auf "anwesend". */
      art: StatusAktion;
      termin: TerminZeile;
      /** Vorname der Person, deren Status sich geändert hat. Der Grund wird bewusst nie mitgegeben. */
      name: string;
      /** profiles.id dieser Person (null bei Kind-Profilen ohne eigenes Konto). */
      betroffenerId: string | null;
      /** Vorname der auslösenden Person, nur gesetzt, wenn jemand ANDERES den Status geändert hat (z.B. Trainer). */
      ausloeserName: string | null;
    }
  | {
      art: TerminAktion;
      termin: TerminZeile;
      /** true = Aktion betrifft eine ganze Dauerauftrag-Serie (eine Nachricht statt einer pro Woche). */
      serie: boolean;
    }
  | {
      art: 'mitglied';
      gruppeId: string;
      mitgliedId: string;
      /** Vor- und Nachname des neuen Mitglieds. */
      name: string;
      rolle: Rolle;
    };

export interface PushNachricht {
  titel: string;
  text: string;
  /** Relativ zum Service-Worker-Scope, damit der GitHub-Pages-Base-Path automatisch stimmt. */
  url: string;
}

export interface Empfaengerprofil {
  id: string;
  rolle: Rolle;
}

/** Eine Nachricht und an wen sie geht. Ein Ereignis kann mehrere Versände haben (allgemein + persönlich). */
export interface Versand {
  empfaenger: string[];
  nachricht: PushNachricht;
}

/** Wer welche Ereignisse bekommt: alle Rollen alles - nur die auslösende Person nie. */
const ROLLEN_PRO_ART: Record<PushEreignis['art'], Rolle[]> = {
  abmeldung: ['trainer', 'volti', 'eltern'],
  anmeldung: ['trainer', 'volti', 'eltern'],
  neu: ['trainer', 'volti', 'eltern'],
  geaendert: ['trainer', 'volti', 'eltern'],
  abgesagt: ['trainer', 'volti', 'eltern'],
  reaktiviert: ['trainer', 'volti', 'eltern'],
  geloescht: ['trainer', 'volti', 'eltern'],
  mitglied: ['trainer', 'volti', 'eltern'],
};

export function empfaengerRollen(art: PushEreignis['art']): Rolle[] {
  return ROLLEN_PRO_ART[art];
}

export function gruppeVon(ereignis: PushEreignis): string | null {
  return ereignis.art === 'mitglied' ? ereignis.gruppeId : ereignis.termin.gruppe_id;
}

/**
 * Bestimmt, wer welche Nachricht bekommt. Die auslösende Person bekommt
 * nie etwas. Ändert jemand anderes (z.B. ein Trainer) den Status einer
 * Person, bekommt diese eine persönliche Nachricht ("Du wurdest ...") statt
 * der allgemeinen.
 */
export function planeVersand(
  profile: Empfaengerprofil[],
  ereignis: PushEreignis,
  ausloeserId: string | null,
): Versand[] {
  const rollen = empfaengerRollen(ereignis.art);
  const ausgeschlossen = new Set<string>();
  if (ausloeserId) {
    ausgeschlossen.add(ausloeserId);
  }

  const versaende: Versand[] = [];
  if (ereignis.art === 'abmeldung' || ereignis.art === 'anmeldung') {
    const betroffen = ereignis.betroffenerId;
    if (betroffen) {
      if (!ausgeschlossen.has(betroffen) && profile.some((p) => p.id === betroffen)) {
        versaende.push({ empfaenger: [betroffen], nachricht: bauePersoenlicheNachricht(ereignis) });
      }
      ausgeschlossen.add(betroffen);
    }
  }
  if (ereignis.art === 'mitglied') {
    ausgeschlossen.add(ereignis.mitgliedId);
  }

  const alle = profile.filter((p) => rollen.includes(p.rolle) && !ausgeschlossen.has(p.id)).map((p) => p.id);
  versaende.push({ empfaenger: alle, nachricht: baueNachricht(ereignis) });

  return versaende.filter((v) => v.empfaenger.length > 0);
}

const RELEVANTE_FELDER: (keyof TerminZeile)[] = ['titel', 'start', 'ende', 'bemerkung'];

/**
 * Leitet aus einer Änderung an trainings_anlaesse das Ereignis ab, oder
 * null, wenn dafür keine Nachricht verschickt werden soll.
 *
 * Serien: Eine Dauerauftrag-Serie besteht aus einer Basiszeile
 * (ist_dauerauftrag = true) und den Wochen-Instanzen (ausnahme_von_id =
 * Basis). Nachrichten zu Serien laufen ausschliesslich über die Basiszeile.
 * Inserts von Instanzen (Nachziehen neuer Wochen, Tage eines mehrtägigen
 * Anlasses) lösen nie etwas aus; Änderungen an Instanzen direkt nach einer
 * Serien-Änderung unterdrückt bereits der Datenbank-Trigger.
 */
export function bestimmeTerminEreignis(
  operation: 'INSERT' | 'UPDATE' | 'DELETE',
  neu: TerminZeile | null,
  alt: TerminZeile | null,
  jetzt: Date,
): PushEreignis | null {
  if (operation === 'INSERT') {
    if (!neu || neu.ausnahme_von_id) {
      return null;
    }
    return { art: 'neu', termin: neu, serie: Boolean(neu.ist_dauerauftrag) };
  }

  if (operation === 'DELETE') {
    if (!alt) {
      return null;
    }
    const serie = Boolean(alt.ist_dauerauftrag);
    if (!serie && terminIstVorbei(alt, jetzt)) {
      return null;
    }
    return { art: 'geloescht', termin: alt, serie };
  }

  if (!neu || !alt) {
    return null;
  }

  if (neu.ist_dauerauftrag) {
    // "Serie löschen" kürzt das Verfalldatum der Basiszeile auf gestern.
    const verfallGeaendert = neu.verfalldatum !== alt.verfalldatum;
    if (verfallGeaendert && neu.verfalldatum && neu.verfalldatum < datumZuerich(jetzt)) {
      return { art: 'geloescht', termin: alt, serie: true };
    }
    return relevantGeaendert(neu, alt) ? { art: 'geaendert', termin: neu, serie: true } : null;
  }

  if (terminIstVorbei(neu, jetzt) && terminIstVorbei(alt, jetzt)) {
    return null;
  }
  if (!alt.abgesagt && neu.abgesagt) {
    return { art: 'abgesagt', termin: neu, serie: false };
  }
  if (alt.abgesagt && !neu.abgesagt) {
    return { art: 'reaktiviert', termin: neu, serie: false };
  }
  return relevantGeaendert(neu, alt) ? { art: 'geaendert', termin: neu, serie: false } : null;
}

function relevantGeaendert(neu: TerminZeile, alt: TerminZeile): boolean {
  return RELEVANTE_FELDER.some((feld) => {
    if (feld === 'start' || feld === 'ende') {
      return zeitpunkt(neu[feld]) !== zeitpunkt(alt[feld]);
    }
    return (neu[feld] ?? null) !== (alt[feld] ?? null);
  });
}

// Postgres liefert Zeitstempel als "2026-10-21 16:00:00+00", das Frontend
// als "2026-10-21T16:00:00.000Z" - deshalb über die Millisekunden vergleichen.
function zeitpunkt(wert: unknown): number | null {
  return typeof wert === 'string' ? parseZeit(wert).getTime() : null;
}

export function terminIstVorbei(termin: TerminZeile, jetzt: Date): boolean {
  return parseZeit(termin.ende ?? termin.start).getTime() < jetzt.getTime();
}

function parseZeit(wert: string): Date {
  // "2026-10-21 16:00:00+00" ist kein von allen Engines akzeptiertes ISO-Format.
  return new Date(wert.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
}

const ZEITZONE = 'Europe/Zurich';

interface TypTexte {
  name: string;
  artikel: string;
  neu: string;
}

const TYP_TEXTE: Record<TerminTyp, TypTexte> = {
  training: { name: 'Training', artikel: 'das Training', neu: 'Neues Training' },
  anlass: { name: 'Anlass', artikel: 'den Anlass', neu: 'Neuer Anlass' },
  turnier: { name: 'Turnier', artikel: 'das Turnier', neu: 'Neues Turnier' },
};

const ROLLEN_NAMEN: Record<Rolle, string> = {
  trainer: 'Trainer',
  volti: 'Volti',
  eltern: 'Elternteil',
};

/** Allgemeine Nachricht an alle Empfänger*innen eines Ereignisses. */
export function baueNachricht(ereignis: PushEreignis): PushNachricht {
  if (ereignis.art === 'mitglied') {
    return {
      titel: 'Neues Mitglied',
      text: `${ereignis.name} ist der Gruppe als ${ROLLEN_NAMEN[ereignis.rolle]} beigetreten.`,
      url: 'tabs/abwesenheiten',
    };
  }

  const termin = ereignis.termin;
  const typ = TYP_TEXTE[termin.typ ?? 'training'];
  const wann = wannText(termin);
  const zumTermin = `tabs/abwesenheiten?termin=${termin.id}`;
  const zurListe = 'tabs/abwesenheiten';

  if (ereignis.art === 'abmeldung' || ereignis.art === 'anmeldung') {
    const fuer = `für ${typ.artikel} ${wann.replace(/^am /, 'vom ')}`;
    const verb = ereignis.art === 'abmeldung' ? 'abgemeldet' : 'wieder angemeldet';
    const text = ereignis.ausloeserName
      ? `${ereignis.ausloeserName} hat ${ereignis.name} ${fuer} ${verb}.`
      : `${ereignis.name} hat sich ${fuer} ${verb}.`;
    return { titel: ereignis.art === 'abmeldung' ? 'Abmeldung' : 'Wieder angemeldet', text, url: zumTermin };
  }

  if ('serie' in ereignis && ereignis.serie) {
    const rhythmus = `${typ.name} «${termin.titel}» jeden ${wochentag(termin.start)} ${uhrzeit(termin.start)}`;
    switch (ereignis.art) {
      case 'neu':
        return { titel: 'Neue Serie', text: `${rhythmus}${bisText(termin)}`, url: zurListe };
      case 'geloescht':
        return { titel: 'Serie gelöscht', text: `${rhythmus} findet nicht mehr statt.`, url: zurListe };
      default:
        return { titel: 'Serie geändert', text: `Neu: ${rhythmus}`, url: zurListe };
    }
  }

  const titel = `«${termin.titel}»`;
  switch (ereignis.art) {
    case 'neu':
      return { titel: typ.neu, text: `${titel} ${wann}`, url: zumTermin };
    case 'abgesagt':
      return { titel: `${typ.name} abgesagt`, text: `${titel} ${wann} fällt aus.`, url: zumTermin };
    case 'reaktiviert':
      return { titel: `${typ.name} findet statt`, text: `${titel} ${wann} findet wieder statt.`, url: zumTermin };
    case 'geloescht':
      return { titel: `${typ.name} gelöscht`, text: `${titel} ${wann} wurde gelöscht.`, url: zurListe };
    default:
      return { titel: `${typ.name} geändert`, text: `${titel} neu ${wann}`, url: zumTermin };
  }
}

/** Persönliche Nachricht an die Person, deren Status jemand anderes geändert hat. */
export function bauePersoenlicheNachricht(
  ereignis: Extract<PushEreignis, { art: StatusAktion }>,
): PushNachricht {
  const typ = TYP_TEXTE[ereignis.termin.typ ?? 'training'];
  const fuer = `für ${typ.artikel} ${wannText(ereignis.termin).replace(/^am /, 'vom ')}`;
  const wer = ereignis.ausloeserName ?? 'Jemand';
  return ereignis.art === 'abmeldung'
    ? { titel: 'Du wurdest abgemeldet', text: `${wer} hat dich ${fuer} abgemeldet.`, url: `tabs/abwesenheiten?termin=${ereignis.termin.id}` }
    : { titel: 'Du wurdest angemeldet', text: `${wer} hat dich ${fuer} wieder angemeldet.`, url: `tabs/abwesenheiten?termin=${ereignis.termin.id}` };
}

/**
 * Payload im Format, das der Angular Service Worker (ngsw-worker.js)
 * versteht: "notification" wird direkt angezeigt, "onActionClick" öffnet
 * beim Antippen die App bzw. navigiert ein offenes Fenster dorthin.
 */
export function baueSwPayload(nachricht: PushNachricht): Record<string, unknown> {
  return {
    notification: {
      title: nachricht.titel,
      body: nachricht.text,
      icon: 'icons/icon-192x192-v4.png',
      lang: 'de-CH',
      data: {
        onActionClick: {
          default: { operation: 'navigateLastFocusedOrOpen', url: nachricht.url },
        },
      },
    },
  };
}

// "am Di, 20.10. um 18:00" bzw. bei mehrtägigen Anlässen "vom Sa, 25.10. bis So, 26.10."
function wannText(termin: TerminZeile): string {
  const start = termin.start;
  if (termin.ende && datumZuerich(parseZeit(termin.ende)) !== datumZuerich(parseZeit(start))) {
    return `vom ${kurzdatum(start)} bis ${kurzdatum(termin.ende)}`;
  }
  return `am ${kurzdatum(start)} um ${uhrzeit(start)}`;
}

function bisText(termin: TerminZeile): string {
  if (!termin.verfalldatum) {
    return '';
  }
  const [jahr, monat, tag] = termin.verfalldatum.split('-');
  return ` (bis ${tag}.${monat}.${jahr})`;
}

function teile(wert: string, optionen: Intl.DateTimeFormatOptions): Record<string, string> {
  const ergebnis: Record<string, string> = {};
  for (const teil of new Intl.DateTimeFormat('de-CH', { timeZone: ZEITZONE, ...optionen }).formatToParts(parseZeit(wert))) {
    ergebnis[teil.type] = teil.value;
  }
  return ergebnis;
}

function kurzdatum(wert: string): string {
  const t = teile(wert, { weekday: 'short', day: '2-digit', month: '2-digit' });
  return `${t['weekday'].replace('.', '')}, ${t['day']}.${t['month']}.`;
}

function wochentag(wert: string): string {
  return teile(wert, { weekday: 'long' })['weekday'];
}

function uhrzeit(wert: string): string {
  const t = teile(wert, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${t['hour']}:${t['minute']}`;
}

/** Kalenderdatum in Zürich als "YYYY-MM-DD" (vergleichbar mit verfalldatum). */
export function datumZuerich(datum: Date): string {
  const t: Record<string, string> = {};
  for (const teil of new Intl.DateTimeFormat('en-CA', {
    timeZone: ZEITZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(datum)) {
    t[teil.type] = teil.value;
  }
  return `${t['year']}-${t['month']}-${t['day']}`;
}
