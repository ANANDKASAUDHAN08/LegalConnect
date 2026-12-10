import { Injectable, inject, PLATFORM_ID, signal, computed } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';

export type AdminMapProviderStatus = 'idle' | 'loading' | 'ready' | 'failed';
export type AdminGoogleMapsFailureReason =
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

export interface AdminBackendMapConfig {
  provider: 'google' | 'free';
  googleMapsEnabled: boolean;
  googleMapsApiKey: string | null;
  reason?: string;
  styles?: {
    light?: string;
    dark?: string;
  };
}

const ADMIN_SESSION_FAIL_KEY = 'lc_admin_gmaps_failed_fp';
const ADMIN_SESSION_FAIL_TS_KEY = 'lc_admin_gmaps_failed_ts';
const ADMIN_SESSION_BACKEND_CFG_KEY = 'lc_admin_gmaps_backend_cfg_v1';
const SESSION_BACKEND_CFG_TTL_MS = 2 * 60 * 1000;
const SESSION_FAIL_TTL_MS = 15 * 60 * 1000;
const SDK_LOAD_TIMEOUT_MS = 6500;
const BACKEND_CFG_TIMEOUT_MS = 2800;

/**
 * Admin Google Maps Lazy Loader & Health Monitor Service
 *
 * Mirrors the production failover strategy:
 * - Lazy loads Google Maps JS SDK on demand (no blocking `<script>` in index.html)
 * - Short-circuits immediately when API key is missing/placeholder
 * - Hooks `window.gm_authFailure` and watches `.gm-err-container` overlays for billing/quota/key rejection
 * - Emits `fallbackTriggered$` so active admin maps & mini-maps switch in-place to MapLibre/Leaflet
 */
@Injectable({
  providedIn: 'root'
})
export class AdminGoogleMapsLoaderService {
  private readonly platformId = inject(PLATFORM_ID);
  private loadPromise: Promise<boolean> | null = null;
  private bootstrapPromise: Promise<AdminBackendMapConfig | null> | null = null;
  private runtimeBackendKey = '';
  private backendConfig: AdminBackendMapConfig | null = null;
  private authHookInstalled = false;
  private consoleHookInstalled = false;
  private backgroundProbeScheduled = false;
  private canaryVerified = false;
  private failureReportedToBackend = false;

  readonly status = signal<AdminMapProviderStatus>('idle');
  readonly failureReason = signal<AdminGoogleMapsFailureReason>(null);
  readonly isGoogleAvailable = computed(() => this.status() === 'ready');
  readonly fallbackRequired = computed(() => this.status() === 'failed');

  private readonly fallbackSubject = new Subject<AdminGoogleMapsFailureReason>();
  readonly fallbackTriggered$: Observable<AdminGoogleMapsFailureReason> = this.fallbackSubject.asObservable();

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.installGlobalAuthHook();
      this.restoreSessionFailureState();
    }
  }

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

  getBackendConfig(): AdminBackendMapConfig | null {
    return this.backendConfig;
  }

  bootstrap(): Promise<AdminBackendMapConfig | null> {
    if (!isPlatformBrowser(this.platformId)) {
      return Promise.resolve(null);
    }

    if (this.hasExplicitClientOverride()) {
      if (!this.getApiKey()) {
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

    this.bootstrapPromise = (async (): Promise<AdminBackendMapConfig | null> => {
      try {
        const cachedRaw = sessionStorage.getItem(ADMIN_SESSION_BACKEND_CFG_KEY);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (parsed?.cfg && Date.now() - Number(parsed.ts || 0) < SESSION_BACKEND_CFG_TTL_MS) {
            this.applyBackendConfig(parsed.cfg);
            return parsed.cfg;
          }
          sessionStorage.removeItem(ADMIN_SESSION_BACKEND_CFG_KEY);
        }
      } catch {
        // Ignore storage errors
      }

      const nodeUrl = ((environment as any).nodeUrl || '/api/legal').replace(/\/$/, '');
      const url = `${nodeUrl}/maps/config`;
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
        const cfg = body?.data as AdminBackendMapConfig | undefined;
        if (!cfg) {
          this.bootstrapPromise = null;
          this.markFailed('missing_key');
          return null;
        }
        this.applyBackendConfig(cfg);
        try {
          sessionStorage.setItem(ADMIN_SESSION_BACKEND_CFG_KEY, JSON.stringify({ ts: Date.now(), cfg }));
        } catch {
          // Ignore storage errors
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

  private applyBackendConfig(cfg: AdminBackendMapConfig): void {
    this.backendConfig = cfg;
    const validKey = this.sanitizeApiKey(cfg.googleMapsApiKey);
    if (cfg.provider === 'google' && cfg.googleMapsEnabled && validKey) {
      this.runtimeBackendKey = validKey;
      if (this.hasSessionFailureForCurrentKey()) {
        this.markFailed('auth_failure');
      } else if (this.status() === 'failed') {
        this.status.set('idle');
        this.failureReason.set(null);
      }
      return;
    }

    this.runtimeBackendKey = '';
    const reason = (cfg.reason as AdminGoogleMapsFailureReason) || 'missing_key';
    this.markFailed(reason);
  }

  hasValidKey(): boolean {
    return this.getApiKey().length > 0;
  }

  isLoaded(): boolean {
    if (!isPlatformBrowser(this.platformId)) return false;
    if (this.status() === 'failed') return false;
    return typeof (window as any).google?.maps?.Map === 'function';
  }

  canUseGoogle(): boolean {
    return this.hasValidKey() && this.status() === 'ready' && this.canaryVerified && this.isLoaded();
  }

  shouldUseFallback(): boolean {
    return !this.hasValidKey() || this.status() === 'failed';
  }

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

    this.loadPromise = new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean, reason: AdminGoogleMapsFailureReason = null) => {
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
        console.warn('[AdminGoogleMapsLoader] Timed out waiting for Google Maps SDK; switching to free fallback.');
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
          }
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

      const callbackName = '__lcAdminGoogleMapsReady';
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
        console.warn('[AdminGoogleMapsLoader] Failed to load Google Maps SDK, falling back to free map.', err);
        finish(false, 'script_error');
      };

      document.head.appendChild(script);
    });

    return this.loadPromise;
  }

  markFailed(reason: AdminGoogleMapsFailureReason = 'auth_failure'): void {
    const alreadyFailed = this.status() === 'failed';
    this.canaryVerified = false;
    this.status.set('failed');
    if (reason) {
      this.failureReason.set(reason);
    }
    this.loadPromise = null;

    if (isPlatformBrowser(this.platformId) && reason && reason !== 'missing_key' && reason !== 'disabled_by_config') {
      try {
        sessionStorage.setItem(ADMIN_SESSION_FAIL_KEY, this.getKeyFingerprint());
        sessionStorage.setItem(ADMIN_SESSION_FAIL_TS_KEY, String(Date.now()));
        sessionStorage.removeItem(ADMIN_SESSION_BACKEND_CFG_KEY);
      } catch {
        // Ignore storage errors
      }
      if (
        !this.failureReportedToBackend &&
        !this.hasExplicitClientOverride() &&
        (reason === 'auth_failure' || reason === 'dom_error' || reason === 'billing_disabled' || reason === 'geocoder_denied')
      ) {
        this.failureReportedToBackend = true;
        const nodeUrl = ((environment as any).nodeUrl || '/api/legal').replace(/\/$/, '');
        void fetch(`${nodeUrl}/maps/report-failure`, { method: 'POST' }).catch(() => { });
      }
    }

    if (!alreadyFailed) {
      console.warn(`[AdminGoogleMapsLoader] Activating Free Map Fallback (reason: ${reason || 'unknown'}).`);
      this.fallbackSubject.next(reason);
    }
  }

  reportRuntimeError(reason: AdminGoogleMapsFailureReason = 'runtime_error'): void {
    this.markFailed(reason);
  }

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

    checkForGoogleError();

    return () => {
      clearTimers();
      observer.disconnect();
    };
  }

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
        sessionStorage.removeItem(ADMIN_SESSION_FAIL_KEY);
        sessionStorage.removeItem(ADMIN_SESSION_FAIL_TS_KEY);
        sessionStorage.removeItem(ADMIN_SESSION_BACKEND_CFG_KEY);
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
            // Ignore prior handler errors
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

      const finish = (ok: boolean, reason: AdminGoogleMapsFailureReason = null) => {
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
      const fp = sessionStorage.getItem(ADMIN_SESSION_FAIL_KEY);
      const ts = Number(sessionStorage.getItem(ADMIN_SESSION_FAIL_TS_KEY) || '0');
      if (!fp || fp !== this.getKeyFingerprint()) return false;
      if (Date.now() - ts > SESSION_FAIL_TTL_MS) {
        sessionStorage.removeItem(ADMIN_SESSION_FAIL_KEY);
        sessionStorage.removeItem(ADMIN_SESSION_FAIL_TS_KEY);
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