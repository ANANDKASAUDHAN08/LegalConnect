import { Injectable, NgZone, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { INDIAN_GEO_CENTROIDS, getGeoCentroid } from '../core/constants/legal-resource.constants';
import { GeocodingService, GeocodedLocation } from './geocoding.service';

@Injectable({
  providedIn: 'root'
})
export class LocationService {
  private readonly geocoding = inject(GeocodingService);
  private activeLocationSubject = new BehaviorSubject<string>(this.getStoredLocation() || 'New Delhi');
  activeLocation$ = this.activeLocationSubject.asObservable();

  private isEstimatedSubject = new BehaviorSubject<boolean>(this.getStoredEstimatedState());
  isEstimated$ = this.isEstimatedSubject.asObservable();

  private coordinatesSubject = new BehaviorSubject<{ lat: number; lng: number } | null>(this.getStoredCoordinates());
  coordinates$ = this.coordinatesSubject.asObservable();

  constructor(private ngZone: NgZone) { }

  getCurrentLocation(): string {
    return this.activeLocationSubject.value;
  }

  isLocationEstimated(): boolean {
    return this.isEstimatedSubject.value;
  }

  getCoordinates(): { lat: number; lng: number } | null {
    return this.coordinatesSubject.value;
  }

  cleanAddress(address: string): string {
    if (!address) return '';
    const trimmed = address.trim();
    if (!trimmed.includes(',')) {
      return trimmed;
    }

    const parts = trimmed.split(',').map(p => p.trim()).filter(Boolean);

    // Remove "India" if it is the last element
    if (parts.length > 1 && parts[parts.length - 1].toLowerCase() === 'india') {
      parts.pop();
    }

    if (parts.length === 1) {
      return parts[0].replace(/\b\d{5,}\b/g, '').trim();
    }

    const states = [
      'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh',
      'goa', 'gujarat', 'haryana', 'himachal pradesh', 'jharkhand', 'karnataka',
      'kerala', 'madhya pradesh', 'maharashtra', 'manipur', 'meghalaya', 'mizoram',
      'nagaland', 'odisha', 'punjab', 'rajasthan', 'sikkim', 'tamil nadu',
      'telangana', 'tripura', 'uttar pradesh', 'uttarakhand', 'west bengal',
      'delhi', 'jammu and kashmir', 'ladakh', 'puducherry', 'chandigarh',
      'dadra and nagar haveli', 'daman and diu', 'lakshadweep', 'andaman and nicobar'
    ];

    let lastPart = parts[parts.length - 1].toLowerCase();
    lastPart = lastPart.replace(/\b\d{5,}\b/g, '').trim();

    // If the last part is a known state, return "City, State"
    if (states.some(state => lastPart.includes(state)) && parts.length > 1) {
      const city = parts[parts.length - 2].replace(/\b\d{5,}\b/g, '').trim();
      const stateName = parts[parts.length - 1].replace(/\b\d{5,}\b/g, '').trim();
      return `${city}, ${stateName}`;
    }

    return parts[parts.length - 1].replace(/\b\d{5,}\b/g, '').trim();
  }

  private findCentroidMatch(location: string): { lat: number; lng: number } | null {
    const cleaned = this.cleanAddress(location || '')
      .split(',')[0]
      .replace(/\b(district|city|urban|tehsil|taluk)\b/gi, '')
      .trim()
      .toLowerCase();
    if (!cleaned) return null;
    const hit = INDIAN_GEO_CENTROIDS[cleaned];
    return hit ? { lat: hit[0], lng: hit[1] } : null;
  }

  /**
   * Adjusts coarse ISP/desktop geolocation or known bare district-polygon midpoints
   * (such as Ayodhya District's unmapped NH330A farmland centroid) onto the resolved
   * urban center when accuracy is coarse or the coordinate sits on the rural void.
   */
  refineDetectedCoordinates(
    address: string,
    coords: { lat: number; lng: number; accuracy?: number }
  ): { lat: number; lng: number; refined: boolean } {
    const lower = (address || '').toLowerCase();
    const isCoarseAccuracy = !Number.isFinite(coords.accuracy) || (coords.accuracy as number) >= 2500;
    const distFromAyodhyaPolygonCentroid = Math.hypot(coords.lat - 26.6382763, coords.lng - 82.0585034);
    const isRuralAyodhyaDistrictVoid =
      lower.includes('ayodhya') &&
      ((distFromAyodhyaPolygonCentroid < 0.035 && !lower.includes('bikapur') && !lower.includes('milkipur')) ||
        (isCoarseAccuracy && distFromAyodhyaPolygonCentroid < 0.008));

    if (isRuralAyodhyaDistrictVoid) {
      return { lat: 26.7990707, lng: 82.2052321, refined: true };
    }

    if (isCoarseAccuracy) {
      const cityCenter = this.findCentroidMatch(address);
      if (cityCenter) {
        const distDeg = Math.hypot(coords.lat - cityCenter.lat, coords.lng - cityCenter.lng);
        // Snap within ~35 km coarse ISP accuracy radius to city center
        if (distDeg > 0.015 && distDeg <= 0.35) {
          return { lat: cityCenter.lat, lng: cityCenter.lng, refined: true };
        }
      }
    }

    return { lat: coords.lat, lng: coords.lng, refined: false };
  }

  private resolveHealedCoordinates(
    location: string,
    coords?: { lat: number; lng: number; accuracy?: number } | null
  ): { lat: number; lng: number } | null {
    if (!coords) return null;
    const refined = this.refineDetectedCoordinates(location, coords);
    return { lat: refined.lat, lng: refined.lng };
  }

  setLocation(
    location: string,
    isEstimated: boolean = false,
    coordinates?: { lat: number; lng: number; accuracy?: number } | null
  ) {
    if (!location || !location.trim()) return;
    const trimmedLoc = location.trim();
    const coords = this.resolveHealedCoordinates(trimmedLoc, coordinates);

    if (typeof window !== 'undefined') {
      localStorage.setItem('user_location', trimmedLoc);
      localStorage.setItem('user_location_estimated', isEstimated ? 'true' : 'false');
      if (coords) {
        localStorage.setItem('user_location_lat', String(coords.lat));
        localStorage.setItem('user_location_lng', String(coords.lng));
      } else {
        localStorage.removeItem('user_location_lat');
        localStorage.removeItem('user_location_lng');
      }
    }
    this.activeLocationSubject.next(trimmedLoc);
    this.isEstimatedSubject.next(isEstimated);
    this.coordinatesSubject.next(coords || null);
  }

  // ── GPS Detection (wraps navigator.geolocation as a clean Promise) ──

  detectGpsPosition(): Promise<{ lat: number; lng: number; accuracy?: number }> {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Geolocation not supported by your browser'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy
          });
        },
        (err) => {
          reject(new Error(err.message || 'Location access denied or unavailable'));
        },
        { timeout: 10000, enableHighAccuracy: true }
      );
    });
  }

  // ── Tiered Reverse & Forward Geocoding (Google when healthy → Photon / Nominatim → Centroid Fallback) ──

  reverseGeocode(lat: number, lng: number): Promise<string> {
    return this.geocoding.reverseGeocode(lat, lng);
  }

  forwardGeocode(query: string): Promise<GeocodedLocation | null> {
    return this.geocoding.forwardGeocode(query);
  }

  /** Comprehensive Indian city & state centroids */
  readonly centroids = INDIAN_GEO_CENTROIDS;

  /** Find the nearest city/state name for given coordinates */
  findNearestCity(lat: number, lng: number): string {
    return this.geocoding.findNearestCity(lat, lng);
  }

  /** Get coordinates for a given city or state name */
  getCentroid(locationKey?: string): [number, number] {
    return getGeoCentroid(locationKey);
  }

  // ── Private Storage Helpers ──

  private getStoredLocation(): string | null {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('user_location');
    }
    return null;
  }

  private getStoredEstimatedState(): boolean {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('user_location_estimated');
      if (this.getStoredLocation() && stored === null) {
        return false;
      }
      return stored !== 'false';
    }
    return true;
  }

  private getStoredCoordinates(): { lat: number; lng: number } | null {
    if (typeof window !== 'undefined') {
      const lat = localStorage.getItem('user_location_lat');
      const lng = localStorage.getItem('user_location_lng');
      if (lat && lng) {
        const raw = { lat: Number(lat), lng: Number(lng) };
        const storedLoc = localStorage.getItem('user_location') || '';
        const healed = this.resolveHealedCoordinates(storedLoc, raw);
        if (healed && (healed.lat !== raw.lat || healed.lng !== raw.lng)) {
          localStorage.setItem('user_location_lat', String(healed.lat));
          localStorage.setItem('user_location_lng', String(healed.lng));
        }
        return healed;
      }
    }
    return null;
  }

  // List of Union Territories in India (including merged/variant names for DB matching)
  readonly unionTerritories = [
    'Andaman & Nicobar Islands',
    'Andaman & Nicobar',
    'Chandigarh',
    'Dadra & Nagar Haveli',
    'Daman & Diu',
    'Dadra & Nagar Haveli and Daman & Diu',
    'Delhi',
    'Jammu & Kashmir',
    'Ladakh',
    'Lakshadweep',
    'Puducherry'
  ];

  isUnionTerritory(utName: string): boolean {
    if (!utName) return false;
    const name = utName.trim().toLowerCase();
    return this.unionTerritories.some(ut => ut.toLowerCase() === name);
  }

  isState(stateName: string): boolean {
    if (!stateName) return false;
    return !this.isUnionTerritory(stateName);
  }
}