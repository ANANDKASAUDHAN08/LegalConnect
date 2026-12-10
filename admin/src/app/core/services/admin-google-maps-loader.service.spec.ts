import { TestBed } from '@angular/core/testing';
import { AdminGoogleMapsLoaderService } from './admin-google-maps-loader.service';

describe('AdminGoogleMapsLoaderService', () => {
  let service: AdminGoogleMapsLoaderService;
  const originalKeyOverride = (window as any).__LC_GOOGLE_MAPS_KEY__;
  const originalGoogle = (window as any).google;

  beforeEach(() => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    delete (window as any).google;
    sessionStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(AdminGoogleMapsLoaderService);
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

  it('short-circuits with missing_key when key is empty or placeholder', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = '';
    expect(service.hasValidKey()).toBeFalse();

    const ok = await service.load();
    expect(ok).toBeFalse();
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('missing_key');
    expect(service.shouldUseFallback()).toBeTrue();
  });

  it('transitions to failed and emits fallbackTriggered$ when window.gm_authFailure executes', () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyAdminTestKey123456789012345678';
    service.resetForTesting();

    const reasonsSeen: Array<string | null> = [];
    const sub = service.fallbackTriggered$.subscribe((r) => {
      reasonsSeen.push(r);
    });

    (window as any).gm_authFailure();

    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('auth_failure');
    expect(reasonsSeen).toEqual(['auth_failure']);
    sub.unsubscribe();
  });

  it('watches map DOM host for .gm-err-container overlays and triggers live failover', (done) => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyAdminTestKey123456789012345678';
    service.resetForTesting();

    const el = document.createElement('div');
    document.body.appendChild(el);

    const stop = service.watchMapContainer(el, () => {
      expect(service.status()).toBe('failed');
      expect(service.failureReason()).toBe('dom_error');
      stop();
      el.remove();
      done();
    });

    const err = document.createElement('div');
    err.className = 'gm-err-container';
    el.appendChild(err);
  });

  it('rejects load() via offscreen canary before visible UI mounts when Google injects error DOM', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyAdminTestKey123456789012345678';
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
  });

  it('catches BillingNotActivatedMapError (.dismissButton & console.error) cleanly', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyAdminTestKey123456789012345678';
    service.resetForTesting();

    (window as any).google = {
      maps: {
        Map: function (el: HTMLElement) {
          setTimeout(() => {
            const dlg = document.createElement('div');
            dlg.innerHTML = '<button class="dismissButton">OK</button><span>For development purposes only</span>';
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
    console.error('Google Maps JavaScript API error: BillingNotActivatedMapError');
    expect(service.status()).toBe('failed');
    expect(service.failureReason()).toBe('auth_failure');
  });
});