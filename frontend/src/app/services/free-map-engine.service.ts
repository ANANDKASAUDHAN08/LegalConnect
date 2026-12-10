import { Injectable, inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { environment } from '../../environments/environment';

export interface FreeMapOptions {
  center: [number, number]; // [lat, lng]
  zoom: number;
  isDark: boolean;
  isSatellite: boolean;
  showZoomControl?: boolean;
  interactive?: boolean;
}

export interface FreeMarkerOptions {
  lat: number;
  lng: number;
  html: string;
  iconSize?: [number, number];
  iconAnchor?: [number, number];
  draggable?: boolean;
  title?: string;
  zIndex?: number;
  popupHtml?: string;
  openPopupOnHover?: boolean;
  onClick?: () => void;
  onDragEnd?: (lat: number, lng: number) => void;
}

export interface FreeMarkerHandle {
  setPosition(lat: number, lng: number): void;
  getPosition(): { lat: number; lng: number };
  openPopup(): void;
  closePopup(): void;
  bounce(): void;
  setZIndex(z: number): void;
  remove(): void;
}

export interface ClusterPointItem {
  id: string;
  lat: number;
  lng: number;
  color: string;
  title: string;
  popupHtml: string;
  category?: string;
}

export interface FreeMapController {
  readonly engine: 'maplibre' | 'leaflet';
  setCenter(lat: number, lng: number, zoom?: number): void;
  panTo(lat: number, lng: number, zoom?: number): void;
  setZoom(zoom: number): void;
  fitBounds(
    points: Array<{ lat: number; lng: number }>,
    padding?: number | { top: number; right: number; bottom: number; left: number },
    maxZoom?: number
  ): void;
  setTheme(isDark: boolean, isSatellite: boolean): void;
  resize(): void;
  addMarker(opts: FreeMarkerOptions): FreeMarkerHandle;
  setClusteredPoints(points: ClusterPointItem[], onPointClick?: (point: ClusterPointItem) => void): void;
  clearClusteredPoints(): void;
  setAccuracyCircle?(lat: number, lng: number, radiusMeters: number): void;
  clearAccuracyCircle?(): void;
  closeAllPopups(): void;
  onClick(handler: (lat: number, lng: number) => void): void;
  onReady(handler: () => void): void;
  destroy(): void;
}

const OPENFREEMAP_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const OPENFREEMAP_DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark';
const OPENFREEMAP_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const STYLE_CACHE_STORAGE_PREFIX = 'lc_ofm_style_v5_';
const STYLE_VALID_TTL_MS = 30 * 60 * 1000;
const STYLE_FAIL_TTL_MS = 5 * 60 * 1000;
const VECTOR_STALL_WATCHDOG_MS = 7500;
const LOCAL_PLACES_SOURCE_ID = 'lc-local-places-source';
const LOCAL_PLACES_DOTS_LAYER_ID = 'lc-local-places-dots';
const LOCAL_PLACES_LABEL_LAYER_ID = 'lc-local-places-labels';

interface LocalPlaceItem {
  name: string;
  lat: number;
  lng: number;
  category?: 'settlement' | 'transit' | 'civic' | 'landmark';
}

const CLUSTER_SOURCE_ID = 'lc-clustered-source';
const CLUSTER_CIRCLE_LAYER_ID = 'lc-clusters';
const CLUSTER_COUNT_LAYER_ID = 'lc-cluster-count';
const UNCLUSTERED_LAYER_ID = 'lc-unclustered-points';
const ACCURACY_SOURCE_ID = 'lc-accuracy-source';
const ACCURACY_FILL_LAYER_ID = 'lc-accuracy-fill';
const ACCURACY_STROKE_LAYER_ID = 'lc-accuracy-stroke';

const OSM_STANDARD_TILES = [
  'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
  'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
  'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png'
];

const OSM_HOT_TILES = [
  'https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
  'https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
  'https://c.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png'
];

const ESRI_SATELLITE_TILE =
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const ESRI_LABELS_TILE =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

/**
 * Best-of-Best Free Map Engine Service
 *
 * - Primary Renderer: MapLibre GL JS (parallelized import + worker check + session-cached OpenFreeMap vector styles,
 *   idle WebWorker prewarm, GeoJSON GPU clustering, CARTO @2x / OSM raster failover, and Esri Satellite Hybrid).
 * - Automatic Self-Healing & Fallback Renderer: Leaflet (if WebGL or Web Workers are unavailable or fail mid-lifecycle).
 */
@Injectable({
  providedIn: 'root'
})
export class FreeMapEngineService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly styleCache = new Map<string, any | false>();
  private readonly localPlacesCache = new Map<string, LocalPlaceItem[]>();
  private stylesInjected = false;
  private workerConfigured = false;
  private workerReachablePromise: Promise<boolean> | null = null;
  private prewarmScheduled = false;

  /**
   * Prefetches MapLibre chunk, worker asset, and style JSON during idle browser time
   * and spawns MapLibre's worker pool ahead of user clicks.
   */
  scheduleIdlePrewarm(isDark: boolean): void {
    if (this.prewarmScheduled || !isPlatformBrowser(this.platformId)) return;
    this.prewarmScheduled = true;

    const runWarmup = async () => {
      try {
        if (!this.isWebGLAvailable()) return;
        const [workerOk, maplibregl] = await Promise.all([
          this.ensureWorkerAssetAvailable(),
          import('maplibre-gl'),
          this.resolveMapLibreStyle(isDark, false)
        ]);
        if (workerOk) {
          this.configureMapLibreWorker(maplibregl);
          if (typeof maplibregl.prewarm === 'function') {
            maplibregl.prewarm();
          }
        }
      } catch {
        // Silent background warmup
      }
    };

    const ric = (window as any).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => void runWarmup(), { timeout: 3500 });
    } else {
      setTimeout(() => void runWarmup(), 1600);
    }
  }

  async createMap(container: HTMLElement, opts: FreeMapOptions): Promise<FreeMapController> {
    if (!isPlatformBrowser(this.platformId)) {
      throw new Error('FreeMapEngineService requires a browser environment');
    }

    this.injectSharedCss();
    container.style.isolation = 'isolate';
    container.style.zIndex = '0';
    container.style.backgroundColor = opts.isDark ? '#0f172a' : '#f1f5f9';
    container.style.opacity = '0';
    container.style.transition = 'opacity 200ms ease-out';

    if (this.isWebGLAvailable()) {
      try {
        return await this.createMapLibreController(container, opts);
      } catch (err) {
        console.warn('[FreeMapEngine] MapLibre GL initialization failed, falling back to Leaflet.', err);
      }
    }

    return await this.createLeafletController(container, opts);
  }

  private getMapLibreWorkerUrl(): string {
    return new URL('assets/maplibre-gl-worker.mjs', document.baseURI).href;
  }

  private configureMapLibreWorker(maplibregl: any): void {
    if (!this.workerConfigured && typeof maplibregl?.setWorkerUrl === 'function') {
      maplibregl.setWorkerUrl(this.getMapLibreWorkerUrl());
      this.workerConfigured = true;
    }
  }

  private ensureWorkerAssetAvailable(): Promise<boolean> {
    if (this.workerReachablePromise) {
      return this.workerReachablePromise;
    }
    if (typeof Worker !== 'function') {
      this.workerReachablePromise = Promise.resolve(false);
      return this.workerReachablePromise;
    }
    const workerUrl = this.getMapLibreWorkerUrl();
    this.workerReachablePromise = fetch(workerUrl, { method: 'HEAD' })
      .then((res) => {
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        return res.ok && !contentType.includes('text/html');
      })
      .catch(() => false);
    return this.workerReachablePromise;
  }

  private isWebGLAvailable(): boolean {
    try {
      const canvas = document.createElement('canvas');
      return !!(
        canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
        canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
        canvas.getContext('experimental-webgl')
      );
    } catch {
      return false;
    }
  }

  private getBackendStyleUrl(isDark: boolean): string {
    const base = ((environment as any).nodeApiUrl || '').replace(/\/$/, '');
    return `${base}/api/legal/maps/style?theme=${isDark ? 'dark' : 'light'}`;
  }

  private async fetchLocalPlaces(lat: number, lng: number): Promise<LocalPlaceItem[]> {
    const latGrid = (Math.round(lat / 0.05) * 0.05).toFixed(2);
    const lngGrid = (Math.round(lng / 0.05) * 0.05).toFixed(2);
    const cacheKey = `${latGrid},${lngGrid}`;
    const cached = this.localPlacesCache.get(cacheKey);
    if (cached) return cached;

    const base = ((environment as any).nodeApiUrl || '').replace(/\/$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    try {
      const res = await fetch(
        `${base}/api/legal/maps/local-places?lat=${encodeURIComponent(latGrid)}&lng=${encodeURIComponent(lngGrid)}`,
        { signal: controller.signal }
      );
      if (!res.ok) return [];
      const body = await res.json();
      const items = Array.isArray(body?.data) ? (body.data as LocalPlaceItem[]) : [];
      if (this.localPlacesCache.size > 40) {
        this.localPlacesCache.clear();
      }
      this.localPlacesCache.set(cacheKey, items);
      return items;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveMapLibreStyle(isDark: boolean, isSatellite: boolean): Promise<any> {
    if (isSatellite) {
      return {
        version: 8,
        glyphs: OPENFREEMAP_GLYPHS,
        sources: {
          'esri-imagery': {
            type: 'raster',
            tiles: [ESRI_SATELLITE_TILE],
            tileSize: 256,
            maxzoom: 19,
            attribution: '&copy; Esri, Maxar, Earthstar Geographics'
          },
          'esri-labels': {
            type: 'raster',
            tiles: [ESRI_LABELS_TILE],
            tileSize: 256,
            maxzoom: 19
          }
        },
        layers: [
          { id: 'esri-imagery-layer', type: 'raster', source: 'esri-imagery' },
          { id: 'esri-labels-layer', type: 'raster', source: 'esri-labels' }
        ]
      };
    }

    // Tier 1: Backend-cached style JSON with pre-inlined TileJSON URLs (eliminates /planet round-trip)
    const backendStyle = await this.fetchAndValidateStyle(this.getBackendStyleUrl(isDark));
    if (backendStyle) {
      return isDark ? this.enhanceDarkVectorStyle(backendStyle) : this.enhanceLightVectorStyle(backendStyle);
    }

    // Tier 2: Direct OpenFreeMap Liberty style fallback
    const baseStyle = await this.fetchAndValidateStyle(OPENFREEMAP_LIBERTY_STYLE);
    if (baseStyle) {
      return isDark ? this.enhanceDarkVectorStyle(baseStyle) : this.enhanceLightVectorStyle(baseStyle);
    }

    return this.buildRasterStyle(isDark ? 'osm-dark' : 'osm-light');
  }

  private buildRasterStyle(kind: 'osm-light' | 'osm-dark' | 'osm-hot'): any {
    const tiles = kind === 'osm-hot' ? OSM_HOT_TILES : OSM_STANDARD_TILES;
    const isDark = kind === 'osm-dark';
    const attribution =
      kind === 'osm-hot'
        ? '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, Tiles courtesy of Humanitarian OSM Team'
        : '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

    return {
      version: 8,
      glyphs: OPENFREEMAP_GLYPHS,
      sources: {
        basemap: {
          type: 'raster',
          tiles,
          tileSize: 256,
          maxzoom: 19,
          attribution
        }
      },
      layers: [
        ...(isDark ? [{ id: 'background', type: 'background', paint: { 'background-color': '#0f172a' } }] : []),
        {
          id: 'basemap-layer',
          type: 'raster',
          source: 'basemap',
          ...(isDark
            ? {
                paint: {
                  'raster-brightness-max': 0.72,
                  'raster-contrast': 0.12,
                  'raster-saturation': -0.35
                }
              }
            : {})
        }
      ]
    };
  }

  private getStyleStorageKey(url: string): string {
    if (url.includes('/maps/style')) {
      const theme = url.includes('theme=dark') ? 'backend_dark' : 'backend_light';
      return `${STYLE_CACHE_STORAGE_PREFIX}${theme}`;
    }
    return `${STYLE_CACHE_STORAGE_PREFIX}${url.split('/').pop() || 'default'}`;
  }

  private async fetchAndValidateStyle(url: string): Promise<any | null> {
    if (this.styleCache.has(url)) {
      const mem = this.styleCache.get(url);
      return mem || null;
    }

    const storageKey = this.getStyleStorageKey(url);
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        const age = Date.now() - Number(parsed?.ts || 0);
        if (parsed?.valid && parsed?.style && age < STYLE_VALID_TTL_MS) {
          this.styleCache.set(url, parsed.style);
          return parsed.style;
        }
        if (parsed && parsed.valid === false && age < STYLE_FAIL_TTL_MS) {
          this.styleCache.set(url, false);
          return null;
        }
        sessionStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage access issues
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2400);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);

      if (!res.ok) {
        this.persistStyleProbe(url, storageKey, false, null);
        return null;
      }

      const json = await res.json();
      const valid = !!(json && json.version === 8 && json.sources && Array.isArray(json.layers));
      if (!valid) {
        this.persistStyleProbe(url, storageKey, false, null);
        return null;
      }

      const enhanced = url === OPENFREEMAP_DARK_STYLE ? this.enhanceDarkVectorStyle(json) : json;
      this.persistStyleProbe(url, storageKey, true, enhanced);
      return enhanced;
    } catch {
      this.persistStyleProbe(url, storageKey, false, null);
      return null;
    }
  }

  private normalizeLabelLayer(layer: any, isDark = true): any {
    const id = String(layer.id || '');
    const out: any = { ...layer };

    if (layer.type === 'symbol') {
      const isShieldOrArrow =
        id.includes('shield') || id.includes('oneway') || id.includes('one_way') || id === 'highway_name_motorway';

      if (layer.layout) {
        const nextLayout: any = { ...layer.layout };
        if (!isShieldOrArrow && nextLayout['text-field']) {
          // Single-line English/Latin priority prevents tall bilingual boxes from colliding away nearby towns
          nextLayout['text-field'] = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
        }
        if (id.startsWith('poi_')) {
          nextLayout['text-optional'] = true;
          nextLayout['icon-optional'] = true;
        }
        if (id === 'label_village' || id === 'label_town') {
          nextLayout['icon-optional'] = true;
          nextLayout['text-padding'] = 1;
        }
        if (id === 'highway-name-minor') {
          nextLayout['symbol-spacing'] = 150;
          nextLayout['text-padding'] = 2;
        } else if (id === 'highway-name-major') {
          nextLayout['symbol-spacing'] = 180;
        }
        out.layout = nextLayout;
      }

      const isCountryOrState = id.includes('country') || id.endsWith('_state');
      if (!isCountryOrState && (id.startsWith('label_') || id.startsWith('place_'))) {
        delete out.maxzoom;
      }

      if (id === 'poi_r1') out.minzoom = 12;
      else if (id === 'poi_r7') out.minzoom = 13;
      else if (id === 'poi_r20') out.minzoom = 14;
      else if (id === 'poi_transit') out.minzoom = 11.5;
      else if (id === 'highway-name-major') out.minzoom = 10;
      else if (id === 'highway-name-minor') out.minzoom = 12.5;
      else if (id === 'highway-name-path') out.minzoom = 13.5;
      else if (id === 'label_village') out.minzoom = 8;
      else if (id === 'label_other') {
        out.minzoom = 8.5;
        if (out.layout) {
          out.layout = {
            ...out.layout,
            'text-padding': 1,
            'text-transform': 'none',
            'text-size': ['interpolate', ['linear'], ['zoom'], 8.5, 10.5, 14, 13]
          };
        }
      }
    } else if (id === 'building') {
      out.minzoom = 12.5;
    } else if (layer.type === 'line') {
      const paint = out.paint ? { ...out.paint } : {};
      if (id === 'road_minor') {
        paint['line-width'] = ['interpolate', ['exponential', 1.2], ['zoom'], 10.5, 0.7, 12, 1.3, 14, 3, 20, 18];
        if (!isDark) paint['line-color'] = '#ffffff';
        out.minzoom = 10.5;
        out.paint = paint;
      } else if (id === 'road_minor_casing') {
        paint['line-opacity'] = 1;
        paint['line-width'] = ['interpolate', ['exponential', 1.2], ['zoom'], 10.5, 1.3, 12, 2.2, 14, 4.6, 20, 20];
        if (!isDark) paint['line-color'] = '#b8b2a8';
        out.minzoom = 10.5;
        out.paint = paint;
      } else if (id === 'road_service_track') {
        paint['line-width'] = ['interpolate', ['exponential', 1.2], ['zoom'], 11.5, 0.55, 13, 1.0, 14, 1.8, 16, 2.8, 20, 8];
        if (!isDark) paint['line-color'] = '#fafaf9';
        out.minzoom = 11.5;
        out.paint = paint;
      } else if (id === 'road_service_track_casing') {
        paint['line-width'] = ['interpolate', ['exponential', 1.2], ['zoom'], 11.5, 1.0, 13, 1.7, 14, 2.8, 16, 4.4, 20, 11];
        if (!isDark) paint['line-color'] = '#c6c0b6';
        out.minzoom = 11.5;
        out.paint = paint;
      } else if (id === 'road_path_pedestrian') {
        out.minzoom = 12.5;
        if (!isDark) paint['line-color'] = '#94a3b8';
        out.paint = paint;
      } else if (id === 'road_link' || id === 'road_link_casing') {
        out.minzoom = 11.5;
      }
    }

    return out;
  }

  private enhanceLightVectorStyle(style: any): any {
    if (!style || !Array.isArray(style.layers)) return style;
    return {
      ...style,
      layers: style.layers.map((layer: any) => this.normalizeLabelLayer(layer, false))
    };
  }

  private enhanceDarkVectorStyle(style: any): any {
    if (!style || !Array.isArray(style.layers)) return style;
    return {
      ...style,
      layers: style.layers.map((rawLayer: any) => {
        const layer = this.normalizeLabelLayer(rawLayer, true);
        const id = String(layer.id || '');
        const paint = layer.paint ? { ...layer.paint } : {};

        if (id === 'background') {
          paint['background-color'] = '#0f172a';
        } else if (id === 'natural_earth') {
          paint['raster-opacity'] = 0.08;
        } else if (id === 'water') {
          paint['fill-color'] = '#172a45';
        } else if (id.startsWith('waterway') && layer.type === 'line') {
          paint['line-color'] = '#1e3a5f';
        } else if (id === 'park') {
          paint['fill-color'] = '#132925';
          paint['fill-opacity'] = 0.65;
          paint['fill-outline-color'] = '#1d3c35';
        } else if (id === 'park_outline') {
          paint['line-color'] = '#1f423a';
        } else if (id === 'landcover_wood' || id === 'landcover_grass') {
          paint['fill-color'] = '#132925';
          paint['fill-opacity'] = 0.5;
        } else if (id === 'landcover_wetland' || id === 'road_area_pattern') {
          delete paint['fill-pattern'];
          paint['fill-color'] = '#16243a';
          paint['fill-opacity'] = 0.4;
        } else if (id === 'landcover_ice' || id === 'landcover_ice_shelf' || id === 'landcover_glacier') {
          paint['fill-color'] = '#1c2b45';
          paint['fill-opacity'] = 0.7;
        } else if (id === 'landcover_sand') {
          paint['fill-color'] = '#1c2434';
        } else if (id === 'landuse_hospital') {
          paint['fill-color'] = '#2a1c2e';
        } else if (id === 'landuse_school') {
          paint['fill-color'] = '#1b263d';
        } else if (id.startsWith('landuse_')) {
          paint['fill-color'] = '#141f35';
          paint['fill-opacity'] = 0.55;
        } else if (id === 'aeroway_fill' || id === 'aeroway-area') {
          paint['fill-color'] = '#1e293b';
          paint['fill-opacity'] = 0.8;
        } else if (id.startsWith('aeroway') && layer.type === 'line') {
          paint['line-color'] = '#334155';
        } else if (id === 'building') {
          paint['fill-color'] = '#1d2b44';
          paint['fill-outline-color'] = '#314568';
        } else if (id === 'building-3d') {
          paint['fill-extrusion-color'] = '#243554';
          paint['fill-extrusion-opacity'] = 0.75;
        } else if (id.startsWith('boundary')) {
          paint['line-color'] = id.includes('disputed') ? '#64748b' : '#475569';
        } else if (id === 'road_area_pier') {
          paint['fill-color'] = '#162238';
        } else if (id === 'road_pier') {
          paint['line-color'] = '#2b3e5c';
        } else if (
          layer.type === 'line' &&
          (id.startsWith('road_') ||
            id.startsWith('tunnel_') ||
            id.startsWith('bridge_') ||
            id.startsWith('highway_') ||
            id.startsWith('railway'))
        ) {
          if (id.includes('rail') || id.startsWith('railway')) {
            paint['line-color'] = id.includes('dashline') ? '#0f172a' : '#3e5270';
          } else if (id === 'highway_path' || id.includes('path') || id.includes('pedestrian')) {
            paint['line-color'] = '#3f5678';
          } else if (id.includes('service')) {
            paint['line-color'] = id.includes('casing') ? '#1e2c44' : '#3b5375';
          } else if (id === 'highway_minor' || id.includes('minor')) {
            paint['line-color'] = id.includes('casing') ? '#22334d' : '#4a648a';
          } else if (id === 'highway_major_casing' || id === 'highway_major_subtle' || id === 'highway_motorway_subtle') {
            paint['line-color'] = '#475569';
          } else if (id === 'highway_major_inner') {
            paint['line-color'] = '#1e293b';
          } else if (id === 'highway_motorway_casing') {
            paint['line-color'] = '#64748b';
          } else if (id.includes('motorway') || id.includes('_link')) {
            paint['line-color'] = id.includes('casing') ? '#64748b' : '#4f6c96';
          } else if (id.includes('trunk') || id.includes('primary')) {
            paint['line-color'] = id.includes('casing') ? '#475569' : '#4b658c';
          } else if (id.includes('secondary') || id.includes('tertiary')) {
            paint['line-color'] = id.includes('casing') ? '#3b4c66' : '#3d5578';
          } else {
            paint['line-color'] = id.includes('casing') ? '#1e2c44' : '#334866';
          }
        } else if (layer.type === 'symbol') {
          if (id.includes('shield')) {
            // Keep highway shield inner text dark for crisp readability on light shield sprites
          } else if (id.includes('water')) {
            paint['text-color'] = '#93c5fd';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.7;
          } else if (id.startsWith('highway_name') || id.startsWith('highway-name')) {
            paint['text-color'] = '#e2e8f0';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.7;
          } else if (id === 'poi_transit') {
            paint['text-color'] = '#7dd3fc';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.8;
            paint['icon-opacity'] = 0.95;
          } else if (id.startsWith('poi_')) {
            paint['text-color'] = '#cbd5e1';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.7;
            paint['icon-opacity'] = 0.9;
          } else if (id === 'airport') {
            paint['text-color'] = '#93c5fd';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.8;
            paint['icon-opacity'] = 0.95;
          } else if (
            id.startsWith('place_city') ||
            id.startsWith('place_state') ||
            id.startsWith('place_country') ||
            id.startsWith('label_city') ||
            id.startsWith('label_state') ||
            id.startsWith('label_country')
          ) {
            paint['text-color'] = '#ffffff';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 2.2;
          } else if (id.startsWith('place_') || id.startsWith('label_')) {
            paint['text-color'] = '#f1f5f9';
            paint['text-halo-color'] = '#0f172a';
            paint['text-halo-width'] = 1.9;
            if (typeof paint['icon-opacity'] === 'number') {
              paint['icon-opacity'] = 0.95;
            }
          } else {
            if (paint['text-color']) {
              paint['text-color'] = '#e2e8f0';
              paint['text-halo-color'] = '#0f172a';
              paint['text-halo-width'] = 1.7;
            }
            if (typeof paint['icon-opacity'] === 'number') {
              paint['icon-opacity'] = 0.95;
            }
          }
        }

        return { ...layer, paint };
      })
    };
  }

  private persistStyleProbe(url: string, storageKey: string, valid: boolean, style: any | null): void {
    this.styleCache.set(url, valid && style ? style : false);
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({ ts: Date.now(), valid, ...(valid && style ? { style } : {}) })
      );
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  private async createMapLibreController(
    container: HTMLElement,
    opts: FreeMapOptions
  ): Promise<FreeMapController> {
    // Run worker verification, MapLibre chunk import, and style JSON load concurrently
    const [workerOk, maplibregl, initialStyle] = await Promise.all([
      this.ensureWorkerAssetAvailable(),
      import('maplibre-gl'),
      this.resolveMapLibreStyle(opts.isDark, opts.isSatellite)
    ]);

    if (!workerOk) {
      throw new Error('MapLibre worker asset unavailable');
    }

    this.configureMapLibreWorker(maplibregl);

    let currentDark = opts.isDark;
    let currentSat = opts.isSatellite;
    let styleFailedToRaster = false;
    let tileErrorCount = 0;
    let destroyed = false;
    let leafletFallback: FreeMapController | null = null;
    let healingPromise: Promise<void> | null = null;

    container.innerHTML = '';

    const map = new maplibregl.Map({
      container,
      style: initialStyle,
      center: [opts.center[1], opts.center[0]], // MapLibre uses [lng, lat]
      zoom: opts.zoom,
      attributionControl: { compact: true },
      interactive: opts.interactive !== false
    });

    if (opts.showZoomControl) {
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    }

    const activeMarkers = new Set<{
      marker: any;
      popup?: any;
      el: HTMLElement;
      opts: FreeMarkerOptions;
      proxy: { inner?: FreeMarkerHandle };
    }>();
    const activePopups = new Set<any>();
    const readyHandlers: Array<() => void> = [];
    const clickHandlers: Array<(lat: number, lng: number) => void> = [];
    let clusteredState: { points: ClusterPointItem[]; onPointClick?: (p: ClusterPointItem) => void } | null = null;
    let accuracyState: { lat: number; lng: number; radiusMeters: number } | null = null;
    let latestLocalPlaces: LocalPlaceItem[] = [];
    let localPlacesTimer: any = null;
    let clusterEventsBound = false;
    let isReady = false;

    const applyLocalPlacesToMap = (items: LocalPlaceItem[] = latestLocalPlaces) => {
      latestLocalPlaces = items;
      if (destroyed || leafletFallback || currentSat || !items.length) return;
      if (!map.isStyleLoaded()) return;

      const geojson: any = {
        type: 'FeatureCollection',
        features: items.map((pt) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [pt.lng, pt.lat] },
          properties: { name: pt.name, category: pt.category || 'landmark' }
        }))
      };

      const existing = map.getSource(LOCAL_PLACES_SOURCE_ID) as any;
      if (existing && typeof existing.setData === 'function') {
        existing.setData(geojson);
        return;
      }

      map.addSource(LOCAL_PLACES_SOURCE_ID, { type: 'geojson', data: geojson });
      map.addLayer({
        id: LOCAL_PLACES_DOTS_LAYER_ID,
        type: 'circle',
        source: LOCAL_PLACES_SOURCE_ID,
        minzoom: 9.5,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9.5, 2.2, 14, 3.8],
          'circle-color': [
            'match',
            ['get', 'category'],
            'transit',
            '#38bdf8',
            'civic',
            '#a78bfa',
            'settlement',
            '#fbbf24',
            '#94a3b8'
          ],
          'circle-stroke-width': 1,
          'circle-stroke-color': currentDark ? '#0f172a' : '#ffffff',
          'circle-opacity': 0.85
        }
      });
      map.addLayer({
        id: LOCAL_PLACES_LABEL_LAYER_ID,
        type: 'symbol',
        source: LOCAL_PLACES_SOURCE_ID,
        minzoom: 9.5,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9.5, 10.5, 14, 12.5],
          'text-anchor': 'top',
          'text-offset': [0, 0.55],
          'text-max-width': 10,
          'text-padding': 4,
          'text-allow-overlap': false
        },
        paint: {
          'text-color': currentDark ? '#e2e8f0' : '#1e293b',
          'text-halo-color': currentDark ? '#0f172a' : '#ffffff',
          'text-halo-width': 1.8
        }
      });
    };

    const scheduleLocalPlacesRefresh = () => {
      if (destroyed || leafletFallback || currentSat) return;
      clearTimeout(localPlacesTimer);
      localPlacesTimer = setTimeout(() => {
        if (destroyed || leafletFallback || currentSat) return;
        try {
          const z = map.getZoom?.() ?? opts.zoom;
          if (z < 9.5) return;
          const center = map.getCenter?.();
          const cLat = center?.lat ?? opts.center[0];
          const cLng = center?.lng ?? opts.center[1];
          void this.fetchLocalPlaces(cLat, cLng).then((items) => {
            if (!destroyed && !leafletFallback && !currentSat && items.length) {
              applyLocalPlacesToMap(items);
            }
          });
        } catch {
          // Ignore transient map state errors
        }
      }, 280);
    };

    const revealContainer = () => {
      container.style.opacity = '1';
    };

    const fireReady = () => {
      revealContainer();
      if (isReady) return;
      isReady = true;
      clearTimeout(vectorStallTimer);
      clearTimeout(readyFallbackTimer);
      map.off('render', checkTilesReady);
      readyHandlers.forEach((h) => {
        try {
          h();
        } catch {
          // Ignore callback errors
        }
      });
    };

    const checkTilesReady = () => {
      if (isReady || destroyed) return;
      try {
        if (map.isStyleLoaded() && map.areTilesLoaded()) {
          fireReady();
        }
      } catch {
        // Ignore transient style checks
      }
    };

    map.once('idle', () => {
      fireReady();
      scheduleLocalPlacesRefresh();
    });
    map.on('moveend', scheduleLocalPlacesRefresh);
    map.on('render', checkTilesReady);

    // If OpenFreeMap vector tiles stall beyond 7.5s, fail over to API-key-free OpenStreetMap raster tiles
    const vectorStallTimer = setTimeout(() => {
      if (isReady || destroyed || leafletFallback) return;
      if (!currentSat && !styleFailedToRaster) {
        styleFailedToRaster = true;
        console.warn('[FreeMapEngine] Vector tiles slow to arrive; switching to OpenStreetMap raster tiles.');
        try {
          map.setStyle(this.buildRasterStyle(currentDark ? 'osm-dark' : 'osm-light'));
        } catch {
          fireReady();
        }
      }
    }, VECTOR_STALL_WATCHDOG_MS);

    const readyFallbackTimer = setTimeout(fireReady, 8500);

    const closeAllPopups = () => {
      if (leafletFallback) {
        leafletFallback.closeAllPopups();
        return;
      }
      activePopups.forEach((p) => {
        try {
          p.remove();
        } catch {
          // Ignore
        }
      });
    };

    const removeClusterLayersFromMap = () => {
      try {
        if (map.getLayer(CLUSTER_COUNT_LAYER_ID)) map.removeLayer(CLUSTER_COUNT_LAYER_ID);
        if (map.getLayer(CLUSTER_CIRCLE_LAYER_ID)) map.removeLayer(CLUSTER_CIRCLE_LAYER_ID);
        if (map.getLayer(UNCLUSTERED_LAYER_ID)) map.removeLayer(UNCLUSTERED_LAYER_ID);
        if (map.getSource(CLUSTER_SOURCE_ID)) map.removeSource(CLUSTER_SOURCE_ID);
      } catch {
        // Style might still be loading
      }
    };

    const applyClusterLayersToMap = () => {
      if (!clusteredState || leafletFallback || destroyed) return;
      if (!map.isStyleLoaded()) return;

      const geojson: any = {
        type: 'FeatureCollection',
        features: clusteredState.points.map((pt, idx) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [pt.lng, pt.lat] },
          properties: {
            idx,
            id: pt.id,
            color: pt.color,
            title: pt.title,
            popupHtml: pt.popupHtml
          }
        }))
      };

      const existingSrc = map.getSource(CLUSTER_SOURCE_ID) as any;
      if (existingSrc && typeof existingSrc.setData === 'function') {
        existingSrc.setData(geojson);
        return;
      }

      map.addSource(CLUSTER_SOURCE_ID, {
        type: 'geojson',
        data: geojson,
        cluster: true,
        clusterMaxZoom: 12,
        clusterRadius: 48
      });

      map.addLayer({
        id: CLUSTER_CIRCLE_LAYER_ID,
        type: 'circle',
        source: CLUSTER_SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': ['step', ['get', 'point_count'], '#6366f1', 15, '#0ea5e9', 45, '#8b5cf6'],
          'circle-radius': ['step', ['get', 'point_count'], 16, 15, 21, 45, 26],
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#ffffff'
        }
      });

      map.addLayer({
        id: CLUSTER_COUNT_LAYER_ID,
        type: 'symbol',
        source: CLUSTER_SOURCE_ID,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      });

      map.addLayer({
        id: UNCLUSTERED_LAYER_ID,
        type: 'circle',
        source: CLUSTER_SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'circle-radius': 8,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff'
        }
      });

      if (!clusterEventsBound) {
        clusterEventsBound = true;

        map.on('click', CLUSTER_CIRCLE_LAYER_ID, async (ev: any) => {
          const features = map.queryRenderedFeatures(ev.point, { layers: [CLUSTER_CIRCLE_LAYER_ID] });
          if (!features.length) return;
          const clusterId = features[0].properties?.['cluster_id'];
          const src = map.getSource(CLUSTER_SOURCE_ID) as any;
          if (!src || clusterId === undefined) return;
          try {
            const zoom = await src.getClusterExpansionZoom(clusterId);
            const coords = (features[0].geometry as any).coordinates;
            map.easeTo({ center: coords, zoom, duration: 400 });
          } catch {
            // Ignore
          }
        });

        map.on('click', UNCLUSTERED_LAYER_ID, (ev: any) => {
          const feat = ev.features?.[0];
          if (!feat || !clusteredState) return;
          const props: Record<string, any> = feat.properties || {};
          const coords = (feat.geometry as any).coordinates;
          const item = clusteredState.points[Number(props['idx'])] || {
            id: props['id'],
            lat: coords[1],
            lng: coords[0],
            color: props['color'],
            title: props['title'],
            popupHtml: props['popupHtml']
          };

          if (item.popupHtml) {
            closeAllPopups();
            const popup = new maplibregl.Popup({
              offset: [0, -10],
              closeButton: false,
              closeOnClick: false,
              maxWidth: '280px',
              className: 'lc-free-map-popup'
            })
              .setLngLat(coords)
              .setHTML(item.popupHtml)
              .addTo(map);
            activePopups.add(popup);
          }

          clusteredState.onPointClick?.(item);
        });

        map.on('mouseenter', CLUSTER_CIRCLE_LAYER_ID, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', CLUSTER_CIRCLE_LAYER_ID, () => {
          map.getCanvas().style.cursor = '';
        });
        map.on('mouseenter', UNCLUSTERED_LAYER_ID, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', UNCLUSTERED_LAYER_ID, () => {
          map.getCanvas().style.cursor = '';
        });
      }
    };

    const buildCircleGeoJson = (lat: number, lng: number, radiusMeters: number) => {
      const steps = 48;
      const km = Math.max(0.05, radiusMeters / 1000);
      const latRad = (lat * Math.PI) / 180;
      const degLat = km / 110.574;
      const degLng = km / (111.320 * Math.max(0.15, Math.cos(latRad)));
      const coords: number[][] = [];
      for (let i = 0; i <= steps; i++) {
        const theta = (i / steps) * 2 * Math.PI;
        coords.push([lng + degLng * Math.cos(theta), lat + degLat * Math.sin(theta)]);
      }
      return {
        type: 'FeatureCollection' as const,
        features: [
          {
            type: 'Feature' as const,
            geometry: { type: 'Polygon' as const, coordinates: [coords] },
            properties: {}
          }
        ]
      };
    };

    const removeAccuracyCircleFromMap = () => {
      try {
        if (map.getLayer(ACCURACY_STROKE_LAYER_ID)) map.removeLayer(ACCURACY_STROKE_LAYER_ID);
        if (map.getLayer(ACCURACY_FILL_LAYER_ID)) map.removeLayer(ACCURACY_FILL_LAYER_ID);
        if (map.getSource(ACCURACY_SOURCE_ID)) map.removeSource(ACCURACY_SOURCE_ID);
      } catch {
        // Ignore
      }
    };

    const applyAccuracyCircleToMap = () => {
      if (!accuracyState || leafletFallback || destroyed) return;
      if (!map.isStyleLoaded()) return;
      const geojson = buildCircleGeoJson(accuracyState.lat, accuracyState.lng, accuracyState.radiusMeters);
      const existing = map.getSource(ACCURACY_SOURCE_ID) as any;
      if (existing && typeof existing.setData === 'function') {
        existing.setData(geojson);
        return;
      }
      map.addSource(ACCURACY_SOURCE_ID, { type: 'geojson', data: geojson });
      map.addLayer({
        id: ACCURACY_FILL_LAYER_ID,
        type: 'fill',
        source: ACCURACY_SOURCE_ID,
        paint: {
          'fill-color': '#3b82f6',
          'fill-opacity': 0.12
        }
      });
      map.addLayer({
        id: ACCURACY_STROKE_LAYER_ID,
        type: 'line',
        source: ACCURACY_SOURCE_ID,
        paint: {
          'line-color': '#60a5fa',
          'line-width': 1.5,
          'line-opacity': 0.65
        }
      });
    };

    map.on('style.load', () => {
      if (accuracyState) {
        applyAccuracyCircleToMap();
      }
      if (clusteredState) {
        applyClusterLayersToMap();
      }
      if (latestLocalPlaces.length && !currentSat) {
        applyLocalPlacesToMap();
      }
      scheduleLocalPlacesRefresh();
    });

    const healToLeaflet = () => {
      if (healingPromise || leafletFallback || destroyed) return;
      healingPromise = (async () => {
        console.warn('[FreeMapEngine] MapLibre runtime worker/WebGL error; self-healing to Leaflet.');
        const center = map.getCenter?.() || { lat: opts.center[0], lng: opts.center[1] };
        const zoom = Math.round(map.getZoom?.() ?? opts.zoom);

        clearTimeout(vectorStallTimer);
        clearTimeout(readyFallbackTimer);
        map.off('render', checkTilesReady);
        closeAllPopups();
        activeMarkers.forEach((r) => {
          try {
            r.marker.remove();
          } catch {
            // Ignore
          }
        });
        try {
          map.remove();
        } catch {
          // Ignore
        }

        const lf = await this.createLeafletController(container, {
          center: [center.lat, center.lng],
          zoom,
          isDark: currentDark,
          isSatellite: currentSat,
          showZoomControl: opts.showZoomControl,
          interactive: opts.interactive
        });

        if (destroyed) {
          lf.destroy();
          return;
        }

        leafletFallback = lf;
        activeMarkers.forEach((r) => {
          r.proxy.inner = lf.addMarker(r.opts);
        });
        clickHandlers.forEach((h) => lf.onClick(h));
        if (clusteredState) {
          lf.setClusteredPoints(clusteredState.points, clusteredState.onPointClick);
        }
        if (accuracyState) {
          lf.setAccuracyCircle?.(accuracyState.lat, accuracyState.lng, accuracyState.radiusMeters);
        }
        fireReady();
      })();
    };

    map.on('error', (e: any) => {
      const errMsg = String(e?.error?.message || e?.message || '').toLowerCase();
      if (errMsg.includes('webgl') || errMsg.includes('worker')) {
        healToLeaflet();
        return;
      }
      if (errMsg.includes('abort') || errMsg.includes('cancel') || e?.sourceId === 'ne2_shaded') {
        return;
      }
      tileErrorCount++;
      if (!currentSat && !styleFailedToRaster && tileErrorCount >= 8) {
        styleFailedToRaster = true;
        try {
          map.setStyle(this.buildRasterStyle(currentDark ? 'osm-dark' : 'osm-light'));
        } catch {
          // Ignore
        }
      } else if (!currentSat && styleFailedToRaster && tileErrorCount >= 16) {
        try {
          map.setStyle(this.buildRasterStyle('osm-hot'));
        } catch {
          // Ignore
        }
      }
    });

    const controller: FreeMapController = {
      get engine(): 'maplibre' | 'leaflet' {
        return leafletFallback ? 'leaflet' : 'maplibre';
      },

      setCenter(lat: number, lng: number, zoom?: number): void {
        if (leafletFallback) {
          leafletFallback.setCenter(lat, lng, zoom);
          return;
        }
        map.setCenter([lng, lat]);
        if (zoom !== undefined) {
          map.setZoom(zoom);
        }
      },

      panTo(lat: number, lng: number, zoom?: number): void {
        if (leafletFallback) {
          leafletFallback.panTo(lat, lng, zoom);
          return;
        }
        map.easeTo({
          center: [lng, lat],
          ...(zoom !== undefined ? { zoom } : {}),
          duration: 450
        });
      },

      setZoom(zoom: number): void {
        if (leafletFallback) {
          leafletFallback.setZoom(zoom);
          return;
        }
        map.setZoom(zoom);
      },

      fitBounds(points, padding = 48, maxZoom = 14): void {
        if (leafletFallback) {
          leafletFallback.fitBounds(points, padding, maxZoom);
          return;
        }
        if (!points.length) return;
        if (points.length === 1) {
          map.setCenter([points[0].lng, points[0].lat]);
          map.setZoom(Math.min(maxZoom, 14));
          return;
        }
        const bounds = new maplibregl.LngLatBounds();
        points.forEach((p) => bounds.extend([p.lng, p.lat]));
        map.fitBounds(bounds, { padding, maxZoom, duration: 500 });
      },

      setTheme: (isDark: boolean, isSatellite: boolean) => {
        if (leafletFallback) {
          leafletFallback.setTheme(isDark, isSatellite);
          return;
        }
        if (currentDark === isDark && currentSat === isSatellite) return;
        currentDark = isDark;
        currentSat = isSatellite;
        tileErrorCount = 0;
        styleFailedToRaster = false;
        void this.resolveMapLibreStyle(isDark, isSatellite).then((style) => {
          try {
            if (!destroyed && !leafletFallback) {
              map.setStyle(style);
            }
          } catch {
            // Map might be destroyed
          }
        });
      },

      resize(): void {
        if (leafletFallback) {
          leafletFallback.resize();
          return;
        }
        try {
          map.resize();
        } catch {
          // Ignore
        }
      },

      addMarker(mOpts: FreeMarkerOptions): FreeMarkerHandle {
        if (leafletFallback) {
          return leafletFallback.addMarker(mOpts);
        }

        const wrapper = document.createElement('div');
        wrapper.className = 'lc-free-marker-wrapper';
        wrapper.style.cursor = mOpts.draggable ? 'grab' : 'pointer';
        if (mOpts.title) wrapper.title = mOpts.title;
        if (mOpts.zIndex !== undefined) wrapper.style.zIndex = String(mOpts.zIndex);
        wrapper.innerHTML = mOpts.html;

        const marker = new maplibregl.Marker({
          element: wrapper,
          anchor: mOpts.iconAnchor ? 'bottom' : 'center',
          draggable: !!mOpts.draggable
        })
          .setLngLat([mOpts.lng, mOpts.lat])
          .addTo(map);

        let popup: any = null;
        if (mOpts.popupHtml) {
          popup = new maplibregl.Popup({
            offset: [0, -28],
            closeButton: false,
            closeOnClick: false,
            maxWidth: '280px',
            className: 'lc-free-map-popup'
          }).setHTML(mOpts.popupHtml);
          activePopups.add(popup);
        }

        const openPopup = () => {
          if (!popup) return;
          closeAllPopups();
          const lngLat = marker.getLngLat();
          popup.setLngLat(lngLat).addTo(map);
        };

        const closePopup = () => {
          if (!popup) return;
          try {
            popup.remove();
          } catch {
            // Ignore
          }
        };

        wrapper.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (popup) openPopup();
          mOpts.onClick?.();
        });

        if (mOpts.openPopupOnHover && popup) {
          wrapper.addEventListener('mouseenter', openPopup);
        }

        if (mOpts.draggable) {
          marker.on('dragend', () => {
            const pos = marker.getLngLat();
            mOpts.onDragEnd?.(pos.lat, pos.lng);
          });
        }

        const proxy: { inner?: FreeMarkerHandle } = {};
        const record = { marker, popup, el: wrapper, opts: mOpts, proxy };
        activeMarkers.add(record);

        return {
          setPosition(lat: number, lng: number): void {
            if (proxy.inner) {
              proxy.inner.setPosition(lat, lng);
              return;
            }
            marker.setLngLat([lng, lat]);
            if (popup && popup.isOpen()) {
              popup.setLngLat([lng, lat]);
            }
          },
          getPosition(): { lat: number; lng: number } {
            if (proxy.inner) return proxy.inner.getPosition();
            const p = marker.getLngLat();
            return { lat: p.lat, lng: p.lng };
          },
          openPopup(): void {
            if (proxy.inner) {
              proxy.inner.openPopup();
              return;
            }
            openPopup();
          },
          closePopup(): void {
            if (proxy.inner) {
              proxy.inner.closePopup();
              return;
            }
            closePopup();
          },
          bounce(): void {
            if (proxy.inner) {
              proxy.inner.bounce();
              return;
            }
            wrapper.classList.remove('lc-free-marker-bounce');
            void wrapper.offsetWidth;
            wrapper.classList.add('lc-free-marker-bounce');
            setTimeout(() => wrapper.classList.remove('lc-free-marker-bounce'), 900);
          },
          setZIndex(z: number): void {
            if (proxy.inner) {
              proxy.inner.setZIndex(z);
              return;
            }
            wrapper.style.zIndex = String(z);
          },
          remove(): void {
            if (proxy.inner) {
              proxy.inner.remove();
            }
            closePopup();
            if (popup) activePopups.delete(popup);
            marker.remove();
            activeMarkers.delete(record);
          }
        };
      },

      setClusteredPoints(points: ClusterPointItem[], onPointClick?: (p: ClusterPointItem) => void): void {
        clusteredState = { points, onPointClick };
        if (leafletFallback) {
          leafletFallback.setClusteredPoints(points, onPointClick);
          return;
        }
        applyClusterLayersToMap();
      },

      clearClusteredPoints(): void {
        clusteredState = null;
        if (leafletFallback) {
          leafletFallback.clearClusteredPoints();
          return;
        }
        removeClusterLayersFromMap();
      },

      setAccuracyCircle(lat: number, lng: number, radiusMeters: number): void {
        accuracyState = { lat, lng, radiusMeters };
        if (leafletFallback) {
          leafletFallback.setAccuracyCircle?.(lat, lng, radiusMeters);
          return;
        }
        applyAccuracyCircleToMap();
      },

      clearAccuracyCircle(): void {
        accuracyState = null;
        if (leafletFallback) {
          leafletFallback.clearAccuracyCircle?.();
          return;
        }
        removeAccuracyCircleFromMap();
      },

      closeAllPopups,

      onClick(handler: (lat: number, lng: number) => void): void {
        clickHandlers.push(handler);
        if (leafletFallback) {
          leafletFallback.onClick(handler);
          return;
        }
        map.on('click', (ev: any) => {
          closeAllPopups();
          if (ev?.lngLat) {
            handler(ev.lngLat.lat, ev.lngLat.lng);
          }
        });
      },

      onReady(handler: () => void): void {
        if (isReady) {
          handler();
        } else {
          readyHandlers.push(handler);
        }
      },

      destroy(): void {
        destroyed = true;
        clearTimeout(localPlacesTimer);
        clearTimeout(vectorStallTimer);
        clearTimeout(readyFallbackTimer);
        map.off('render', checkTilesReady);
        map.off('moveend', scheduleLocalPlacesRefresh);
        if (leafletFallback) {
          leafletFallback.destroy();
          leafletFallback = null;
          return;
        }
        closeAllPopups();
        activeMarkers.forEach((r) => {
          try {
            r.marker.remove();
          } catch {
            // Ignore
          }
        });
        activeMarkers.clear();
        activePopups.clear();
        try {
          map.remove();
        } catch {
          // Ignore
        }
      }
    };

    return controller;
  }

  private async createLeafletController(
    container: HTMLElement,
    opts: FreeMapOptions
  ): Promise<FreeMapController> {
    const L = await import('leaflet');
    container.innerHTML = '';

    const map = L.map(container, {
      center: opts.center,
      zoom: opts.zoom,
      zoomControl: false,
      attributionControl: true
    });

    if (opts.showZoomControl) {
      L.control.zoom({ position: 'bottomright' }).addTo(map);
    }

    if (map.attributionControl) {
      map.attributionControl.setPrefix(false);
    }

    let currentLayers: L.TileLayer[] = [];

    const applyLeafletTheme = (isDark: boolean, isSatellite: boolean) => {
      currentLayers.forEach((layer) => map.removeLayer(layer));
      currentLayers = [];

      if (isSatellite) {
        container.classList.remove('lc-leaflet-dark-tiles');
        const satLayer = L.tileLayer(ESRI_SATELLITE_TILE, {
          maxZoom: 19,
          attribution: '&copy; Esri'
        }).addTo(map);
        const labelsLayer = L.tileLayer(ESRI_LABELS_TILE, { maxZoom: 19 }).addTo(map);
        currentLayers.push(satLayer, labelsLayer);
      } else {
        container.classList.toggle('lc-leaflet-dark-tiles', isDark);
        let errorCount = 0;
        let switchedToHot = false;

        const baseLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          subdomains: 'abc',
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(map);

        baseLayer.on('tileerror', () => {
          errorCount++;
          if (!switchedToHot && errorCount >= 4) {
            switchedToHot = true;
            map.removeLayer(baseLayer);
            const hotLayer = L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
              subdomains: 'abc',
              maxZoom: 19,
              attribution: '&copy; OpenStreetMap / HOT'
            }).addTo(map);
            currentLayers = [hotLayer];
          }
        });

        currentLayers.push(baseLayer);
      }
    };

    applyLeafletTheme(opts.isDark, opts.isSatellite);

    const markersSet = new Set<L.Marker>();
    const clusteredMarkersSet = new Set<L.Marker>();
    let accuracyCircleLayer: L.Circle | null = null;
    const readyHandlers: Array<() => void> = [];
    let isReady = false;

    const fireReady = () => {
      container.style.opacity = '1';
      if (isReady) return;
      isReady = true;
      readyHandlers.forEach((h) => {
        try {
          h();
        } catch {
          // Ignore
        }
      });
    };

    setTimeout(() => {
      try {
        map.invalidateSize();
      } catch {
        // Ignore
      }
      fireReady();
    }, 150);

    const clearLeafletClusters = () => {
      clusteredMarkersSet.forEach((m) => m.remove());
      clusteredMarkersSet.clear();
    };

    return {
      engine: 'leaflet',

      setCenter(lat: number, lng: number, zoom?: number): void {
        map.setView([lat, lng], zoom !== undefined ? zoom : map.getZoom());
      },

      panTo(lat: number, lng: number, zoom?: number): void {
        if (zoom !== undefined) {
          map.flyTo([lat, lng], zoom, { animate: true, duration: 0.45 });
        } else {
          map.panTo([lat, lng], { animate: true });
        }
      },

      setZoom(zoom: number): void {
        map.setZoom(zoom);
      },

      fitBounds(points, padding = 48, maxZoom = 14): void {
        if (!points.length) return;
        if (points.length === 1) {
          map.setView([points[0].lat, points[0].lng], Math.min(maxZoom, 14));
          return;
        }
        const padTuple: [number, number] =
          typeof padding === 'number'
            ? [padding, padding]
            : [Math.max(padding.left, padding.right), Math.max(padding.top, padding.bottom)];
        const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number]));
        if (bounds.isValid()) {
          map.fitBounds(bounds, { padding: padTuple, maxZoom });
        }
      },

      setTheme(isDark: boolean, isSatellite: boolean): void {
        applyLeafletTheme(isDark, isSatellite);
      },

      resize(): void {
        try {
          map.invalidateSize();
        } catch {
          // Ignore
        }
      },

      addMarker(mOpts: FreeMarkerOptions): FreeMarkerHandle {
        const iconSize = mOpts.iconSize || [34, 38];
        const iconAnchor = mOpts.iconAnchor || [iconSize[0] / 2, iconSize[1]];
        const divIcon = L.divIcon({
          className: 'lc-leaflet-div-icon',
          html: mOpts.html,
          iconSize,
          iconAnchor,
          popupAnchor: [0, -iconAnchor[1] + 4]
        });

        const marker = L.marker([mOpts.lat, mOpts.lng], {
          icon: divIcon,
          draggable: !!mOpts.draggable,
          title: mOpts.title,
          zIndexOffset: mOpts.zIndex || 0
        }).addTo(map);

        if (mOpts.popupHtml) {
          marker.bindPopup(mOpts.popupHtml, {
            closeButton: false,
            maxWidth: 280,
            className: 'lc-free-map-popup'
          });
          if (mOpts.openPopupOnHover) {
            marker.on('mouseover', () => marker.openPopup());
          }
        }

        marker.on('click', () => {
          if (mOpts.popupHtml) marker.openPopup();
          mOpts.onClick?.();
        });

        if (mOpts.draggable) {
          marker.on('dragend', () => {
            const p = marker.getLatLng();
            mOpts.onDragEnd?.(p.lat, p.lng);
          });
        }

        markersSet.add(marker);

        return {
          setPosition(lat: number, lng: number): void {
            marker.setLatLng([lat, lng]);
          },
          getPosition(): { lat: number; lng: number } {
            const p = marker.getLatLng();
            return { lat: p.lat, lng: p.lng };
          },
          openPopup(): void {
            marker.openPopup();
          },
          closePopup(): void {
            marker.closePopup();
          },
          bounce(): void {
            const el = marker.getElement();
            if (el) {
              el.classList.remove('lc-free-marker-bounce');
              void el.offsetWidth;
              el.classList.add('lc-free-marker-bounce');
              setTimeout(() => el.classList.remove('lc-free-marker-bounce'), 900);
            }
          },
          setZIndex(z: number): void {
            marker.setZIndexOffset(z);
          },
          remove(): void {
            marker.remove();
            markersSet.delete(marker);
          }
        };
      },

      setClusteredPoints(points: ClusterPointItem[], onPointClick?: (point: ClusterPointItem) => void): void {
        clearLeafletClusters();
        points.forEach((pt) => {
          const icon = L.divIcon({
            className: 'lc-leaflet-div-icon',
            html: `<div style="width:14px;height:14px;border-radius:50%;background:${pt.color};border:2px solid #ffffff;box-shadow:0 2px 6px rgba(0,0,0,0.4);"></div>`,
            iconSize: [14, 14],
            iconAnchor: [7, 7]
          });
          const marker = L.marker([pt.lat, pt.lng], { icon, title: pt.title }).addTo(map);
          if (pt.popupHtml) {
            marker.bindPopup(pt.popupHtml, { closeButton: false, maxWidth: 280, className: 'lc-free-map-popup' });
          }
          marker.on('click', () => {
            if (pt.popupHtml) marker.openPopup();
            onPointClick?.(pt);
          });
          clusteredMarkersSet.add(marker);
        });
      },

      clearClusteredPoints: clearLeafletClusters,

      setAccuracyCircle(lat: number, lng: number, radiusMeters: number): void {
        if (accuracyCircleLayer) {
          accuracyCircleLayer.remove();
          accuracyCircleLayer = null;
        }
        accuracyCircleLayer = L.circle([lat, lng], {
          radius: Math.max(50, radiusMeters),
          color: '#3b82f6',
          weight: 1.5,
          opacity: 0.65,
          fillColor: '#3b82f6',
          fillOpacity: 0.12
        }).addTo(map);
      },

      clearAccuracyCircle(): void {
        if (accuracyCircleLayer) {
          accuracyCircleLayer.remove();
          accuracyCircleLayer = null;
        }
      },

      closeAllPopups(): void {
        map.closePopup();
      },

      onClick(handler: (lat: number, lng: number) => void): void {
        map.on('click', (ev: L.LeafletMouseEvent) => {
          handler(ev.latlng.lat, ev.latlng.lng);
        });
      },

      onReady(handler: () => void): void {
        if (isReady) {
          handler();
        } else {
          readyHandlers.push(handler);
        }
      },

      destroy(): void {
        clearLeafletClusters();
        if (accuracyCircleLayer) {
          accuracyCircleLayer.remove();
          accuracyCircleLayer = null;
        }
        markersSet.forEach((m) => m.remove());
        markersSet.clear();
        map.remove();
      }
    };
  }

  /** Build a consistent crisp map-pin HTML marker shared across map modals and cards. */
  buildPinMarkerHtml(color = '#ef4444', sizePx = 34): string {
    const heightPx = Math.round(sizePx * 1.15);
    return `
      <div style="width:${sizePx}px;height:${heightPx}px;display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.42));cursor:pointer;">
        <svg viewBox="0 0 24 24" width="${sizePx}" height="${sizePx}" aria-hidden="true">
          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" fill="${color}" stroke="#ffffff" stroke-width="1.6"/>
          <circle cx="12" cy="9" r="2.6" fill="#ffffff"/>
        </svg>
      </div>
    `;
  }

  private injectSharedCss(): void {
    if (this.stylesInjected || !isPlatformBrowser(this.platformId)) return;
    if (document.getElementById('lc-free-map-styles')) {
      this.stylesInjected = true;
      return;
    }

    const style = document.createElement('style');
    style.id = 'lc-free-map-styles';
    style.textContent = `
      @keyframes lcFreeMarkerBounce {
        0%, 100% { transform: translateY(0); }
        30% { transform: translateY(-12px); }
        55% { transform: translateY(-4px); }
        75% { transform: translateY(-8px); }
      }
      .lc-free-marker-bounce {
        animation: lcFreeMarkerBounce 0.8s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .lc-leaflet-div-icon {
        background: transparent !important;
        border: none !important;
      }
      .lc-leaflet-dark-tiles .leaflet-tile-pane {
        filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
      }
      .lc-free-map-popup .maplibregl-popup-content,
      .lc-free-map-popup .leaflet-popup-content-wrapper {
        background: #ffffff !important;
        color: #0f172a !important;
        border-radius: 12px !important;
        padding: 0 !important;
        box-shadow: 0 10px 25px rgba(15, 23, 42, 0.2) !important;
        border: 1px solid rgba(226, 232, 240, 0.9) !important;
        overflow: hidden;
      }
      .lc-free-map-popup .leaflet-popup-content {
        margin: 0 !important;
        width: auto !important;
      }
      .lc-free-map-popup .maplibregl-popup-tip {
        border-top-color: #ffffff !important;
        border-bottom-color: #ffffff !important;
      }
      .lc-free-map-popup .leaflet-popup-tip {
        background: #ffffff !important;
      }
      .dark .lc-free-map-popup .maplibregl-popup-content,
      .dark .lc-free-map-popup .leaflet-popup-content-wrapper,
      [data-theme="dark"] .lc-free-map-popup .maplibregl-popup-content,
      [data-theme="dark"] .lc-free-map-popup .leaflet-popup-content-wrapper {
        background: #1e293b !important;
        color: #f1f5f9 !important;
        border-color: rgba(51, 65, 85, 0.9) !important;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5) !important;
      }
      .dark .lc-free-map-popup .maplibregl-popup-tip,
      [data-theme="dark"] .lc-free-map-popup .maplibregl-popup-tip {
        border-top-color: #1e293b !important;
        border-bottom-color: #1e293b !important;
      }
      .dark .lc-free-map-popup .leaflet-popup-tip,
      [data-theme="dark"] .lc-free-map-popup .leaflet-popup-tip {
        background: #1e293b !important;
      }
      .maplibregl-ctrl-attrib.maplibregl-compact {
        font-size: 10px;
      }
    `;
    document.head.appendChild(style);
    this.stylesInjected = true;
  }
}
