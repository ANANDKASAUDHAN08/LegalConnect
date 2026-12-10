import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import {
  isPlaceholderGoogleKey,
  getAuthoritativeMapConfig,
  getCuratedVectorStyle,
  getLocalPlacesForCoordinate
} from '../services/mapConfigService';
import { deleteCacheKeys } from '../services/statsService';

describe('mapConfigService backend authoritative GIS provider & vector style', () => {
  const origFetch = globalThis.fetch;
  const origEnabled = process.env.GOOGLE_MAPS_ENABLED;
  const origApiKey = process.env.GOOGLE_MAPS_API_KEY;
  const origBrowserKey = process.env.GOOGLE_MAPS_BROWSER_KEY;

  afterEach(async () => {
    globalThis.fetch = origFetch;
    if (origEnabled !== undefined) process.env.GOOGLE_MAPS_ENABLED = origEnabled;
    else delete process.env.GOOGLE_MAPS_ENABLED;
    if (origApiKey !== undefined) process.env.GOOGLE_MAPS_API_KEY = origApiKey;
    else delete process.env.GOOGLE_MAPS_API_KEY;
    if (origBrowserKey !== undefined) process.env.GOOGLE_MAPS_BROWSER_KEY = origBrowserKey;
    else delete process.env.GOOGLE_MAPS_BROWSER_KEY;

    await deleteCacheKeys([
      'maps:style:v5:light',
      'maps:style:v5:dark',
      'maps:local_places:v2:26.65:82.05'
    ]);
  });

  it('rejects empty or placeholder Google keys', () => {
    assert.equal(isPlaceholderGoogleKey(''), true);
    assert.equal(isPlaceholderGoogleKey('YOUR_GOOGLE_MAPS_API_KEY'), true);
    assert.equal(isPlaceholderGoogleKey('short_key'), true);
    assert.equal(isPlaceholderGoogleKey('AIzaSyValidLookingTestKey1234567890abcdef'), false);
  });

  it('returns free MapLibre mode immediately when key is missing or GOOGLE_MAPS_ENABLED=false', async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.GOOGLE_MAPS_BROWSER_KEY;
    process.env.GOOGLE_MAPS_ENABLED = 'false';

    const cfg = await getAuthoritativeMapConfig();
    assert.equal(cfg.provider, 'free');
    assert.equal(cfg.googleMapsEnabled, false);
    assert.equal(cfg.googleMapsApiKey, null);
    assert.equal(cfg.reason, 'disabled_by_config');
    assert.equal(cfg.styles.dark, '/api/legal/maps/style?theme=dark');
  });

  it('detects unbilled Google key on server probe and keeps clients in free mode with zero error flash', async () => {
    process.env.GOOGLE_MAPS_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'AIzaSyUnbilledProbeTestKey1234567890123';

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'REQUEST_DENIED',
          error_message: 'You must enable Billing on the Google Cloud Project.'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const cfg = await getAuthoritativeMapConfig('https://legalconnect.co');
    assert.equal(cfg.provider, 'free');
    assert.equal(cfg.googleMapsEnabled, false);
    assert.equal(cfg.googleMapsApiKey, null);
    assert.equal(cfg.reason, 'billing_disabled');
  });

  it('activates google provider when server-side probe verifies a billing-enabled key', async () => {
    process.env.GOOGLE_MAPS_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'AIzaSyHealthyBilledTestKey1234567890123';

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'OK',
          results: [{ formatted_address: 'New Delhi, Delhi, India' }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const cfg = await getAuthoritativeMapConfig('https://legalconnect.co');
    assert.equal(cfg.provider, 'google');
    assert.equal(cfg.googleMapsEnabled, true);
    assert.equal(cfg.googleMapsApiKey, 'AIzaSyHealthyBilledTestKey1234567890123');
    assert.equal(cfg.reason, 'healthy');
  });

  it('activates browser Google Maps when key restricts REST Geocoding API while billing is active', async () => {
    process.env.GOOGLE_MAPS_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'AIzaSyMapsJsOnlyKeyTest123456789012345';

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'REQUEST_DENIED',
          error_message: 'This API project is not authorized to use this API.'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const cfg = await getAuthoritativeMapConfig('https://legalconnect.co');
    assert.equal(cfg.provider, 'google');
    assert.equal(cfg.googleMapsEnabled, true);
    assert.equal(cfg.googleMapsApiKey, 'AIzaSyMapsJsOnlyKeyTest123456789012345');
    assert.equal(cfg.reason, 'healthy');
  });

  it('inlines TileJSON tile URLs and lowers POI/street minzooms in curated dark vector style', async () => {
    const libertyMock = {
      version: 8,
      sources: {
        openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
        { id: 'building', type: 'fill', minzoom: 13, maxzoom: 14, paint: { 'fill-color': '#ddd' } },
        { id: 'poi_r1', type: 'symbol', minzoom: 15, layout: { 'text-field': ['get', 'name'] }, paint: {} },
        { id: 'poi_r7', type: 'symbol', minzoom: 16, layout: { 'text-field': ['get', 'name'] }, paint: {} },
        { id: 'poi_r20', type: 'symbol', minzoom: 17, layout: { 'text-field': ['get', 'name'] }, paint: {} },
        { id: 'road_minor', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14, 2.5] } },
        { id: 'road_service_track', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16, 2] } },
        { id: 'label_village', type: 'symbol', minzoom: 9, layout: { 'icon-optional': false, 'text-field': ['get', 'name'] }, paint: {} },
        { id: 'label_other', type: 'symbol', minzoom: 8, layout: { 'text-transform': 'uppercase', 'text-field': ['get', 'name'] }, paint: {} },
        { id: 'highway-name-minor', type: 'symbol', minzoom: 15, layout: { 'text-field': ['get', 'name'] }, paint: {} }
      ]
    };
    const tileJsonMock = {
      tilejson: '3.0.0',
      minzoom: 0,
      maxzoom: 14,
      tiles: ['https://tiles.openfreemap.org/planet/test_ver/{z}/{x}/{y}.pbf']
    };

    globalThis.fetch = (async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('/styles/liberty')) {
        return new Response(JSON.stringify(libertyMock), { status: 200 });
      }
      if (s.endsWith('/planet')) {
        return new Response(JSON.stringify(tileJsonMock), { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const curated = await getCuratedVectorStyle('dark');
    assert.equal(curated.source, 'openfreemap');
    assert.deepEqual(curated.style.sources.openmaptiles.tiles, [
      'https://tiles.openfreemap.org/planet/test_ver/{z}/{x}/{y}.pbf'
    ]);
    assert.equal(curated.style.sources.openmaptiles.url, undefined);

    const poi1 = curated.style.layers.find((l: any) => l.id === 'poi_r1');
    const poi7 = curated.style.layers.find((l: any) => l.id === 'poi_r7');
    const poi20 = curated.style.layers.find((l: any) => l.id === 'poi_r20');
    const minorRoad = curated.style.layers.find((l: any) => l.id === 'highway-name-minor');
    const building = curated.style.layers.find((l: any) => l.id === 'building');

    const minorRoadLine = curated.style.layers.find((l: any) => l.id === 'road_minor');
    const trackRoadLine = curated.style.layers.find((l: any) => l.id === 'road_service_track');
    const villageLabel = curated.style.layers.find((l: any) => l.id === 'label_village');
    const otherLabel = curated.style.layers.find((l: any) => l.id === 'label_other');

    assert.equal(poi1.minzoom, 12);
    assert.equal(poi7.minzoom, 13);
    assert.equal(poi20.minzoom, 14);
    assert.equal(poi1.layout['text-optional'], true);
    assert.equal(minorRoad.minzoom, 12.5);
    assert.equal(building.minzoom, 12.5);
    assert.equal(minorRoadLine.minzoom, 10.5);
    assert.equal(trackRoadLine.minzoom, 11.5);
    assert.equal(villageLabel.minzoom, 8);
    assert.equal(villageLabel.layout['icon-optional'], true);
    assert.equal(otherLabel.minzoom, 8.5);
    assert.equal(curated.style.layers[0].paint['background-color'], '#0f172a');
  });

  it('enriches local rural villages and landmarks while filtering fuel and constituency spam', async () => {
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: {
              geosearch: [
                { title: 'Budanpur', lat: 26.65, lon: 82.05 },
                { title: 'Bikapur Assembly constituency', lat: 26.6, lon: 82.13 },
                { title: 'Third oath of office ceremony of Narendra Modi', lat: 28.61, lon: 77.2 }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (s.includes('wikidata.org')) {
        return new Response(
          JSON.stringify({
            results: {
              bindings: [
                {
                  placeLabel: { value: 'Bank Of Baroda, Chamanganj Bazar, Up branch' },
                  coord: { value: 'Point(82.0065 26.6702)' },
                  clsLabel: { value: 'Bank of Baroda branch' }
                },
                {
                  placeLabel: { value: 'Bharatkund railway station' },
                  coord: { value: 'Point(82.1267 26.6356)' },
                  clsLabel: { value: 'railway station' }
                },
                {
                  placeLabel: { value: 'Indian Oil Fuel Filling Station Test' },
                  coord: { value: 'Point(82.05 26.64)' },
                  clsLabel: { value: 'gas station' }
                },
                {
                  placeLabel: { value: 'Q99911122' },
                  coord: { value: 'Point(82.04 26.64)' },
                  clsLabel: { value: 'village in India' }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const places = await getLocalPlacesForCoordinate(26.6382763, 82.0585034);
    const names = places.map((p) => p.name);
    assert.equal(names.includes('Budanpur'), true);
    assert.equal(names.includes('BOB Chamanganj Bazar'), true);
    assert.equal(names.includes('Bharatkund Stn'), true);
    assert.equal(names.some((n) => n.includes('constituency') || n.includes('Filling Station') || n.includes('ceremony') || n === 'Q99911122'), false);
  });
});