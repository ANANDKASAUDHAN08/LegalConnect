import { Injectable, inject } from '@angular/core';
import { AdminGoogleMapsLoaderService } from './admin-google-maps-loader.service';
import { environment } from '../../../environments/environment';
import {
  LocationSearchResult,
  MAJOR_JUDICIAL_HUBS,
  parseAddressToJurisdiction,
  searchLocalJurisdictions
} from '../constants/judicial-hubs.constants';

export interface AdminGeocodedCoordinate {
  lat: number;
  lng: number;
  address: string;
  source: 'google' | 'photon' | 'nominatim' | 'local';
}

export interface AdminReverseGeocodeResult {
  address: string;
  city: string;
  district: string;
  state: string;
  pincode?: string;
  source: 'google' | 'nominatim' | 'photon' | 'local';
}

const INDIA_PHOTON_BBOX = '68.1,6.5,97.4,37.1';
const GEOCODE_TIMEOUT_MS = 4500;
const PROXY_TIMEOUT_MS = 4500;
const PROXY_COOLDOWN_MS = 30_000;

/**
 * Multi-Tier Resilient Geocoding Service for Admin Portal
 *
 * Chain:
 * - Forward / Search: Google Geocode REST (only when key valid & healthy, fails over on REQUEST_DENIED/OVER_QUERY_LIMIT)
 *   -> Photon Komoot (OSM-based, typo-tolerant) -> Nominatim OSM -> Local Indian Judicial Hubs DB
 * - Reverse: Google Geocode REST -> Nominatim Reverse -> Photon Reverse -> Nearest Indian Hub
 */
@Injectable({
  providedIn: 'root'
})
export class AdminGeocodingService {
  private readonly mapsLoader = inject(AdminGoogleMapsLoaderService);
  private proxyCooldownUntil = 0;

  async searchLocations(
    query: string,
    limit = 8,
    signal?: AbortSignal
  ): Promise<LocationSearchResult[]> {
    const cleanQuery = (query || '').trim();
    if (!cleanQuery) return [];

    const localResults = searchLocalJurisdictions(cleanQuery);
    let remoteResults: LocationSearchResult[] = [];

    // Tier 1: Google Geocoding REST if key is present and healthy
    if (!this.mapsLoader.shouldUseFallback()) {
      remoteResults = await this.googleSearchLocations(cleanQuery, signal);
    }

    // Tier 2: Backend Shared Geocoding Cache Proxy (/api/legal/geocode/search)
    if (remoteResults.length === 0 && !signal?.aborted) {
      remoteResults = await this.proxySearchLocations(cleanQuery, limit, signal);
    }

    // Tier 3: Photon Komoot (fast, typo-tolerant free geocoder)
    if (remoteResults.length === 0 && !signal?.aborted) {
      remoteResults = await this.photonSearchLocations(cleanQuery, limit, signal);
    }

    // Tier 4: Nominatim OSM fallback
    if (remoteResults.length === 0 && !signal?.aborted) {
      remoteResults = await this.nominatimSearchLocations(cleanQuery, 5, signal);
    }

    const combined: LocationSearchResult[] = [...localResults];
    for (const rem of remoteResults) {
      const exists = combined.some(
        (c) => Math.abs(c.lat - rem.lat) < 0.001 && Math.abs(c.lng - rem.lng) < 0.001
      );
      if (!exists) {
        combined.push(rem);
      }
    }

    return combined.slice(0, limit);
  }

  async forwardGeocode(query: string): Promise<AdminGeocodedCoordinate | null> {
    const cleanQuery = (query || '').trim();
    if (!cleanQuery) return null;

    if (!this.mapsLoader.shouldUseFallback()) {
      const gHits = await this.googleSearchLocations(cleanQuery);
      if (gHits.length > 0) {
        return {
          lat: gHits[0].lat,
          lng: gHits[0].lng,
          address: gHits[0].address,
          source: 'google'
        };
      }
    }

    const proxyHit = await this.proxyForward(cleanQuery);
    if (proxyHit) return proxyHit;

    const photonHits = await this.photonSearchLocations(cleanQuery, 2);
    if (photonHits.length > 0) {
      return {
        lat: photonHits[0].lat,
        lng: photonHits[0].lng,
        address: photonHits[0].address,
        source: 'photon'
      };
    }

    const nomHits = await this.nominatimSearchLocations(cleanQuery, 2);
    if (nomHits.length > 0) {
      return {
        lat: nomHits[0].lat,
        lng: nomHits[0].lng,
        address: nomHits[0].address,
        source: 'nominatim'
      };
    }

    const localHits = searchLocalJurisdictions(cleanQuery);
    if (localHits.length > 0) {
      return {
        lat: localHits[0].lat,
        lng: localHits[0].lng,
        address: localHits[0].address,
        source: 'local'
      };
    }

    return null;
  }

  async reverseGeocode(lat: number, lng: number): Promise<AdminReverseGeocodeResult> {
    if (!this.mapsLoader.shouldUseFallback()) {
      const gRes = await this.googleReverse(lat, lng);
      if (gRes) return gRes;
    }

    const proxyRes = await this.proxyReverse(lat, lng);
    if (proxyRes) return proxyRes;

    const nomRes = await this.nominatimReverse(lat, lng);
    if (nomRes) return nomRes;

    const photonRes = await this.photonReverse(lat, lng);
    if (photonRes) return photonRes;

    return this.nearestHubFallback(lat, lng);
  }

  private get proxyBaseUrl(): string {
    const nodeUrl = (environment as any).nodeUrl || '/api/legal';
    return `${nodeUrl.replace(/\/$/, '')}/geocode`;
  }

  private async proxySearchLocations(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<LocationSearchResult[]> {
    if (Date.now() < this.proxyCooldownUntil) return [];
    try {
      const params = new URLSearchParams({ q: query, limit: String(limit) });
      const res = await this.fetchWithTimeout(
        `${this.proxyBaseUrl}/search?${params.toString()}`,
        PROXY_TIMEOUT_MS,
        signal
      );
      if (!res.ok) {
        if (!signal?.aborted && (res.status === 404 || res.status >= 500)) {
          this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
        }
        return [];
      }
      const body = await res.json();
      const rows = Array.isArray(body?.data) ? body.data : [];
      return rows
        .filter((item: any) => Number.isFinite(Number(item?.lat)) && Number.isFinite(Number(item?.lng)))
        .map((item: any) => {
          const parsed = parseAddressToJurisdiction(item.displayName || item.primaryText || '');
          return {
            title: item.primaryText || query,
            subtitle: item.displayName || query,
            address: item.displayName || query,
            district: item.district || parsed.district || parsed.state,
            city: item.city || parsed.district || parsed.state,
            state: item.state || parsed.state || '',
            pincode: item.postcode || parsed.pincode,
            lat: Number(item.lat),
            lng: Number(item.lng),
            type: 'geocoded' as const
          };
        });
    } catch {
      if (!signal?.aborted) {
        this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      }
      return [];
    }
  }

  private async proxyForward(query: string): Promise<AdminGeocodedCoordinate | null> {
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
        lat: Number(d.lat),
        lng: Number(d.lng),
        address: d.displayName || d.primaryText || query,
        source: d.source === 'nominatim' ? 'nominatim' : d.source === 'centroid' ? 'local' : d.source === 'google' ? 'google' : 'photon'
      };
    } catch {
      this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      return null;
    }
  }

  private async proxyReverse(lat: number, lng: number): Promise<AdminReverseGeocodeResult | null> {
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
      const d = body?.data;
      if (!d?.address) return null;
      const parsed = parseAddressToJurisdiction(d.address);
      return {
        address: d.address,
        city: d.city || parsed.district || parsed.state || '',
        district: d.district || parsed.district || parsed.state || '',
        state: d.state || parsed.state || '',
        pincode: d.postcode || parsed.pincode,
        source: d.source === 'photon' ? 'photon' : d.source === 'centroid' ? 'local' : d.source === 'google' ? 'google' : 'nominatim'
      };
    } catch {
      this.proxyCooldownUntil = Date.now() + PROXY_COOLDOWN_MS;
      return null;
    }
  }

  private async googleSearchLocations(
    query: string,
    signal?: AbortSignal
  ): Promise<LocationSearchResult[]> {
    const apiKey = this.mapsLoader.getApiKey();
    if (!apiKey) return [];

    try {
      const encoded = encodeURIComponent(`${query}, India`);
      const res = await this.fetchWithTimeout(
        `https://maps.googleapis.com/maps/api/geocode/json?address=${encoded}&key=${encodeURIComponent(apiKey)}`,
        GEOCODE_TIMEOUT_MS,
        signal
      );
      if (!res.ok) return [];
      const data = await res.json();

      if (data?.status === 'REQUEST_DENIED' || data?.status === 'OVER_QUERY_LIMIT') {
        this.mapsLoader.reportRuntimeError('geocoder_denied');
        return [];
      }

      if (data?.status !== 'OK' || !Array.isArray(data?.results)) {
        return [];
      }

      return data.results.slice(0, 4).map((item: any) => {
        const formatted = item.formatted_address || query;
        const parsed = parseAddressToJurisdiction(formatted);
        return {
          title: formatted.split(',')[0] || formatted,
          subtitle: formatted,
          address: formatted,
          district: parsed.district || parsed.state,
          city: parsed.district || parsed.state,
          state: parsed.state,
          pincode: parsed.pincode,
          lat: Number(item.geometry.location.lat),
          lng: Number(item.geometry.location.lng),
          type: 'geocoded' as const
        };
      });
    } catch {
      return [];
    }
  }

  private async googleReverse(lat: number, lng: number): Promise<AdminReverseGeocodeResult | null> {
    const apiKey = this.mapsLoader.getApiKey();
    if (!apiKey) return null;

    try {
      const res = await this.fetchWithTimeout(
        `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${encodeURIComponent(apiKey)}`,
        GEOCODE_TIMEOUT_MS
      );
      if (!res.ok) return null;
      const data = await res.json();

      if (data?.status === 'REQUEST_DENIED' || data?.status === 'OVER_QUERY_LIMIT') {
        this.mapsLoader.reportRuntimeError('geocoder_denied');
        return null;
      }

      const first = data?.results?.[0];
      if (data?.status !== 'OK' || !first?.formatted_address) return null;

      const parsed = parseAddressToJurisdiction(first.formatted_address);
      return {
        address: first.formatted_address,
        city: parsed.district || parsed.state || 'New Delhi',
        district: parsed.district || parsed.state || 'New Delhi',
        state: parsed.state || 'Delhi',
        pincode: parsed.pincode,
        source: 'google'
      };
    } catch {
      return null;
    }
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

  private async photonSearchLocations(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<LocationSearchResult[]> {
    try {
      const fetchLimit = Math.max(limit * 2, 8);
      const params = new URLSearchParams({
        q: query,
        limit: String(fetchLimit),
        lang: 'en',
        bbox: INDIA_PHOTON_BBOX
      });
      const res = await this.fetchWithTimeout(
        `https://photon.komoot.io/api/?${params.toString()}`,
        GEOCODE_TIMEOUT_MS,
        signal
      );
      if (!res.ok) return [];
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features : [];
      const ranked: Array<{ priority: number; item: LocationSearchResult }> = [];

      for (const f of features) {
        const coords = f?.geometry?.coordinates;
        const props = f?.properties || {};
        if (!Array.isArray(coords) || coords.length < 2) continue;

        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        let title = props.name || props.street || props.locality || props.district || props.city || props.state || query;
        const isAdminBoundary =
          props.osm_key === 'boundary' &&
          props.type !== 'state' &&
          props.osm_value !== 'state' &&
          !/\b(district|division|tehsil|taluk)\b/i.test(title);
        if (isAdminBoundary) {
          title = `${title} District`;
        }

        const formattedParts = [
          title,
          props.street && props.street !== title ? props.street : '',
          props.district && props.district !== title ? props.district : '',
          props.city && props.city !== title ? props.city : '',
          props.state || '',
          props.postcode || ''
        ].filter(Boolean);
        const fullAddress = Array.from(new Set(formattedParts)).join(', ');
        const parsed = parseAddressToJurisdiction(fullAddress);

        ranked.push({
          priority: this.getPhotonPriority(props),
          item: {
            title,
            subtitle: fullAddress,
            address: fullAddress,
            district: parsed.district || props.district || props.city || parsed.state,
            city: props.city || parsed.district || parsed.state,
            state: parsed.state || props.state || '',
            pincode: parsed.pincode || props.postcode,
            lat,
            lng,
            type: 'geocoded'
          }
        });
      }

      ranked.sort((a, b) => a.priority - b.priority);
      return ranked.map((r) => r.item).slice(0, limit);
    } catch {
      return [];
    }
  }

  private async nominatimSearchLocations(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<LocationSearchResult[]> {
    try {
      const encoded = encodeURIComponent(`${query}, India`);
      const res = await this.fetchWithTimeout(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encoded}&countrycodes=in&limit=${limit}&addressdetails=1`,
        GEOCODE_TIMEOUT_MS,
        signal
      );
      if (!res.ok) return [];
      const data = await res.json();
      if (!Array.isArray(data)) return [];

      return data
        .filter((item: any) => Number.isFinite(parseFloat(item.lat)) && Number.isFinite(parseFloat(item.lon)))
        .map((item: any) => {
          const parsed = parseAddressToJurisdiction(item.display_name || '');
          const addr = item.address || {};
          const district = parsed.district || addr.state_district || addr.city || addr.town || parsed.state;
          return {
            title: (item.display_name || '').split(',')[0] || query,
            subtitle: item.display_name || query,
            address: item.display_name || query,
            district,
            city: addr.city || addr.town || addr.county || district,
            state: parsed.state || addr.state || '',
            pincode: parsed.pincode || addr.postcode,
            lat: parseFloat(item.lat),
            lng: parseFloat(item.lon),
            type: 'geocoded' as const
          };
        });
    } catch {
      return [];
    }
  }

  private async nominatimReverse(lat: number, lng: number): Promise<AdminReverseGeocodeResult | null> {
    try {
      const res = await this.fetchWithTimeout(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        GEOCODE_TIMEOUT_MS
      );
      if (!res.ok) return null;
      const data = await res.json();
      if (!data?.display_name) return null;

      const parsed = parseAddressToJurisdiction(data.display_name);
      const addr = data.address || {};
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
      const city = addr.city || addr.town || addr.state_district || addr.county || parsed.district || parsed.state || '';
      const state = parsed.state || addr.state || '';
      const shortParts = Array.from(
        new Set([landmark, locality, city, state].filter((p) => typeof p === 'string' && p.trim().length > 0))
      );

      return {
        address: shortParts.slice(0, 3).join(', ') || data.display_name,
        city,
        district: parsed.district || addr.state_district || addr.county || parsed.state || '',
        state,
        pincode: parsed.pincode || addr.postcode,
        source: 'nominatim'
      };
    } catch {
      return null;
    }
  }

  private async photonReverse(lat: number, lng: number): Promise<AdminReverseGeocodeResult | null> {
    try {
      const res = await this.fetchWithTimeout(
        `https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&lang=en`,
        GEOCODE_TIMEOUT_MS
      );
      if (!res.ok) return null;
      const data = await res.json();
      const props = data?.features?.[0]?.properties;
      if (!props) return null;

      const localHead = props.name || props.street || props.locality || props.district || props.county;
      const parts = [localHead, props.city || props.district, props.state, props.postcode]
        .filter(Boolean);
      const address = Array.from(new Set(parts)).join(', ');
      if (!address) return null;

      const parsed = parseAddressToJurisdiction(address);
      return {
        address,
        city: props.city || parsed.district || parsed.state || '',
        district: parsed.district || props.district || parsed.state || '',
        state: parsed.state || props.state || '',
        pincode: parsed.pincode || props.postcode,
        source: 'photon'
      };
    } catch {
      return null;
    }
  }

  private nearestHubFallback(lat: number, lng: number): AdminReverseGeocodeResult {
    let best = MAJOR_JUDICIAL_HUBS[0];
    let minDist = Infinity;

    for (const hub of MAJOR_JUDICIAL_HUBS) {
      const d = Math.hypot(lat - hub.lat, lng - hub.lng);
      if (d < minDist) {
        minDist = d;
        best = hub;
      }
    }

    return {
      address: `${best.city}, ${best.state} [${lat.toFixed(4)}, ${lng.toFixed(4)}]`,
      city: best.city,
      district: best.district,
      state: best.state,
      pincode: best.pincode,
      source: 'local'
    };
  }

  private async fetchWithTimeout(
    url: string,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}