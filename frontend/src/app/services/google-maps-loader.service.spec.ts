import { TestBed } from '@angular/core/testing';
import { GoogleMapsLoaderService } from './google-maps-loader.service';

describe('GoogleMapsLoaderService', () => {
  let service: GoogleMapsLoaderService;
  const originalKeyOverride = (window as any).__LC_GOOGLE_MAPS_KEY__;
  const originalGoogle = (window as any).google;

  beforeEach(() => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    delete (window as any).google;
    sessionStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(GoogleMapsLoaderService);
    service.resetForTesting();
  });

  afterEach(() => {
    service.resetForTesting();
    sessionStorage.clear();
    if (originalKeyOverride !== undefined) {
      (window as any).__LC_GOOGLE_MAPS_KEY__ = originalKeyOverride;
    } else {
      delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    }
    if (originalGoogle !== undefined) {
      (window as any).google = originalGoogle;
    } else {
      delete (window as any).google;
    }
  });

  it('treats empty or placeholder API keys as invalid and activates fallback immediately', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = '';
    expect(service.getApiKey()).toBe('');
    expect(service.hasValidKey()).toBeFalse();

    const loaded = await service.load();
    expect(loaded).toBeFalse();
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('missing_key');
    expect(service.shouldUseFallback()).toBeTrue();

    service.resetForTesting();
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'YOUR_GOOGLE_MAPS_API_KEY_PLACEHOLDER';
    expect(service.hasValidKey()).toBeFalse();
  });

  it('activates free fallback immediately when window.gm_authFailure is invoked', () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    service.resetForTesting();

    const emittedReasons: Array<string | null> = [];
    const sub = service.fallbackTriggered$.subscribe((reason) => {
      emittedReasons.push(reason);
    });

    (window as any).gm_authFailure();

    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('auth_failure');
    expect(service.shouldUseFallback()).toBeTrue();
    expect(emittedReasons).toEqual(['auth_failure']);
    sub.unsubscribe();
  });

  it('detects .gm-err-container injected into map DOM container and triggers failure callback', (done) => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    service.resetForTesting();

    const host = document.createElement('div');
    document.body.appendChild(host);

    const stopWatch = service.watchMapContainer(host, () => {
      expect(service.status()).toBe('failed');
      expect(service.failureReason()).toBe('dom_error');
      stopWatch();
      host.remove();
      done();
    });

    const errBanner = document.createElement('div');
    errBanner.className = 'gm-err-container';
    errBanner.textContent = 'This page cannot load Google Maps correctly.';
    host.appendChild(errBanner);
  });

  it('recovers search inputs locked by Google Places gm-err-autocomplete ("Oops! Something went wrong.")', (done) => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    service.resetForTesting();

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Search city...';
    document.body.appendChild(input);

    const stopWatch = service.watchPlacesInput(input, 'Search city...', () => {
      expect(input.disabled).toBeFalse();
      expect(input.classList.contains('gm-err-autocomplete')).toBeFalse();
      expect(input.placeholder).toBe('Search city...');
      expect(service.status()).toBe('failed');
      stopWatch();
      input.remove();
      done();
    });

    input.disabled = true;
    input.classList.add('gm-err-autocomplete');
    input.placeholder = 'Oops! Something went wrong.';
  });

  it('rejects load() cleanly via offscreen auth canary before Google renders visibly on DOM error', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    service.resetForTesting();

    (window as any).google = {
      maps: {
        Map: function (el: HTMLElement) {
          setTimeout(() => {
            const err = document.createElement('div');
            err.className = 'gm-err-container';
            el.appendChild(err);
          }, 30);
        }
      }
    };

    const ok = await service.load();
    expect(ok).toBeFalse();
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('dom_error');
    expect(service.shouldUseFallback()).toBeTrue();
  });

  it('catches BillingNotActivatedMapError (.dismissButton & console.error) before visible UI mounts', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    service.resetForTesting();

    (window as any).google = {
      maps: {
        Map: function (el: HTMLElement) {
          setTimeout(() => {
            const dlg = document.createElement('div');
            dlg.innerHTML = '<button class="dismissButton">OK</button><span>This page can\'t load Google Maps correctly.</span>';
            el.appendChild(dlg);
          }, 25);
        }
      }
    };

    const ok = await service.load();
    expect(ok).toBeFalse();
    expect(service.status()).toBe('failed');
    expect(service.canUseGoogle()).toBeFalse();

    service.resetForTesting();
    console.error('Google Maps JavaScript API error: BillingNotActivatedMapError https://developers.google.com/maps/...');
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('auth_failure');
  });

  it('uses backend /api/legal/maps/config as authoritative provider gate when no client override exists', async () => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    service.resetForTesting();

    spyOn(window, 'fetch').and.resolveTo(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            provider: 'free',
            googleMapsEnabled: false,
            googleMapsApiKey: null,
            reason: 'billing_disabled'
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const ok = await service.load();
    expect(ok).toBeFalse();
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('billing_disabled');
    expect(service.shouldUseFallback()).toBeTrue();
  });

  it('recovers automatically after a transient /maps/config outage once backend activates Google provider', async () => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    service.resetForTesting();

    let callNum = 0;
    spyOn(window, 'fetch').and.callFake(async () => {
      callNum++;
      if (callNum === 1) {
        return new Response('', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            provider: 'google',
            googleMapsEnabled: true,
            googleMapsApiKey: 'AIzaSyBilledRecoveredKey1234567890abcdef',
            reason: 'healthy'
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const first = await service.bootstrap();
    expect(first).toBeNull();
    expect(service.status()).toBe('failed');

    const second = await service.bootstrap();
    expect(second?.provider).toBe('google');
    expect(service.hasValidKey()).toBeTrue();
    expect(service.status()).toBe('idle');
    expect(service.failureReason()).toBeNull();
  });
});