import { Injectable, NgZone, inject } from '@angular/core';
import { INDIAN_GEO_CENTROIDS } from '../core/constants/legal-resource.constants';
import { GoogleMapsLoaderService } from './google-maps-loader.service';
import { environment } from '../../environments/environment';

export interface PlacePrediction {
  displayName: string;
  primaryText: string;
  secondaryText: string;
  lat: number;
  lng: number;
  source: 'google' | 'photon' | 'nominatim' | 'local';
  city?: string;
  state?: string;
  postcode?: string;
}

export interface GeocodedLocation {
  address: string;
  lat: number;
  lng: number;
  source: 'google' | 'photon' | 'nominatim' | 'centroid';
}

const INDIA_PHOTON_BBOX = '68.1,6.5,97.4,37.1';
const GEOCODE_TIMEOUT_MS = 4500;
const PROXY_TIMEOUT_MS = 4500;
const PROXY_COOLDOWN_MS = 30_000;
const CACHE_MAX_SIZE = 200;

/**
 * Multi-Tier Resilient Geocoding & Places Search Service
 *
 * Failover chain:
 * - Reverse Geocode: Google Maps Geocoder (when healthy) -> Nominatim OSM -> Photon Reverse -> Indian Centroids
 * - Forward Geocode: Google Maps Geocoder (when healthy) -> Photon Komoot -> Nominatim OSM -> Indian Centroids
 * - Autocomplete: Local Indian Centroids (0ms) + Photon Komoot (typo-tolerant OSM) -> Nominatim OSM
 */
@Injectable({
  providedIn: 'root'
})
export class GeocodingService {
  private readonly ngZone = inject(NgZone);
  private readonly mapsLoader = inject(GoogleMapsLoaderService);

  private readonly reverseCache = new Map<string, string>();
  private readonly forwardCache = new Map<string, GeocodedLocation>();
  private readonly inFlightReverse = new Map<string, Promise<string>>();
  private proxyCooldownUntil = 0;

  /**
   * Autocomplete predictions powered by instant local index + Photon (Komoot) + Nominatim fallback.
   */
  async autocomplete(
    query: string,
    options: { bias?: { lat: number; lng: number }; limit?: number; signal?: AbortSignal } = {}
  ): Promise<PlacePrediction[]> {
    const cleanQuery = (query || '').trim();
    const limit = options.limit ?? 6;
    if (cleanQuery.length < 2) return [];

    const localMatches = this.searchLocalCentroids(cleanQuery, 3);
    let remoteMatches: PlacePrediction[] = [];

    // Tier 1: Shared Backend Proxy Cache (/api/legal/geocode/search)
    try {
      remoteMatches = await this.searchViaProxy(cleanQuery, limit, options.bias, options.signal);
    } catch {
      if (options.signal?.aborted) return localMatches;
    }

    // Tier 2: Direct Photon Komoot (browser fallback)
    if (remoteMatches.length === 0 && !options.signal?.aborted) {
      try {
        remoteMatches = await this.searchPhoton(cleanQuery, limit, options.bias, options.signal);
      } catch {
        if (options.signal?.aborted) return localMatches;
      }
    }

    // Tier 3: Direct Nominatim OSM fallback
    if (remoteMatches.length === 0 && !options.signal?.aborted) {
      try {
        remoteMatches = await this.searchNominatim(cleanQuery, limit, options.signal);
      } catch {
        // Ignore network errors and rely on local matches
      }
    }

    return this.dedupePredictions([...localMatches, ...remoteMatches]).slice(0, limit);
  }

  /**
   * Forward geocode a freeform address/city/pincode into coordinates + formatted address.
   */
  async forwardGeocode(query: string): Promise<GeocodedLocation | null> {
    const cleanQuery = (query || '').trim();
    if (!cleanQuery) return null;

    const cacheKey = cleanQuery.toLowerCase();
    const cached = this.forwardCache.get(cacheKey);
    if (cached) return cached;

    // Tier 1: Google Geocoder if healthy
    if (this.mapsLoader.canUseGoogle() && (window as any).google?.maps?.Geocoder) {
      const googleRes = await this.googleForwardGeocode(cleanQuery);
      if (googleRes) {
        this.setCache(this.forwardCache, cacheKey, googleRes);
        return googleRes;
      }
    }

    // Tier 2: Backend Shared Geocoding Cache (/api/legal/geocode/forward)
    const proxyRes = await this.forwardViaProxy(cleanQuery);
    if (proxyRes) {
      this.setCache(this.forwardCache, cacheKey, proxyRes);
      return proxyRes;
    }

    // Tier 3: Photon (Komoot) with place prioritization
    try {
      const photonResults = await this.searchPhoton(cleanQuery, 5);
      if (photonResults.length > 0) {
        const hit = photonResults[0];
        const res: GeocodedLocation = {
          address: hit.displayName,
          lat: hit.lat,
          lng: hit.lng,
          source: 'photon'
        };
        this.setCache(this.forwardCache, cacheKey, res);
        return res;
      }
    } catch {
      // Fall through to Nominatim
    }

    // Tier 4: Nominatim OSM
    try {
      const nomResults = await this.searchNominatim(cleanQuery, 1);
      if (nomResults.length > 0) {
        const hit = nomResults[0];
        const res: GeocodedLocation = {
          address: hit.displayName,
          lat: hit.lat,
          lng: hit.lng,
          source: 'nominatim'
        };
        this.setCache(this.forwardCache, cacheKey, res);
        return res;
      }
    } catch {
      // Fall through to Centroid DB
    }

    // Tier 5: Offline Centroid Lookup
    const localHits = this.searchLocalCentroids(cleanQuery, 1);
    if (localHits.length > 0) {
      const hit = localHits[0];
      return {
        address: hit.displayName,
        lat: hit.lat,
        lng: hit.lng,
        source: 'centroid'
      };
    }

    return null;
  }

  /**
   * Reverse geocode coordinates into a clean human-readable Indian locality/city/state address.
   */
  async reverseGeocode(lat: number, lng: number): Promise<string> {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 'New Delhi';

    const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const cached = this.reverseCache.get(cacheKey);
    if (cached) return cached;

    const existingPromise = this.inFlightReverse.get(cacheKey);
    if (existingPromise) return existingPromise;

    const task = (async () => {
      // Tier 1: Google Maps Geocoder (when healthy)
      if (this.mapsLoader.canUseGoogle() && (window as any).google?.maps?.Geocoder) {
        const gAddr = await this.googleReverseGeocode(lat, lng);
        if (gAddr) {
          this.setCache(this.reverseCache, cacheKey, gAddr);
          return gAddr;
        }
      }

      // Tier 2: Backend Shared Reverse Cache (/api/legal/geocode/reverse)
      const proxyAddr = await this.reverseViaProxy(lat, lng);
      if (proxyAddr) {
        this.setCache(this.reverseCache, cacheKey, proxyAddr);
        return proxyAddr;
      }

      // Tier 3: Nominatim Reverse (village-level precision in India)
      const nomAddr = await this.nominatimReverse(lat, lng);
      if (nomAddr) {
        this.setCache(this.reverseCache, cacheKey, nomAddr);
        return nomAddr;
      }

      // Tier 4: Photon Reverse
      const photonAddr = await this.photonReverse(lat, lng);
      if (photonAddr) {
        this.setCache(this.reverseCache, cacheKey, photonAddr);
        return photonAddr;
      }

      // Tier 5: Nearest Indian city/state centroid (100% offline-safe)
      return this.findNearestCity(lat, lng);
    })();

    this.inFlightReverse.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlightReverse.delete(cacheKey);
    }
  }

  private get proxyBaseUrl(): string {
    const base = (environment as any).nodeApiUrl || '';
    return `${base.replace(/\/$/, '')}/api/legal/geocode`;
  }

  private async searchViaProxy(
    query: string,
    limit: number,
    bias?: { lat: number; lng: number },
    externalSignal?: AbortSignal
  ): Promise<PlacePrediction[]> {
    if (Date.now() < this.proxyCooldownUntil) return [];
    try {
      const params = new URLSearchParams({ q: query, limit: String(Math.max(1, limit)) });
      if (bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lng)) {
        params.set('lat', String(bias.lat));
        params.set('lng', String(bias.lng));
      }
      const res = await this.fetchWithTimeout(
        `${this.proxyBaseUrl}/search?${params.toString()}`,
        PROXY_TIMEOUT_MS,
        externalSignal
      );
      if (!res.ok) {
        if (!externalSignal?.aborted && (res.status === 404 || res.status >= 500)) {
          this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
        }
        return [];
      }
      const body = await res.json();
      const rows = Array.isArray(body?.data) ? body.data : [];
      return rows
        .filter((r: any) => Number.isFinite(Number(r?.lat)) && Number.isFinite(Number(r?.lng)))
        .map((r: any): PlacePrediction => ({
          displayName: r.displayName || r.primaryText || query,
          primaryText: r.primaryText || query,
          secondaryText: r.secondaryText || 'India',
          lat: Number(r.lat),
          lng: Number(r.lng),
          source: r.source === 'nominatim' ? 'nominatim' : r.source === 'centroid' ? 'local' : r.source === 'google' ? 'google' : 'photon',
          city: r.city,
          state: r.state,
          postcode: r.postcode
        }));
    } catch {
      if (!externalSignal?.aborted) {
        this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      }
      return [];
    }
  }

  private async forwardViaProxy(query: string): Promise<GeocodedLocation | null> {
    if (Date.now() < this.proxyCooldownUntil) return null;
    try {
      const res = await this.fetchWithTimeout(
        `${this.proxyBaseUrl}/forward?q=${encodeURIComponent(query)}`,
        PROXY_TIMEOUT_MS
      );
      if (!res.ok) {
        if (res.status === 404 || res.status >= 500) this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
        return null;
      }
      const body = await res.json();
      const d = body?.data;
      if (!d || !Number.isFinite(Number(d.lat)) || !Number.isFinite(Number(d.lng))) return null;
      return {
        address: d.displayName || d.primaryText || query,
        lat: Number(d.lat),
        lng: Number(d.lng),
        source: d.source === 'nominatim' ? 'nominatim' : d.source === 'centroid' ? 'centroid' : d.source === 'google' ? 'google' : 'photon'
      };
    } catch {
      this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      return null;
    }
  }

  private async reverseViaProxy(lat: number, lng: number): Promise<string | null> {
    if (Date.now() < this.proxyCooldownUntil) return null;
    try {
      const res = await this.fetchWithTimeout(
        `${this.proxyBaseUrl}/reverse?lat=${lat}&lng=${lng}`,
        PROXY_TIMEOUT_MS
      );
      if (!res.ok) {
        if (res.status === 404 || res.status >= 500) this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
        return null;
      }
      const body = await res.json();
      return body?.data?.shortAddress || body?.data?.address || null;
    } catch {
      this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      return null;
    }
  }

  /**
   * Coarse IP-based city hint from backend GeoIP headers when browser geolocation is blocked/unavailable.
   */
  async locateByIp(): Promise<GeocodedLocation | null> {
    if (Date.now() < this.proxyCooldownUntil) return null;
    try {
      const res = await this.fetchWithTimeout(`${this.proxyBaseUrl}/ip-locate`, 2500);
      if (!res.ok) return null;
      const body = await res.json();
      const d = body?.data;
      if (!d || !Number.isFinite(Number(d.lat)) || !Number.isFinite(Number(d.lng))) return null;
      return {
        address: d.address || 'New Delhi',
        lat: Number(d.lat),
        lng: Number(d.lng),
        source: 'centroid'
      };
    } catch {
      return null;
    }
  }

  findNearestCity(lat: number, lng: number): string {
    let nearestName = 'New Delhi';
    let minDist = Infinity;

    for (const [name, [cLat, cLng]] of Object.entries(INDIAN_GEO_CENTROIDS)) {
      const d = Math.hypot(lat - cLat, lng - cLng);
      if (d < minDist) {
        minDist = d;
        nearestName = name;
      }
    }

    return nearestName.replace(/\b\w/g, (c) => c.toUpperCase());
  }

  private googleForwardGeocode(query: string): Promise<GeocodedLocation | null> {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(null);
        }
      }, GEOCODE_TIMEOUT_MS);

      try {
        const geocoder = new (window as any).google.maps.Geocoder();
        geocoder.geocode(
          { address: query, componentRestrictions: { country: 'IN' } },
          (results: any[], status: string) => {
            this.ngZone.run(() => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              if (status === 'OK' && results?.[0]?.geometry?.location) {
                const loc = results[0].geometry.location;
                resolve({
                  address: results[0].formatted_address || query,
                  lat: loc.lat(),
                  lng: loc.lng(),
                  source: 'google'
                });
              } else {
                if (status === 'REQUEST_DENIED' || status === 'OVER_QUERY_LIMIT') {
                  this.mapsLoader.reportRuntimeError('geocoder_denied');
                }
                resolve(null);
              }
            });
          }
        );
      } catch {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  private googleReverseGeocode(lat: number, lng: number): Promise<string | null> {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(null);
        }
      }, GEOCODE_TIMEOUT_MS);

      try {
        const geocoder = new (window as any).google.maps.Geocoder();
        geocoder.geocode({ location: { lat, lng } }, (results: any[], status: string) => {
          this.ngZone.run(() => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (status === 'OK' && results?.[0]?.formatted_address) {
              resolve(results[0].formatted_address);
            } else {
              if (status === 'REQUEST_DENIED' || status === 'OVER_QUERY_LIMIT') {
                this.mapsLoader.reportRuntimeError('geocoder_denied');
              }
              resolve(null);
            }
          });
        });
      } catch {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  private getPhotonPriority(props: any): number {
    const key = String(props?.osm_key || '').toLowerCase();
    const val = String(props?.osm_value || '').toLowerCase();
    const type = String(props?.type || '').toLowerCase();

    if (key === 'place') {
      if (val === 'city' || val === 'town') return 0;
      if (val === 'suburb' || val === 'neighbourhood' || val === 'locality') return 1;
      if (val === 'village' || val === 'hamlet') return 2;
      return 3;
    }
    if (key === 'boundary' || type === 'county' || val === 'administrative') {
      return 8;
    }
    return 4;
  }

  private async searchPhoton(
    query: string,
    limit: number,
    bias?: { lat: number; lng: number },
    externalSignal?: AbortSignal
  ): Promise<PlacePrediction[]> {
    const fetchLimit = Math.max(limit * 2, 8);
    const params = new URLSearchParams({
      q: query,
      limit: String(fetchLimit),
      lang: 'en',
      bbox: INDIA_PHOTON_BBOX
    });
    if (bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lng)) {
      params.set('lat', String(bias.lat));
      params.set('lon', String(bias.lng));
    }

    const res = await this.fetchWithTimeout(
      `https://photon.komoot.io/api/?${params.toString()}`,
      GEOCODE_TIMEOUT_MS,
      externalSignal
    );
    if (!res.ok) return [];

    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const ranked: Array<{ priority: number; item: PlacePrediction }> = [];

    for (const feature of features) {
      const coords = feature?.geometry?.coordinates;
      const props = feature?.properties || {};
      if (!Array.isArray(coords) || coords.length < 2) continue;

      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      let primary =
        props.name ||
        props.street ||
        props.locality ||
        props.district ||
        props.city ||
        props.state ||
        query;
      const isAdminBoundary =
        props.osm_key === 'boundary' &&
        props.type !== 'state' &&
        props.osm_value !== 'state' &&
        !/\b(district|division|tehsil|taluk)\b/i.test(primary);
      if (isAdminBoundary) {
        primary = `${primary} District`;
      }

      const secondaryParts = [
        props.street && props.street !== primary ? props.street : '',
        props.district && props.district !== primary ? props.district : '',
        props.city && props.city !== primary ? props.city : '',
        props.state && props.state !== primary ? props.state : '',
        props.postcode || ''
      ].filter(Boolean);
      const uniqueSecondary = Array.from(new Set(secondaryParts));
      const secondaryText = uniqueSecondary.join(', ');
      const displayName = secondaryText ? `${primary}, ${secondaryText}` : primary;

      ranked.push({
        priority: this.getPhotonPriority(props),
        item: {
          displayName,
          primaryText: primary,
          secondaryText: secondaryText || 'India',
          lat,
          lng,
          source: 'photon',
          city: props.city || props.district || primary,
          state: props.state,
          postcode: props.postcode
        }
      });
    }

    ranked.sort((a, b) => a.priority - b.priority);
    return ranked.map((r) => r.item).slice(0, Math.max(1, limit));
  }

  private async searchNominatim(
    query: string,
    limit: number,
    externalSignal?: AbortSignal
  ): Promise<PlacePrediction[]> {
    const params = new URLSearchParams({
      format: 'json',
      q: query,
      countrycodes: 'in',
      limit: String(Math.max(1, limit)),
      addressdetails: '1'
    });

    const res = await this.fetchWithTimeout(
      `https://nominatim.openstreetmap.org/search?${params.toString()}`,
      GEOCODE_TIMEOUT_MS,
      externalSignal
    );
    if (!res.ok) return [];

    const items = await res.json();
    if (!Array.isArray(items)) return [];

    const ranked = items
      .map((item: any): { priority: number; pred: PlacePrediction } | null => {
        const lat = parseFloat(item.lat);
        const lng = parseFloat(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

        const addr = item.address || {};
        const fullName: string = item.display_name || '';
        const parts = fullName.split(',').map((p: string) => p.trim()).filter(Boolean);
        const primaryText = parts[0] || addr.city || addr.town || addr.village || query;
        const secondaryText = parts.slice(1, 4).join(', ') || addr.state || 'India';
        const isBoundary = String(item.class || '').toLowerCase() === 'boundary' || String(item.type || '').toLowerCase() === 'administrative';
        const priority = isBoundary ? 8 : String(item.class || '').toLowerCase() === 'place' ? 0 : 4;

        return {
          priority,
          pred: {
            displayName: fullName || `${primaryText}, ${secondaryText}`,
            primaryText,
            secondaryText,
            lat,
            lng,
            source: 'nominatim',
            city: addr.city || addr.town || addr.state_district,
            state: addr.state,
            postcode: addr.postcode
          }
        };
      })
      .filter((x): x is { priority: number; pred: PlacePrediction } => x !== null);

    ranked.sort((a, b) => a.priority - b.priority);
    return ranked.map((r) => r.pred);
  }

  private async nominatimReverse(lat: number, lng: number): Promise<string | null> {
    try {
      const res = await this.fetchWithTimeout(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        GEOCODE_TIMEOUT_MS
      );
      if (!res.ok) return null;
      const data = await res.json();
      const addr = data?.address || {};
      const landmark =
        addr.amenity || addr.building || addr.tourism || addr.historic || addr.leisure || addr.shop || '';
      const locality =
        addr.neighbourhood ||
        addr.suburb ||
        addr.quarter ||
        addr.residential ||
        addr.road ||
        addr.hamlet ||
        addr.village ||
        addr.isolated_dwelling ||
        addr.locality ||
        addr.town ||
        addr.county ||
        '';
      const city = addr.city || addr.town || addr.state_district || addr.county || '';
      const state = addr.state || '';
      const parts = Array.from(
        new Set([landmark, locality, city, state].filter((p) => typeof p === 'string' && p.trim().length > 0))
      );
      if (parts.length > 0) return parts.slice(0, 3).join(', ');
      if (data?.display_name) return data.display_name;
    } catch {
      // Fall through to Photon
    }
    return null;
  }

  private async photonReverse(lat: number, lng: number): Promise<string | null> {
    try {
      const res = await this.fetchWithTimeout(
        `https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&lang=en`,
        GEOCODE_TIMEOUT_MS
      );
      if (!res.ok) return null;
      const data = await res.json();
      const props = data?.features?.[0]?.properties;
      if (!props) return null;
      const parts = [
        props.name || props.street || props.locality || props.district || props.county,
        props.district || props.city,
        props.state
      ].filter(Boolean);
      const unique = Array.from(new Set(parts));
      return unique.length > 0 ? unique.join(', ') : null;
    } catch {
      return null;
    }
  }

  private searchLocalCentroids(query: string, maxResults: number): PlacePrediction[] {
    const q = query.toLowerCase().trim();
    const startsWithHits: PlacePrediction[] = [];
    const containsHits: PlacePrediction[] = [];

    for (const [key, [lat, lng]] of Object.entries(INDIAN_GEO_CENTROIDS)) {
      if (key.startsWith(q) || key.includes(q)) {
        const title = key.replace(/\b\w/g, (c) => c.toUpperCase());
        const item: PlacePrediction = {
          displayName: `${title}, India`,
          primaryText: title,
          secondaryText: 'India',
          lat,
          lng,
          source: 'local',
          city: title
        };
        if (key.startsWith(q)) {
          startsWithHits.push(item);
        } else {
          containsHits.push(item);
        }
      }
    }

    return [...startsWithHits, ...containsHits].slice(0, maxResults);
  }

  private dedupePredictions(items: PlacePrediction[]): PlacePrediction[] {
    const result: PlacePrediction[] = [];
    for (const item of items) {
      const exists = result.some(
        (existing) =>
          (existing.primaryText.toLowerCase() === item.primaryText.toLowerCase() &&
            Math.hypot(existing.lat - item.lat, existing.lng - item.lng) < 0.08) ||
          Math.hypot(existing.lat - item.lat, existing.lng - item.lng) < 0.002
      );
      if (!exists) {
        result.push(item);
      }
    }
    return result;
  }

  private async fetchWithTimeout(
    url: string,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      return await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private setCache<T>(cache: Map<string, T>, key: string, value: T): void {
    if (cache.size >= CACHE_MAX_SIZE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, value);
  }
}