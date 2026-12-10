import { TestBed } from '@angular/core/testing';
import { GeocodingService } from './geocoding.service';
import { GoogleMapsLoaderService } from './google-maps-loader.service';

describe('GeocodingService', () => {
  let service: GeocodingService;
  let mapsLoader: GoogleMapsLoaderService;
  const originalKeyOverride = (window as any).__LC_GOOGLE_MAPS_KEY__;
  const originalGoogle = (window as any).google;

  beforeEach(() => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    delete (window as any).google;
    sessionStorage.clear();

    TestBed.configureTestingModule({});
    mapsLoader = TestBed.inject(GoogleMapsLoaderService);
    mapsLoader.resetForTesting();
    service = TestBed.inject(GeocodingService);
  });

  afterEach(() => {
    mapsLoader.resetForTesting();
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

  it('fails over from Google Geocoder REQUEST_DENIED to Photon/Nominatim for forwardGeocode', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyTestValidLookingKeyForUnitTests12345';
    mapsLoader.resetForTesting();

    (window as any).google = {
      maps: {
        Map: function () { },
        Geocoder: function () {
          return {
            geocode: (_req: any, cb: (results: any[], status: string) => void) => {
              cb([], 'REQUEST_DENIED');
            }
          };
        }
      }
    };

    const photonPayload = {
      features: [
        {
          geometry: { coordinates: [77.209, 28.6139] },
          properties: {
            name: 'Connaught Place',
            city: 'New Delhi',
            state: 'Delhi',
            postcode: '110001'
          }
        }
      ]
    };

    spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('photon.komoot.io')) {
        return new Response(JSON.stringify(photonPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('[]', { status: 404 });
    });

    const result = await service.forwardGeocode('Connaught Place Delhi');

    expect(mapsLoader.status()).toBe('failed');
    expect(mapsLoader.failureReason()).toBe('geocoder_denied');
    expect(result).not.toBeNull();
    expect(result!.source).toBe('photon');
    expect(result!.lat).toBeCloseTo(28.6139, 3);
    expect(result!.lng).toBeCloseTo(77.209, 3);
  });

  it('falls back cleanly from Photon error to Nominatim during autocomplete', async () => {
    const nomPayload = [
      {
        display_name: 'Bengaluru, Karnataka, 560001, India',
        lat: '12.9716',
        lon: '77.5946',
        address: {
          city: 'Bengaluru',
          state: 'Karnataka',
          postcode: '560001'
        }
      }
    ];

    spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('photon.komoot.io')) {
        return new Response('Upstream Unavailable', { status: 503 });
      }
      if (urlStr.includes('nominatim.openstreetmap.org')) {
        return new Response(JSON.stringify(nomPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('[]', { status: 404 });
    });

    const results = await service.autocomplete('Malleswaram Bengaluru');
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((r) => r.source === 'nominatim')).toBeTrue();
  });

  it('falls back to nearest Indian city centroid when all remote reverse geocoders are unreachable', async () => {
    spyOn(window, 'fetch').and.rejectWith(new Error('Offline'));

    const resolved = await service.reverseGeocode(19.076, 72.8777);
    expect(resolved.toLowerCase()).toContain('mumbai');
  });

  it('uses shared backend /api/legal/geocode proxy cache ahead of direct external Photon calls', async () => {
    const fetchSpy = spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/legal/geocode/forward')) {
        return new Response(
          JSON.stringify({
            success: true,
            cached: true,
            data: {
              displayName: 'High Court of Bombay, Mumbai, Maharashtra',
              lat: 18.9299,
              lng: 72.8303,
              source: 'photon'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('[]', { status: 404 });
    });

    const hit = await service.forwardGeocode('Bombay High Court');
    expect(hit).not.toBeNull();
    expect(hit!.address).toContain('High Court of Bombay');
    expect(hit!.lat).toBeCloseTo(18.9299, 3);
    expect(fetchSpy.calls.count()).toBe(1);
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/api/legal/geocode/forward');
  });
});