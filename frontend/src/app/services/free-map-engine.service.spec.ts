import { TestBed } from '@angular/core/testing';
import { FreeMapEngineService } from './free-map-engine.service';

describe('FreeMapEngineService', () => {
  let service: FreeMapEngineService;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(FreeMapEngineService);
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('falls back to Leaflet cleanly if maplibre-gl-worker.mjs asset returns 404 or text/html', async () => {
    spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      if (String(url).includes('maplibre-gl-worker.mjs')) {
        return new Response('<!doctype html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' }
        });
      }
      return new Response('', { status: 404 });
    });

    const host = document.createElement('div');
    host.style.width = '320px';
    host.style.height = '240px';
    document.body.appendChild(host);

    const controller = await service.createMap(host, {
      center: [28.6139, 77.209],
      zoom: 12,
      isDark: true,
      isSatellite: false
    });

    expect(controller.engine).toBe('leaflet');
    expect(host.style.isolation).toBe('isolate');

    controller.destroy();
    host.remove();
  });

  it('enhances OpenFreeMap dark style paint layers for high-contrast readable place & road labels', async () => {
    const rawDarkStyle = {
      version: 8,
      sources: { openmaptiles: { type: 'vector', tiles: ['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'] } },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': 'rgb(12,12,12)' } },
        { id: 'place_suburb', type: 'symbol', paint: { 'text-color': 'rgb(101,101,101)' } },
        { id: 'place_city', type: 'symbol', paint: { 'text-color': 'rgb(101,101,101)' } },
        { id: 'highway_name_other', type: 'symbol', paint: { 'text-color': 'rgba(80, 78, 78, 1)' } }
      ]
    };

    spyOn(window, 'fetch').and.resolveTo(
      new Response(JSON.stringify(rawDarkStyle), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const enhanced = await (service as any).fetchAndValidateStyle('https://tiles.openfreemap.org/styles/dark');
    expect(enhanced).not.toBeNull();
    expect(enhanced.layers[0].paint['background-color']).toBe('#0f172a');
    expect(enhanced.layers[1].paint['text-color']).toBe('#f1f5f9');
    expect(enhanced.layers[2].paint['text-color']).toBe('#ffffff');
    expect(enhanced.layers[3].paint['text-color']).toBe('#e2e8f0');
    sessionStorage.clear();
  });

  it('derives dark & light vector styles from Liberty without settlement maxzoom cutoffs and with clean English labels', async () => {
    const libertyStyle = {
      version: 8,
      sources: { openmaptiles: { type: 'vector', tiles: ['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'] } },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
        { id: 'water', type: 'fill', paint: { 'fill-color': 'rgb(158,189,255)' } },
        { id: 'road_secondary_tertiary', type: 'line', paint: { 'line-color': '#fea' } },
        { id: 'road_minor', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14, 2.5] } },
        { id: 'road_service_track', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16, 2] } },
        { id: 'label_other', type: 'symbol', minzoom: 8, layout: { 'text-transform': 'uppercase', 'text-field': ['get', 'name'] }, paint: {} },
        {
          id: 'poi_r1',
          type: 'symbol',
          minzoom: 15,
          layout: {
            'text-field': ['case', ['has', 'name:nonlatin'], ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']], ['get', 'name']]
          },
          paint: { 'text-color': '#666', 'text-halo-color': '#ffffff', 'text-halo-width': 1 }
        },
        {
          id: 'highway-name-minor',
          type: 'symbol',
          minzoom: 15,
          layout: { 'text-field': ['get', 'name'] },
          paint: { 'text-color': '#666' }
        },
        {
          id: 'label_city',
          type: 'symbol',
          minzoom: 3,
          maxzoom: 14,
          layout: { 'text-field': ['case', ['has', 'name:nonlatin'], ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']], ['get', 'name']] },
          paint: { 'text-color': '#000', 'text-halo-color': '#fff', 'text-halo-width': 1 }
        },
        {
          id: 'label_village',
          type: 'symbol',
          minzoom: 9,
          maxzoom: 14,
          layout: { 'text-field': ['get', 'name'] },
          paint: { 'text-color': '#000', 'text-halo-color': '#fff', 'text-halo-width': 1 }
        }
      ]
    };

    spyOn(window, 'fetch').and.callFake(async () =>
      new Response(JSON.stringify(libertyStyle), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const darkStyle = await (service as any).resolveMapLibreStyle(true, false);
    const cityLayer = darkStyle.layers.find((l: any) => l.id === 'label_city');
    const villageLayer = darkStyle.layers.find((l: any) => l.id === 'label_village');
    const poiLayer = darkStyle.layers.find((l: any) => l.id === 'poi_r1');
    const minorRoadLabel = darkStyle.layers.find((l: any) => l.id === 'highway-name-minor');

    expect(darkStyle.layers[0].paint['background-color']).toBe('#0f172a');
    expect(darkStyle.layers[1].paint['fill-color']).toBe('#172a45');
    expect(cityLayer.maxzoom).toBeUndefined();
    expect(villageLayer.maxzoom).toBeUndefined();
    expect(cityLayer.paint['text-color']).toBe('#ffffff');
    expect(cityLayer.paint['text-halo-color']).toBe('#0f172a');
    expect(poiLayer.minzoom).toBe(12);
    expect(minorRoadLabel.minzoom).toBe(12.5);
    expect(poiLayer.layout['text-optional']).toBeTrue();
    expect(JSON.stringify(poiLayer.layout['text-field'])).toContain('name:en');

    const lightStyle = await (service as any).resolveMapLibreStyle(false, false);
    const lightCity = lightStyle.layers.find((l: any) => l.id === 'label_city');
    expect(lightCity.maxzoom).toBeUndefined();
    expect(lightStyle.layers[0].paint['background-color']).toBe('#f8f4f0');
    sessionStorage.clear();
  });

  it('prefers backend /api/legal/maps/style endpoint ahead of direct OpenFreeMap requests', async () => {
    const backendStyle = {
      version: 8,
      sources: {
        openmaptiles: {
          type: 'vector',
          tiles: ['https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf']
        }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#0f172a' } },
        { id: 'poi_r20', type: 'symbol', minzoom: 17, layout: { 'text-field': ['get', 'name'] }, paint: {} }
      ]
    };

    const fetchSpy = spyOn(window, 'fetch').and.callFake(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/legal/maps/style')) {
        return new Response(JSON.stringify(backendStyle), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('', { status: 404 });
    });

    const resolved = await (service as any).resolveMapLibreStyle(true, false);
    expect(fetchSpy).toHaveBeenCalled();
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/api/legal/maps/style?theme=dark');
    const poi20 = resolved.layers.find((l: any) => l.id === 'poi_r20');
    expect(poi20.minzoom).toBe(14);
    sessionStorage.clear();
  });

  it('unlocks village tracks and minor streets below zoom 14 cleanly in enhanced vector styles', async () => {
    const libertyMock = {
      version: 8,
      sources: { openmaptiles: { type: 'vector', tiles: ['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'] } },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
        { id: 'road_minor', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14, 2.5] } },
        { id: 'road_service_track', type: 'line', paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16, 2] } },
        { id: 'label_other', type: 'symbol', minzoom: 8, layout: { 'text-transform': 'uppercase', 'text-field': ['get', 'name'] }, paint: {} }
      ]
    };

    const light = (service as any).enhanceLightVectorStyle(libertyMock);
    const minor = light.layers.find((l: any) => l.id === 'road_minor');
    const track = light.layers.find((l: any) => l.id === 'road_service_track');
    const other = light.layers.find((l: any) => l.id === 'label_other');

    expect(minor.minzoom).toBe(10.5);
    expect(track.minzoom).toBe(11.5);
    expect(other.minzoom).toBe(8.5);
    expect(other.layout['text-transform']).toBe('none');
  });

  it('uses API-key-free OpenStreetMap tiles instead of CARTO in raster failover mode', () => {
    const darkRaster = (service as any).buildRasterStyle('osm-dark');
    const lightRaster = (service as any).buildRasterStyle('osm-light');
    expect(JSON.stringify(darkRaster)).not.toContain('cartocdn.com');
    expect(JSON.stringify(lightRaster)).not.toContain('cartocdn.com');
    expect(darkRaster.sources.basemap.tiles[0]).toContain('tile.openstreetmap.org');
  });
});