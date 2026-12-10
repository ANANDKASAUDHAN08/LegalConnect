import { TestBed } from '@angular/core/testing';
import { AdminGeocodingService } from './admin-geocoding.service';
import { AdminGoogleMapsLoaderService } from './admin-google-maps-loader.service';

describe('AdminGeocodingService', () => {
  let service: AdminGeocodingService;
  let mapsLoader: AdminGoogleMapsLoaderService;
  const originalKeyOverride = (window as any).__LC_GOOGLE_MAPS_KEY__;

  beforeEach(() => {
    delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    sessionStorage.clear();
    TestBed.configureTestingModule({});
    mapsLoader = TestBed.inject(AdminGoogleMapsLoaderService);
    mapsLoader.resetForTesting();
    service = TestBed.inject(AdminGeocodingService);
  });

  afterEach(() => {
    mapsLoader.resetForTesting();
    sessionStorage.clear();
    if (originalKeyOverride !== undefined) {
      (window as any).__LC_GOOGLE_MAPS_KEY__ = originalKeyOverride;
    } else {
      delete (window as any).__LC_GOOGLE_MAPS_KEY__;
    }
  });

  it('fails over from Google REQUEST_DENIED REST response to Photon without erroring caller', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = 'AIzaSyAdminTestKey123456789012345678';
    mapsLoader.resetForTesting();

    const photonResponse = {
      features: [
        {
          geometry: { coordinates: [77.2393, 28.6225] },
          properties: {
            name: 'Supreme Court of India',
            street: 'Tilak Marg',
            city: 'New Delhi',
            state: 'Delhi',
            postcode: '110001'
          }
        }
      ]
    };

    spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.includes('maps.googleapis.com/maps/api/geocode')) {
        return new Response(
          JSON.stringify({
            status: 'REQUEST_DENIED',
            error_message: 'You must enable Billing on the Google Cloud Project.'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('photon.komoot.io')) {
        return new Response(JSON.stringify(photonResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('[]', { status: 404 });
    });

    const coords = await service.forwardGeocode('Tilak Marg New Delhi');

    expect(mapsLoader.status()).toBe('failed');
    expect(mapsLoader.failureReason()).toBe('geocoder_denied');
    expect(coords).not.toBeNull();
    expect(coords!.source).toBe('photon');
    expect(coords!.lat).toBeCloseTo(28.6225, 3);
    expect(coords!.lng).toBeCloseTo(77.2393, 3);
  });

  it('falls back to nearest local judicial hub if all remote reverse geocoders fail', async () => {
    spyOn(window, 'fetch').and.rejectWith(new Error('Network offline'));

    const res = await service.reverseGeocode(28.6225, 77.2393);
    expect(res.source).toBe('local');
    expect(res.state).toBe('Delhi');
  });

  it('prefers shared backend /api/legal/geocode/search cache when available before direct remote lookup', async () => {
    (window as any).__LC_GOOGLE_MAPS_KEY__ = '';
    mapsLoader.markFailed('missing_key');

    const fetchSpy = spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      if (String(url).includes('/geocode/search')) {
        return new Response(
          JSON.stringify({
            success: true,
            cached: true,
            data: [
              {
                displayName: 'Tis Hazari Court Complex, Delhi 110054',
                primaryText: 'Tis Hazari Court Complex',
                lat: 28.6657,
                lng: 77.2167,
                state: 'Delhi',
                city: 'New Delhi',
                postcode: '110054',
                source: 'photon'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('[]', { status: 404 });
    });

    const hits = await service.searchLocations('Tis Hazari');
    expect(hits.some((h) => h.title.includes('Tis Hazari'))).toBeTrue();
    expect(fetchSpy.calls.count()).toBe(1);
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/geocode/search');
  });
});