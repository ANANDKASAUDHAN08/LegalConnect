import { Injectable, inject, PLATFORM_ID, signal, computed } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../environments/environment';

export type MapProviderStatus = 'idle' | 'loading' | 'ready' | 'failed';
export type GoogleMapsFailureReason =
  | 'missing_key'
  | 'disabled_by_config'
  | 'billing_disabled'
  | 'auth_failure'
  | 'quota_exceeded'
  | 'script_error'
  | 'timeout'
  | 'runtime_error'
  | 'dom_error'
  | 'geocoder_denied'
  | 'probe_error'
  | null;

export interface BackendMapConfig {
  provider: 'google' | 'free';
  googleMapsEnabled: boolean;
  googleMapsApiKey: string | null;
  reason?: string;
  styles?: {
    light?: string;
    dark?: string;
  };
  fallbackTiles?: {
    light?: string[];
    dark?: string[];
    osm?: string[];
  };
}

const SESSION_FAIL_KEY = 'lc_gmaps_failed_fp';
const SESSION_FAIL_TS_KEY = 'lc_gmaps_failed_ts';
const SESSION_BACKEND_CFG_KEY = 'lc_gmaps_backend_cfg_v1';
const SESSION_BACKEND_CFG_TTL_MS = 2 * 60 * 1000; // Re-validate backend config every 2 minutes
const SESSION_FAIL_TTL_MS = 15 * 60 * 1000; // Re-evaluate after 15 minutes or if key changes
const SDK_LOAD_TIMEOUT_MS = 6500;
const BACKEND_CFG_TIMEOUT_MS = 2800;

/**
 * Enterprise Google Maps Lazy Loader & Health Monitor Service
 *
 * - Reads API key from environment (or runtime window override)
 * - Short-circuits immediately (0ms, zero network waste) if key is missing/placeholder
 * - Hooks `window.gm_authFailure` before SDK load to detect billing/key/quota errors
 * - Observes rendered map containers & Places inputs to catch silent/async Google error overlays
 * - Broadcasts `fallbackTriggered$` so active views swap seamlessly to Free Maps without state loss
 */
@Injectable({
  providedIn: 'root'
})
export class GoogleMapsLoaderService {
  private readonly platformId = inject(PLATFORM_ID);
  private loadPromise: Promise<boolean> | null = null;
  private bootstrapPromise: Promise<BackendMapConfig | null> | null = null;
  private runtimeBackendKey = '';
  private backendConfig: BackendMapConfig | null = null;
  private authHookInstalled = false;
  private consoleHookInstalled = false;
  private backgroundProbeScheduled = false;
  private canaryVerified = false;
  private failureReportedToBackend = false;

  readonly status = signal<MapProviderStatus>('idle');
  readonly failureReason = signal<GoogleMapsFailureReason>(null);
  readonly isGoogleAvailable = computed(() => this.status() === 'ready');
  readonly fallbackRequired = computed(() => this.status() === 'failed');

  private readonly fallbackSubject = new Subject<GoogleMapsFailureReason>();
  readonly fallbackTriggered$: Observable<GoogleMapsFailureReason> = this.fallbackSubject.asObservable();

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.installGlobalAuthHook();
      this.restoreSessionFailureState();
      const key = this.getApiKey();
      if (key && this.status() !== 'failed') {
        (window as any).GOOGLE_MAPS_API_KEY = key;
      }
    }
  }

  /**
   * Returns configured Google Maps API key (explicit window/env override or backend-verified key),
   * or '' if missing / placeholder / unbilled.
   */
  getApiKey(): string {
    if (!isPlatformBrowser(this.platformId)) return '';
    const hasWindowOverride = Object.prototype.hasOwnProperty.call(window, '__LC_GOOGLE_MAPS_KEY__');
    const raw = hasWindowOverride
      ? (window as any).__LC_GOOGLE_MAPS_KEY__
      : ((environment as any).googleMapsApiKey || this.runtimeBackendKey || '');
    return this.sanitizeApiKey(raw);
  }

  private sanitizeApiKey(raw: unknown): string {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!key) return '';

    const upper = key.toUpperCase();
    if (
      key.length < 20 ||
      upper.includes('YOUR_') ||
      upper.includes('PLACEHOLDER') ||
      upper.includes('REPLACE') ||
      upper.includes('CHANGE_ME') ||
      key.includes('<')
    ) {
      return '';
    }
    return key;
  }

  private hasExplicitClientOverride(): boolean {
    if (!isPlatformBrowser(this.platformId)) return false;
    if (Object.prototype.hasOwnProperty.call(window, '__LC_GOOGLE_MAPS_KEY__')) {
      return true;
    }
    return this.sanitizeApiKey((environment as any).googleMapsApiKey).length > 0;
  }

  getBackendConfig(): BackendMapConfig | null {
    return this.backendConfig;
  }

  /**
   * Queries backend `/api/legal/maps/config` once per session window so clients never
   * optimistically mount an unbilled/disabled Google Maps SDK in the UI.
   */
  bootstrap(): Promise<BackendMapConfig | null> {
    if (!isPlatformBrowser(this.platformId)) {
      return Promise.resolve(null);
    }

    if (this.hasExplicitClientOverride()) {
      const key = this.getApiKey();
      if (!key) {
        this.markFailed('missing_key');
      }
      return Promise.resolve(null);
    }

    if (this.backendConfig) {
      return Promise.resolve(this.backendConfig);
    }

    if (this.bootstrapPromise) {
      return this.bootstrapPromise;
    }

    this.bootstrapPromise = (async (): Promise<BackendMapConfig | null> => {
      try {
        const cachedRaw = sessionStorage.getItem(SESSION_BACKEND_CFG_KEY);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (parsed?.cfg && Date.now() - Number(parsed.ts || 0) < SESSION_BACKEND_CFG_TTL_MS) {
            this.applyBackendConfig(parsed.cfg);
            return parsed.cfg;
          }
          sessionStorage.removeItem(SESSION_BACKEND_CFG_KEY);
        }
      } catch {
        // Ignore storage access errors
      }

      const base = ((environment as any).nodeApiUrl || '').replace(/\/$/, '');
      const url = `${base}/api/legal/maps/config`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), BACKEND_CFG_TIMEOUT_MS);

      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          this.bootstrapPromise = null;
          this.markFailed('missing_key');
          return null;
        }
        const body = await res.json();
        const cfg = body?.data as BackendMapConfig | undefined;
        if (!cfg) {
          this.bootstrapPromise = null;
          this.markFailed('missing_key');
          return null;
        }
        this.applyBackendConfig(cfg);
        try {
          sessionStorage.setItem(SESSION_BACKEND_CFG_KEY, JSON.stringify({ ts: Date.now(), cfg }));
        } catch {
          // Ignore storage quota errors
        }
        return cfg;
      } catch {
        this.bootstrapPromise = null;
        this.markFailed('missing_key');
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();

    return this.bootstrapPromise;
  }

  private applyBackendConfig(cfg: BackendMapConfig): void {
    this.backendConfig = cfg;
    const validKey = this.sanitizeApiKey(cfg.googleMapsApiKey);
    if (cfg.provider === 'google' && cfg.googleMapsEnabled && validKey) {
      this.runtimeBackendKey = validKey;
      (window as any).GOOGLE_MAPS_API_KEY = validKey;
      if (this.hasSessionFailureForCurrentKey()) {
        this.markFailed('auth_failure');
      } else if (this.status() === 'failed') {
        this.status.set('idle');
        this.failureReason.set(null);
      }
      return;
    }

    this.runtimeBackendKey = '';
    const reason = (cfg.reason as GoogleMapsFailureReason) || 'missing_key';
    this.markFailed(reason);
  }

  hasValidKey(): boolean {
    return this.getApiKey().length > 0;
  }

  /**
   * Check if Google Maps API is loaded, healthy, and ready to instantiate maps.
   */
  isLoaded(): boolean {
    if (!isPlatformBrowser(this.platformId)) return false;
    if (this.status() === 'failed') return false;
    return typeof (window as any).google?.maps?.Map === 'function';
  }

  canUseGoogle(): boolean {
    if (!this.hasValidKey() || !this.isLoaded()) return false;
    const currentStatus = this.status();
    if (currentStatus === 'ready') return this.canaryVerified;
    return currentStatus === 'idle';
  }

  shouldUseFallback(): boolean {
    return !this.hasValidKey() || this.status() === 'failed';
  }

  /**
   * Dynamically loads the Google Maps JavaScript SDK on demand.
   * Returns `true` ONLY when backend/env confirms a valid key AND Google Maps SDK passes health verification.
   */
  async load(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) {
      return false;
    }

    this.installGlobalAuthHook();

    if (!this.hasExplicitClientOverride()) {
      await this.bootstrap();
    }

    if (!this.hasValidKey()) {
      this.markFailed(this.failureReason() || 'missing_key');
      return false;
    }

    if (this.status() === 'failed' || this.hasSessionFailureForCurrentKey()) {
      this.markFailed(this.failureReason() || 'auth_failure');
      return false;
    }

    if (this.isLoaded() && this.canaryVerified) {
      this.status.set('ready');
      return true;
    }

    if (this.loadPromise) {
      return this.loadPromise;
    }

    const apiKey = this.getApiKey();
    this.status.set('loading');
    (window as any).GOOGLE_MAPS_API_KEY = apiKey;

    this.loadPromise = new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean, reason: GoogleMapsFailureReason = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (ok && this.status() !== 'failed') {
          this.canaryVerified = true;
          this.status.set('ready');
          resolve(true);
        } else {
          this.markFailed(reason || this.failureReason() || 'script_error');
          resolve(false);
        }
      };

      const timeoutId = setTimeout(() => {
        console.warn('[GoogleMapsLoader] Timed out waiting for Google Maps SDK; switching to free fallback.');
        finish(false, 'timeout');
      }, this.getAdaptiveLoadTimeoutMs());

      const waitForMapConstructor = async () => {
        if (this.status() === 'failed') {
          finish(false, this.failureReason());
          return;
        }
        try {
          const gMaps = (window as any).google?.maps;
          if (gMaps && typeof gMaps.Map !== 'function' && typeof gMaps.importLibrary === 'function') {
            await gMaps.importLibrary('maps');
            try {
              await gMaps.importLibrary('places');
            } catch {
              // Places library optional if core maps loaded
            }
          }
          // Poll briefly in case loading=async finishes mounting constructors right after onload
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            if (this.status() === 'failed') {
              finish(false, this.failureReason());
              return;
            }
            if (typeof (window as any).google?.maps?.Map === 'function') {
              const verified = await this.verifyGoogleAuthCanary();
              if (!verified || this.status() === 'failed') {
                finish(false, this.failureReason() || 'auth_failure');
              } else {
                finish(true);
              }
              return;
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          finish(false, 'runtime_error');
        } catch {
          finish(false, 'runtime_error');
        }
      };

      if (this.isLoaded()) {
        void waitForMapConstructor();
        return;
      }

      const existingScript = document.querySelector('script[src*="maps.googleapis.com"]') as HTMLScriptElement | null;
      if (existingScript) {
        if (typeof (window as any).google?.maps?.Map === 'function') {
          void waitForMapConstructor();
          return;
        }
        existingScript.addEventListener('load', () => void waitForMapConstructor(), { once: true });
        existingScript.addEventListener('error', () => finish(false, 'script_error'), { once: true });
        return;
      }

      const callbackName = '__lcGoogleMapsReady';
      (window as any)[callbackName] = () => {
        void waitForMapConstructor();
      };

      const script = document.createElement('script');
      script.type = 'text/javascript';
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places&loading=async&callback=${callbackName}`;
      script.async = true;
      script.defer = true;

      script.onload = () => {
        void waitForMapConstructor();
      };

      script.onerror = (err) => {
        console.warn('[GoogleMapsLoader] Failed to load Google Maps SDK, falling back to free map.', err);
        finish(false, 'script_error');
      };

      document.head.appendChild(script);
    });

    return this.loadPromise;
  }

  /**
   * Marks Google Maps as failed and triggers live fallback across all active map components.
   */
  markFailed(reason: GoogleMapsFailureReason = 'auth_failure'): void {
    const alreadyFailed = this.status() === 'failed';
    this.canaryVerified = false;
    this.status.set('failed');
    if (reason) {
      this.failureReason.set(reason);
    }
    this.loadPromise = null;

    if (isPlatformBrowser(this.platformId) && reason && reason !== 'missing_key' && reason !== 'disabled_by_config') {
      try {
        sessionStorage.setItem(SESSION_FAIL_KEY, this.getKeyFingerprint());
        sessionStorage.setItem(SESSION_FAIL_TS_KEY, String(Date.now()));
        sessionStorage.removeItem(SESSION_BACKEND_CFG_KEY);
      } catch {
        // Ignore storage restrictions
      }
      if (
        !this.failureReportedToBackend &&
        !this.hasExplicitClientOverride() &&
        (reason === 'auth_failure' || reason === 'dom_error' || reason === 'billing_disabled' || reason === 'geocoder_denied')
      ) {
        this.failureReportedToBackend = true;
        const base = ((environment as any).nodeApiUrl || '').replace(/\/$/, '');
        void fetch(`${base}/api/legal/maps/report-failure`, { method: 'POST' }).catch(() => { });
      }
    }

    if (!alreadyFailed) {
      console.warn(`[GoogleMapsLoader] Activating Free Map Fallback (reason: ${reason || 'unknown'}).`);
      this.fallbackSubject.next(reason);
    }
  }

  /**
   * Called by GeocodingService or components when a runtime Google call fails with REQUEST_DENIED / OVER_QUERY_LIMIT.
   */
  reportRuntimeError(reason: GoogleMapsFailureReason = 'runtime_error'): void {
    this.markFailed(reason);
  }

  /**
   * Watches a Google Map DOM container for Google's error overlay (`.gm-err-container`),
   * which Google injects asynchronously when billing is missing or key is rejected.
   */
  watchMapContainer(container: HTMLElement, onFailure: () => void): () => void {
    if (!isPlatformBrowser(this.platformId) || !container || typeof MutationObserver === 'undefined') {
      return () => { };
    }

    let triggered = false;
    const checkForGoogleError = () => {
      if (triggered) return;
      if (this.status() === 'failed') {
        triggered = true;
        observer.disconnect();
        onFailure();
        return;
      }
      if (this.hasGoogleErrorDom(container)) {
        triggered = true;
        clearTimers();
        observer.disconnect();
        this.markFailed('dom_error');
        onFailure();
      }
    };

    const observer = new MutationObserver(() => checkForGoogleError());
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true });

    const timers = [400, 1000, 2000, 3500, 5000].map((ms) => setTimeout(checkForGoogleError, ms));
    const clearTimers = () => timers.forEach((t) => clearTimeout(t));

    // Check immediately on mount
    checkForGoogleError();

    return () => {
      clearTimers();
      observer.disconnect();
    };
  }

  /**
   * Watches an `<input>` bound to `google.maps.places.Autocomplete`.
   * When Google disables the input with `gm-err-autocomplete` ("Oops! Something went wrong."),
   * unlocks the input immediately and fires `onFailure` so Free Autocomplete attaches cleanly.
   */
  watchPlacesInput(
    input: HTMLInputElement,
    originalPlaceholder: string,
    onFailure: () => void
  ): () => void {
    if (!isPlatformBrowser(this.platformId) || !input || typeof MutationObserver === 'undefined') {
      return () => { };
    }

    let triggered = false;
    const recoverAndFallback = () => {
      if (triggered) return;
      triggered = true;
      observer.disconnect();
      input.disabled = false;
      input.readOnly = false;
      input.classList.remove('gm-err-autocomplete');
      if (
        !input.placeholder ||
        input.placeholder.toLowerCase().includes('oops') ||
        input.placeholder.toLowerCase().includes('something went wrong')
      ) {
        input.placeholder = originalPlaceholder;
      }
      if (input.style.backgroundImage?.includes('icon_error')) {
        input.style.backgroundImage = '';
      }
      onFailure();
    };

    const inspectInput = () => {
      if (this.status() === 'failed') {
        recoverAndFallback();
        return;
      }
      const hasErrClass = input.classList.contains('gm-err-autocomplete');
      const hasOopsPlaceholder =
        (input.placeholder || '').toLowerCase().includes('oops') ||
        (input.placeholder || '').toLowerCase().includes('something went wrong');
      if (hasErrClass || (input.disabled && hasOopsPlaceholder)) {
        this.markFailed('auth_failure');
        recoverAndFallback();
      }
    };

    const observer = new MutationObserver(() => inspectInput());
    observer.observe(input, {
      attributes: true,
      attributeFilter: ['disabled', 'class', 'placeholder', 'style']
    });

    inspectInput();
    return () => observer.disconnect();
  }

  /**
   * Silently probes Google Maps API readiness during browser idle time after first paint
   * so dead/unbilled/blocked keys fail fast and cache before the user opens any map view.
   */
  scheduleBackgroundHealthProbe(): void {
    if (this.backgroundProbeScheduled || !isPlatformBrowser(this.platformId)) return;
    if (!this.hasValidKey() || this.status() !== 'idle') return;
    this.backgroundProbeScheduled = true;

    const runProbe = () => {
      if (this.hasValidKey() && this.status() === 'idle') {
        void this.load();
      }
    };

    const ric = (window as any).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(runProbe, { timeout: 600 });
    } else {
      setTimeout(runProbe, 250);
    }
  }

  resetForTesting(): void {
    this.loadPromise = null;
    this.bootstrapPromise = null;
    this.runtimeBackendKey = '';
    this.backendConfig = null;
    this.backgroundProbeScheduled = false;
    this.canaryVerified = false;
    this.failureReportedToBackend = false;
    this.status.set('idle');
    this.failureReason.set(null);
    if (isPlatformBrowser(this.platformId)) {
      try {
        sessionStorage.removeItem(SESSION_FAIL_KEY);
        sessionStorage.removeItem(SESSION_FAIL_TS_KEY);
        sessionStorage.removeItem(SESSION_BACKEND_CFG_KEY);
      } catch {
        // Ignore
      }
    }
  }

  private hasGoogleErrorDom(container: HTMLElement): boolean {
    if (container.querySelector('.gm-err-container, .gm-err-content, .gm-err-title, .dismissButton')) {
      return true;
    }
    const text = (container.textContent || '').toLowerCase();
    return (
      text.includes("can't load google maps") ||
      text.includes('for development purposes only') ||
      text.includes('do you own this website')
    );
  }

  private installGlobalAuthHook(): void {
    if (!isPlatformBrowser(this.platformId)) return;

    if (!this.authHookInstalled) {
      this.authHookInstalled = true;
      const prevHandler = (window as any).gm_authFailure;
      (window as any).gm_authFailure = (...args: any[]) => {
        this.markFailed('auth_failure');
        if (typeof prevHandler === 'function' && prevHandler !== (window as any).gm_authFailure) {
          try {
            prevHandler.apply(window, args);
          } catch {
            // Ignore legacy handler errors
          }
        }
      };
    }

    if (!this.consoleHookInstalled) {
      this.consoleHookInstalled = true;
      const origError = console.error.bind(console);
      console.error = (...args: any[]) => {
        try {
          const msg = args.map((a) => (typeof a === 'string' ? a : String(a ?? ''))).join(' ').toLowerCase();
          if (
            msg.includes('google maps') &&
            (msg.includes('billingnotactivated') ||
              msg.includes('invalidkey') ||
              msg.includes('apinotactivated') ||
              msg.includes('referernotallowed') ||
              msg.includes('expiredkey') ||
              msg.includes('deletedapimaperror') ||
              msg.includes('overquerylimit') ||
              msg.includes('request_denied'))
          ) {
            this.markFailed('auth_failure');
          }
        } catch {
          // Ignore inspection errors
        }
        origError(...args);
      };
    }
  }

  private verifyGoogleAuthCanary(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId) || !document.body) {
      return Promise.resolve(false);
    }
    if (this.status() === 'failed') {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let idleGraceTimer: any = null;
      let maxTimer: any = null;
      let observer: MutationObserver | null = null;
      let canaryMap: any = null;

      const probeHost = document.createElement('div');
      probeHost.setAttribute('aria-hidden', 'true');
      probeHost.style.cssText =
        'position:fixed;left:-9999px;top:-9999px;width:256px;height:256px;opacity:0;pointer-events:none;';

      const cleanup = () => {
        clearTimeout(idleGraceTimer);
        clearTimeout(maxTimer);
        observer?.disconnect();
        if (canaryMap && (window as any).google?.maps?.event) {
          try {
            (window as any).google.maps.event.clearInstanceListeners(canaryMap);
          } catch {
            // Ignore
          }
        }
        probeHost.remove();
      };

      const finish = (ok: boolean, reason: GoogleMapsFailureReason = null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (!ok && reason) {
          this.markFailed(reason);
        }
        resolve(ok);
      };

      const checkDomFailure = () => {
        if (this.status() === 'failed') {
          finish(false, this.failureReason() || 'auth_failure');
          return;
        }
        if (this.hasGoogleErrorDom(probeHost)) {
          finish(false, 'dom_error');
        }
      };

      try {
        document.body.appendChild(probeHost);
        if (typeof MutationObserver !== 'undefined') {
          observer = new MutationObserver(() => checkDomFailure());
          observer.observe(probeHost, { childList: true, subtree: true, characterData: true, attributes: true });
        }

        const gMaps = (window as any).google.maps;
        canaryMap = new gMaps.Map(probeHost, {
          center: { lat: 28.6139, lng: 77.209 },
          zoom: 12,
          disableDefaultUI: true
        });

        const scheduleGracePass = () => {
          clearTimeout(idleGraceTimer);
          idleGraceTimer = setTimeout(() => {
            checkDomFailure();
            if (!settled) {
              finish(this.status() !== 'failed', this.status() === 'failed' ? 'auth_failure' : null);
            }
          }, 1350);
        };

        if (typeof gMaps.event?.addListenerOnce === 'function') {
          gMaps.event.addListenerOnce(canaryMap, 'idle', scheduleGracePass);
        }

        maxTimer = setTimeout(() => {
          checkDomFailure();
          if (!settled) {
            finish(this.status() !== 'failed', this.status() === 'failed' ? 'auth_failure' : null);
          }
        }, 3000);
      } catch {
        finish(false, 'runtime_error');
      }
    });
  }

  private getAdaptiveLoadTimeoutMs(): number {
    const conn = (navigator as any)?.connection;
    const eff = String(conn?.effectiveType || '').toLowerCase();
    if (eff === 'slow-2g' || eff === '2g') return 3500;
    if (eff === '3g') return 4500;
    return SDK_LOAD_TIMEOUT_MS;
  }

  private getKeyFingerprint(): string {
    const k = this.getApiKey();
    return k ? `k_${k.slice(-8)}` : 'none';
  }

  private hasSessionFailureForCurrentKey(): boolean {
    if (!isPlatformBrowser(this.platformId)) return false;
    try {
      const fp = sessionStorage.getItem(SESSION_FAIL_KEY);
      const ts = Number(sessionStorage.getItem(SESSION_FAIL_TS_KEY) || '0');
      if (!fp || fp !== this.getKeyFingerprint()) return false;
      if (Date.now() - ts > SESSION_FAIL_TTL_MS) {
        sessionStorage.removeItem(SESSION_FAIL_KEY);
        sessionStorage.removeItem(SESSION_FAIL_TS_KEY);
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private restoreSessionFailureState(): void {
    if (this.hasExplicitClientOverride() && !this.hasValidKey()) {
      this.status.set('failed');
      this.failureReason.set('missing_key');
      return;
    }
    if (this.hasSessionFailureForCurrentKey()) {
      this.status.set('failed');
      this.failureReason.set('auth_failure');
    }
  }
}