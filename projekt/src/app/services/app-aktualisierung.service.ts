import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SwPush } from '@angular/service-worker';

export interface AktualisierungsAnstoss {
  /** Zählt bei jedem Anstoss hoch; 0 = noch keiner seit App-Start. */
  nr: number;
  /** true, wenn der Anstoss vom Antippen einer Push-Benachrichtigung kommt. */
  ausBenachrichtigung: boolean;
}

// Kommen "Benachrichtigung angetippt" und "App wieder sichtbar" fast
// gleichzeitig, reicht ein einziges Neuladen.
const MIN_ABSTAND_MS = 1500;

/**
 * Meldet, wann die angezeigten Daten veraltet sein können und neu geladen
 * werden sollen:
 *  - die App kommt wieder in den Vordergrund (Tab/App war im Hintergrund;
 *    die Realtime-Verbindung wird dort vom Betriebssystem oft getrennt, und
 *    Änderungen aus dieser Zeit kommen sonst nie an),
 *  - eine Push-Benachrichtigung wurde angetippt, während die App schon
 *    offen war (der Service Worker holt das Fenster dann je nach Gerät nur
 *    in den Vordergrund, ohne es neu zu laden).
 * Seiten/Komponenten reagieren per effect() auf das Signal "anstoss".
 */
@Injectable({ providedIn: 'root' })
export class AppAktualisierungService {
  private readonly router = inject(Router);
  // Optional: in Unit-Tests und bei deaktiviertem Service Worker gibt es kein SwPush.
  private readonly swPush = inject(SwPush, { optional: true });

  private readonly _anstoss = signal<AktualisierungsAnstoss>({ nr: 0, ausBenachrichtigung: false });
  readonly anstoss = this._anstoss.asReadonly();

  private letzterAnstoss = 0;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.anstossen(false);
      }
    });

    if (this.swPush?.isEnabled) {
      this.swPush.notificationClicks.subscribe(({ notification }) => {
        const url = (notification.data as { onActionClick?: { default?: { url?: string } } } | undefined)
          ?.onActionClick?.default?.url;
        if (url) {
          void this.router.navigateByUrl('/' + url.replace(/^\/+/, ''));
        }
        this.anstossen(true);
      });
    }
  }

  private anstossen(ausBenachrichtigung: boolean): void {
    const jetzt = Date.now();
    // Ein Benachrichtigungs-Klick darf einen gerade erfolgten "sichtbar"-
    // Anstoss noch ergänzen (damit der Termin hervorgehoben wird), sonst
    // werden Doppelungen innerhalb kurzer Zeit verworfen.
    if (!ausBenachrichtigung && jetzt - this.letzterAnstoss < MIN_ABSTAND_MS) {
      return;
    }
    this.letzterAnstoss = jetzt;
    this._anstoss.update((alt) => ({ nr: alt.nr + 1, ausBenachrichtigung }));
  }
}
