import crypto from 'crypto';
import { getCache, setCache, deleteCacheKeys } from './statsService';
import { GEO_CENTROIDS } from '../utils/geoUtils';

export type MapProviderMode = 'google' | 'free';
export type MapKeyHealthReason =
  | 'healthy'
  | 'missing_key'
  | 'disabled_by_config'
  | 'billing_disabled'
  | 'auth_failure'
  | 'quota_exceeded'
  | 'probe_error';

export interface MapProviderConfig {
  provider: MapProviderMode;
  googleMapsEnabled: boolean;
  googleMapsApiKey: string | null;
  reason: MapKeyHealthReason;
  styles: {
    light: string;
    dark: string;
  };
  fallbackTiles: {
    light: string[];
    dark: string[];
    osm: string[];
  };
  satellite: {
    imagery: string;
    labels: string;
  };
}

const OPENFREEMAP_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const OPENFREEMAP_PLANET_TILEJSON = 'https://tiles.openfreemap.org/planet';
const OPENFREEMAP_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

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

const HEALTH_OK_TTL_SEC = 60 * 60;       // 1 hour when key verified healthy
const HEALTH_FAIL_TTL_SEC = 3 * 60;      // 3 minutes when billing/auth failed
const STYLE_CACHE_TTL_SEC = 60 * 60;     // 1 hour cached pre-resolved vector styles
const LOCAL_PLACES_TTL_SEC = 7 * 24 * 60 * 60; // 7 days per 0.05° grid cell
const UPSTREAM_TIMEOUT_MS = 4000;
const LOCAL_PLACES_TIMEOUT_MS = 2800;

export interface LocalPlacePoint {
  name: string;
  lat: number;
  lng: number;
  category: 'settlement' | 'transit' | 'civic' | 'landmark';
}

interface CachedKeyHealth {
  healthy: boolean;
  serverGeocodingCapable: boolean;
  reason: MapKeyHealthReason;
  checkedAt: number;
}

const inFlightProbes = new Map<string, Promise<CachedKeyHealth>>();
const inFlightStyles = new Map<string, Promise<{ style: any; etag: string; source: 'openfreemap' | 'osm' }>>();
const inFlightLocalPlaces = new Map<string, Promise<LocalPlacePoint[]>>();
const probedFingerprintsOnBoot = new Set<string>();

export function isPlaceholderGoogleKey(raw: unknown): boolean {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key || key.length < 20) return true;
  const upper = key.toUpperCase();
  return (
    upper.includes('YOUR_') ||
    upper.includes('PLACEHOLDER') ||
    upper.includes('REPLACE') ||
    upper.includes('CHANGE_ME') ||
    key.includes('<')
  );
}

function getKeyFingerprint(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

function getConfiguredKeys(): { enabledFlag: string; browserKey: string; serverKey: string } {
  const enabledFlag = String(process.env.GOOGLE_MAPS_ENABLED ?? '').trim().toLowerCase();
  const rawServer = String(process.env.GOOGLE_MAPS_API_KEY ?? '').trim();
  const rawBrowser = String(process.env.GOOGLE_MAPS_BROWSER_KEY ?? '').trim();

  const validServer = isPlaceholderGoogleKey(rawServer) ? '' : rawServer;
  const validBrowser = isPlaceholderGoogleKey(rawBrowser) ? '' : rawBrowser;

  return {
    enabledFlag,
    browserKey: validBrowser || validServer,
    serverKey: validServer || validBrowser
  };
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string> = {}): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...headers
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeGoogleKeyHealth(apiKey: string, refererHint?: string): Promise<CachedKeyHealth> {
  const fp = getKeyFingerprint(apiKey);
  const cacheKey = `maps:key_health:v2:${fp}`;
  if (!probedFingerprintsOnBoot.has(fp)) {
    probedFingerprintsOnBoot.add(fp);
    await deleteCacheKeys([cacheKey]);
  } else {
    const cached = await getCache(cacheKey);
    if (cached && typeof cached.healthy === 'boolean') {
      return cached as CachedKeyHealth;
    }
  }

  const existing = inFlightProbes.get(fp);
  if (existing) return existing;

  const task = (async (): Promise<CachedKeyHealth> => {
    const probeUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=New+Delhi&key=${encodeURIComponent(apiKey)}`;
    const headers: Record<string, string> = {};
    if (refererHint && /^https?:\/\//i.test(refererHint)) {
      headers['Referer'] = refererHint;
    }

    const data = await fetchJsonWithTimeout(probeUrl, headers);
    if (!data || typeof data.status !== 'string') {
      const transient: CachedKeyHealth = {
        healthy: false,
        serverGeocodingCapable: false,
        reason: 'probe_error',
        checkedAt: Date.now()
      };
      return transient;
    }

    const status = String(data.status).toUpperCase();
    const errMsg = String(data.error_message || '').toLowerCase();

    if (status === 'OK' || status === 'ZERO_RESULTS') {
      const result: CachedKeyHealth = {
        healthy: true,
        serverGeocodingCapable: true,
        reason: 'healthy',
        checkedAt: Date.now()
      };
      await setCache(cacheKey, result, HEALTH_OK_TTL_SEC);
      return result;
    }

    if (status === 'OVER_QUERY_LIMIT') {
      const result: CachedKeyHealth = {
        healthy: false,
        serverGeocodingCapable: false,
        reason: 'quota_exceeded',
        checkedAt: Date.now()
      };
      await setCache(cacheKey, result, HEALTH_FAIL_TTL_SEC);
      return result;
    }

    const isRefererError = errMsg.includes('referer') || errMsg.includes('referrer');
    const isApiRestrictionOnly =
      !errMsg.includes('billing') &&
      !errMsg.includes('invalid') &&
      !errMsg.includes('expired') &&
      (isRefererError || errMsg.includes('not authorized') || errMsg.includes('not activated'));
    const explicitEnabled = String(process.env.GOOGLE_MAPS_ENABLED ?? '').trim().toLowerCase() === 'true';
    const hasDedicatedBrowserKey = !isPlaceholderGoogleKey(process.env.GOOGLE_MAPS_BROWSER_KEY);

    // If the key is HTTP-referrer restricted or scoped to browser Maps JS + Places API only,
    // allow client Google Maps JS while marking server-side REST geocoding unavailable for that key.
    if (status === 'REQUEST_DENIED' && isApiRestrictionOnly && (explicitEnabled || hasDedicatedBrowserKey)) {
      const result: CachedKeyHealth = {
        healthy: true,
        serverGeocodingCapable: false,
        reason: 'healthy',
        checkedAt: Date.now()
      };
      await setCache(cacheKey, result, HEALTH_OK_TTL_SEC);
      return result;
    }

    const reason: MapKeyHealthReason = errMsg.includes('billing') ? 'billing_disabled' : 'auth_failure';
    const failed: CachedKeyHealth = {
      healthy: false,
      serverGeocodingCapable: false,
      reason,
      checkedAt: Date.now()
    };
    await setCache(cacheKey, failed, HEALTH_FAIL_TTL_SEC);
    return failed;
  })().finally(() => {
    inFlightProbes.delete(fp);
  });

  inFlightProbes.set(fp, task);
  return task;
}

/**
 * Resolves the authoritative map provider config for frontend & admin clients.
 */
export async function getAuthoritativeMapConfig(refererHint?: string): Promise<MapProviderConfig> {
  const { enabledFlag, browserKey, serverKey } = getConfiguredKeys();

  const baseFree: Omit<MapProviderConfig, 'provider' | 'googleMapsEnabled' | 'googleMapsApiKey' | 'reason'> = {
    styles: {
      light: '/api/legal/maps/style?theme=light',
      dark: '/api/legal/maps/style?theme=dark'
    },
    fallbackTiles: {
      light: OSM_STANDARD_TILES,
      dark: OSM_STANDARD_TILES,
      osm: OSM_HOT_TILES
    },
    satellite: {
      imagery: ESRI_SATELLITE_TILE,
      labels: ESRI_LABELS_TILE
    }
  };

  if (enabledFlag === 'false') {
    return {
      ...baseFree,
      provider: 'free',
      googleMapsEnabled: false,
      googleMapsApiKey: null,
      reason: 'disabled_by_config'
    };
  }

  if (!browserKey || !serverKey) {
    return {
      ...baseFree,
      provider: 'free',
      googleMapsEnabled: false,
      googleMapsApiKey: null,
      reason: 'missing_key'
    };
  }

  const health = await probeGoogleKeyHealth(serverKey, refererHint);
  if (!health.healthy) {
    return {
      ...baseFree,
      provider: 'free',
      googleMapsEnabled: false,
      googleMapsApiKey: null,
      reason: health.reason
    };
  }

  return {
    ...baseFree,
    provider: 'google',
    googleMapsEnabled: true,
    googleMapsApiKey: browserKey,
    reason: 'healthy'
  };
}

/**
 * Returns the server-side Google Geocoding API key ONLY when verified healthy and capable of REST calls.
 */
export async function getVerifiedServerGoogleKey(): Promise<string | null> {
  const { enabledFlag, serverKey } = getConfiguredKeys();
  if (enabledFlag === 'false' || !serverKey) return null;
  const health = await probeGoogleKeyHealth(serverKey);
  return health.healthy && health.serverGeocodingCapable ? serverKey : null;
}

/**
 * Re-verifies the active Google key when a client reports a runtime failure (prevents spoofed trips).
 */
export async function handleClientFailureReport(refererHint?: string): Promise<MapProviderConfig> {
  const { serverKey } = getConfiguredKeys();
  if (serverKey) {
    const fp = getKeyFingerprint(serverKey);
    await deleteCacheKeys([`maps:key_health:v2:${fp}`]);
  }
  return getAuthoritativeMapConfig(refererHint);
}

/**
 * Normalizes OpenFreeMap Liberty symbol/building/road layers so local places,
 * village link roads, residential streets, and landmarks render clearly in India.
 */
function normalizeVectorLayer(layer: any, isDark: boolean): any {
  const id = String(layer.id || '');
  const out: any = { ...layer };

  if (layer.type === 'symbol') {
    const isShieldOrArrow =
      id.includes('shield') || id.includes('oneway') || id.includes('one_way') || id === 'highway_name_motorway';

    if (layer.layout) {
      const nextLayout: any = { ...layer.layout };
      if (!isShieldOrArrow && nextLayout['text-field']) {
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
    } else if (id === 'road_link') {
      out.minzoom = 11.5;
    } else if (id === 'road_link_casing') {
      out.minzoom = 11.5;
    }
  }

  return out;
}

function enhanceDarkStyle(style: any): any {
  if (!style || !Array.isArray(style.layers)) return style;
  return {
    ...style,
    layers: style.layers.map((rawLayer: any) => {
      const layer = normalizeVectorLayer(rawLayer, true);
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
        paint['fill-color'] = '#132d28';
        paint['fill-opacity'] = 0.72;
        paint['fill-outline-color'] = '#1f4940';
      } else if (id === 'park_outline') {
        paint['line-color'] = '#235248';
      } else if (id === 'landcover_wood' || id === 'landcover_grass') {
        paint['fill-color'] = '#132925';
        paint['fill-opacity'] = 0.52;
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
        paint['fill-color'] = '#2f1e35';
      } else if (id === 'landuse_school') {
        paint['fill-color'] = '#1d2b45';
      } else if (id.startsWith('landuse_')) {
        paint['fill-color'] = '#162238';
        paint['fill-opacity'] = 0.6;
      } else if (id === 'aeroway_fill' || id === 'aeroway-area') {
        paint['fill-color'] = '#1e293b';
        paint['fill-opacity'] = 0.8;
      } else if (id.startsWith('aeroway') && layer.type === 'line') {
        paint['line-color'] = '#3b4e6b';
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
        } else if (id.includes('path') || id.includes('pedestrian')) {
          paint['line-color'] = '#3f5678';
        } else if (id.includes('service')) {
          paint['line-color'] = id.includes('casing') ? '#1e2c44' : '#3b5375';
        } else if (id.includes('minor')) {
          paint['line-color'] = id.includes('casing') ? '#22334d' : '#4a648a';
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
          // Keep highway shield inner text dark for crisp contrast on light shield sprites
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
          paint['text-color'] = '#e2e8f0';
          paint['text-halo-color'] = '#0f172a';
          paint['text-halo-width'] = 1.8;
          paint['icon-opacity'] = 0.95;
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

function enhanceLightStyle(style: any): any {
  if (!style || !Array.isArray(style.layers)) return style;
  return {
    ...style,
    layers: style.layers.map((layer: any) => normalizeVectorLayer(layer, false))
  };
}

function buildOsmRasterStyle(theme: 'light' | 'dark'): any {
  const isDark = theme === 'dark';
  return {
    version: 8,
    glyphs: OPENFREEMAP_GLYPHS,
    sources: {
      basemap: {
        type: 'raster',
        tiles: OSM_STANDARD_TILES,
        tileSize: 256,
        maxzoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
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

/**
 * Fetches, pre-resolves TileJSON inline (eliminating a sequential browser fetch),
 * optimizes POI/street visibility & theme styling, and caches in Redis/memory.
 */
export async function getCuratedVectorStyle(
  theme: 'light' | 'dark'
): Promise<{ style: any; etag: string; source: 'openfreemap' | 'osm' }> {
  const cacheKey = `maps:style:v5:${theme}`;
  const cached = await getCache(cacheKey);
  if (cached?.style && cached?.etag) {
    return cached;
  }

  const existing = inFlightStyles.get(theme);
  if (existing) return existing;

  const task = (async (): Promise<{ style: any; etag: string; source: 'openfreemap' | 'osm' }> => {
    const [rawStyle, tileJson] = await Promise.all([
      fetchJsonWithTimeout(OPENFREEMAP_LIBERTY_STYLE),
      fetchJsonWithTimeout(OPENFREEMAP_PLANET_TILEJSON)
    ]);

    let finalStyle: any;
    let source: 'openfreemap' | 'osm' = 'openfreemap';

    if (rawStyle && rawStyle.version === 8 && rawStyle.sources && Array.isArray(rawStyle.layers)) {
      const cloned = {
        ...rawStyle,
        sources: { ...rawStyle.sources }
      };

      // Inline resolved TileJSON tiles so MapLibre skips the /planet round-trip completely
      if (tileJson && Array.isArray(tileJson.tiles) && tileJson.tiles.length > 0 && cloned.sources.openmaptiles) {
        cloned.sources.openmaptiles = {
          type: 'vector',
          tiles: tileJson.tiles,
          minzoom: typeof tileJson.minzoom === 'number' ? tileJson.minzoom : 0,
          maxzoom: typeof tileJson.maxzoom === 'number' ? tileJson.maxzoom : 14,
          ...(Array.isArray(tileJson.bounds) ? { bounds: tileJson.bounds } : {}),
          ...(tileJson.attribution ? { attribution: tileJson.attribution } : {})
        };
      }

      finalStyle = theme === 'dark' ? enhanceDarkStyle(cloned) : enhanceLightStyle(cloned);
    } else {
      source = 'osm';
      finalStyle = buildOsmRasterStyle(theme);
    }

    const etag = `"lc-map-${theme}-${crypto
      .createHash('sha1')
      .update(JSON.stringify(finalStyle))
      .digest('hex')
      .slice(0, 12)}"`;

    const payload = { style: finalStyle, etag, source };
    await setCache(cacheKey, payload, source === 'openfreemap' ? STYLE_CACHE_TTL_SEC : 300);
    return payload;
  })().finally(() => {
    inFlightStyles.delete(theme);
  });

  inFlightStyles.set(theme, task);
  return task;
}

function normalizeLocalPlaceLabel(rawName: string): string {
  let name = String(rawName || '').trim();
  if (!name) return '';
  if (/^(Q\d+|P\d+)$/.test(name)) return '';
  if (
    /(constituency|vidhan sabha|lok sabha|filling station|fuel station|petrol pump|service station|ceremony|inauguration|oath of office|election|protest|riots|attack|bombing|massacre|treaty|summit|verdict|scandal|conspiracy|history of|census|list of|timeline|\b(19|20)\d{2}\b)/i.test(
      name
    )
  ) {
    return '';
  }

  name = name
    .replace(/^Bank Of Baroda,\s*/i, 'BOB ')
    .replace(/^State Bank of India,\s*/i, 'SBI ')
    .replace(/^Central Bank Of India\s*,?\s*/i, 'CBI ')
    .replace(/^Allahabad Bank\s*,?\s*/i, 'Bank ')
    .replace(/^Indian Overseas Bank,\s*/i, 'IOB ')
    .replace(/^HDFC Bank\s+/i, 'HDFC ')
    .replace(/,\s*(Up branch|Ayodhya branch|branch)$/i, '')
    .replace(/\s+branch$/i, '')
    .replace(/\s+railway station$/i, ' Stn')
    .replace(/,\s*(Uttar Pradesh|Ayodhya|India)$/i, '')
    .trim();

  if (name.length > 34) {
    name = `${name.slice(0, 32).trim()}...`;
  }
  return name;
}

function classifyLocalPlace(rawName: string, classLabel: string): LocalPlacePoint['category'] {
  const lower = `${rawName} ${classLabel}`.toLowerCase();
  if (lower.includes('railway station') || lower.includes('bus station') || lower.includes('airport')) {
    return 'transit';
  }
  if (
    lower.includes('court') ||
    lower.includes('hospital') ||
    lower.includes('police') ||
    lower.includes('bank') ||
    lower.includes('college') ||
    lower.includes('university') ||
    lower.includes('school')
  ) {
    return 'civic';
  }
  if (
    lower.includes('village') ||
    lower.includes('town') ||
    lower.includes('city') ||
    lower.includes('settlement') ||
    lower.includes('hamlet') ||
    lower.includes('suburb') ||
    lower.includes('tehsil')
  ) {
    return 'settlement';
  }
  return 'landmark';
}

async function fetchWithTimeoutLocal(url: string, headers: Record<string, string>): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_PLACES_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queries Wikipedia GeoSearch + Wikidata SPARQL + local Indian centroids to enrich
 * sparse vector tile regions (tier-3 towns, villages, rural corridors) without blocking UI.
 */
export async function getLocalPlacesForCoordinate(lat: number, lng: number): Promise<LocalPlacePoint[]> {
  const latGrid = (Math.round(lat / 0.05) * 0.05).toFixed(2);
  const lngGrid = (Math.round(lng / 0.05) * 0.05).toFixed(2);
  const cacheKey = `maps:local_places:v2:${latGrid}:${lngGrid}`;

  const cached = await getCache(cacheKey);
  if (Array.isArray(cached)) {
    return cached;
  }

  const existing = inFlightLocalPlaces.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<LocalPlacePoint[]> => {
    const centerLat = Number(latGrid);
    const centerLng = Number(lngGrid);
    const ua = 'LegalConnect-GIS/1.0 (+https://legalconnect.co)';

    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${centerLat}|${centerLng}&gsradius=10000&gslimit=40&format=json`;
    const sparql = `SELECT DISTINCT ?placeLabel ?coord ?clsLabel WHERE {
      SERVICE wikibase:around {
        ?place wdt:P625 ?coord .
        bd:serviceParam wikibase:center "Point(${centerLng} ${centerLat})"^^geo:wktLiteral .
        bd:serviceParam wikibase:radius "15" .
      }
      ?place wdt:P31 ?cls .
      FILTER(?cls NOT IN (wd:Q205495, wd:Q13107770, wd:Q111033978))
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 120`;
    const wdUrl = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;

    const [wikiJson, wdJson] = await Promise.all([
      fetchWithTimeoutLocal(wikiUrl, { 'User-Agent': ua, Accept: 'application/json' }),
      fetchWithTimeoutLocal(wdUrl, { 'User-Agent': ua, Accept: 'application/sparql-results+json' })
    ]);

    const dedup = new Map<string, LocalPlacePoint>();
    const addCandidate = (rawName: string, pLat: number, pLng: number, clsLabel: string) => {
      if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return;
      const clean = normalizeLocalPlaceLabel(rawName);
      if (!clean || clean.length < 2) return;
      const key = clean.toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!key || dedup.has(key)) return;
      dedup.set(key, {
        name: clean,
        lat: pLat,
        lng: pLng,
        category: classifyLocalPlace(rawName, clsLabel)
      });
    };

    // 1. Offline known settlements within ~35 km
    for (const [key, coords] of Object.entries(GEO_CENTROIDS)) {
      if (Math.hypot(centerLat - coords.lat, centerLng - coords.lng) <= 0.32) {
        const title = key.replace(/\b\w/g, (c) => c.toUpperCase());
        addCandidate(title, coords.lat, coords.lng, 'settlement');
      }
    }

    // 2. Wikipedia GeoSearch places
    const wikiItems = Array.isArray(wikiJson?.query?.geosearch) ? wikiJson.query.geosearch : [];
    for (const w of wikiItems) {
      addCandidate(w?.title, Number(w?.lat), Number(w?.lon), 'settlement');
    }

    // 3. Wikidata settlements, stations & civic landmarks
    const wdItems = Array.isArray(wdJson?.results?.bindings) ? wdJson.results.bindings : [];
    for (const row of wdItems) {
      const m = /Point\(([-\d.]+)\s+([-\d.]+)\)/.exec(row?.coord?.value || '');
      if (!m) continue;
      addCandidate(row?.placeLabel?.value, Number(m[2]), Number(m[1]), row?.clsLabel?.value || '');
    }

    const result = Array.from(dedup.values()).slice(0, 60);
    await setCache(cacheKey, result, result.length > 0 ? LOCAL_PLACES_TTL_SEC : 300);
    return result;
  })().finally(() => {
    inFlightLocalPlaces.delete(cacheKey);
  });

  inFlightLocalPlaces.set(cacheKey, task);
  return task;
}