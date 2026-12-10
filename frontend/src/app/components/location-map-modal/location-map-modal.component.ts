import {
  Component, EventEmitter, Output, OnInit, OnDestroy,
  AfterViewInit, Input, ChangeDetectionStrategy, ChangeDetectorRef, NgZone, inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { ThemeService } from '../../services/theme.service';
import { LocationService } from '../../services/location.service';
import { SnackbarService } from '../../services/snackbar.service';
import { GoogleMapsLoaderService } from '../../services/google-maps-loader.service';
import { FreeMapEngineService, FreeMapController, FreeMarkerHandle } from '../../services/free-map-engine.service';
import { GeocodingService } from '../../services/geocoding.service';
import { FreePlacesAutocompleteService, FreeAutocompleteHandle } from '../../services/free-places-autocomplete.service';
import { TooltipDirective } from '../../directives/tooltip.directive';
import { IconComponent } from '../icon/icon.component';
import { getGeoCentroid, INDIAN_GEO_CENTROIDS } from '../../core/constants/legal-resource.constants';

declare var google: any;

@Component({
  selector: 'app-location-map-modal',
  standalone: true,
  imports: [CommonModule, FormsModule, TooltipDirective, IconComponent],
  templateUrl: './location-map-modal.component.html',
  styleUrls: ['./location-map-modal.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LocationMapModalComponent implements OnInit, OnDestroy, AfterViewInit {
  @Input() initialCity = 'New Delhi';
  @Input() initialLat: number | null | undefined = null;
  @Input() initialLng: number | null | undefined = null;
  @Output() locationConfirmed = new EventEmitter<{ address: string; lat: number; lng: number }>();
  @Output() closed = new EventEmitter<void>();

  mapMode: 'map' | 'satellite' = 'map';
  searchQuery = '';
  detectedAddress = '';
  isLoadingAddress = false;
  isDetectingGps = false;
  isMapReady = false;
  accuracyHint: string | null = null;
  private readonly snackbar = inject(SnackbarService);

  // Map state (supports both Google Maps and Free MapLibre/Leaflet fallback)
  private googleMap: any = null;
  private googleMarker: any = null;
  private searchBox: any = null;

  private freeMap: FreeMapController | null = null;
  private freeMarker: FreeMarkerHandle | null = null;
  private freeAutocomplete: FreeAutocompleteHandle | null = null;

  private currentLat = 28.6139;
  private currentLng = 77.2090;
  private hasExactInitialCoords = false;
  private mapThemeUnregister: (() => void) | null = null;
  private fallbackSub: Subscription | null = null;
  private stopMapWatcher: (() => void) | null = null;
  private stopPlacesWatcher: (() => void) | null = null;
  private readyTimeoutId: any = null;
  private geocodeSeq = 0;
  private isDestroyed = false;
  private isSwitchingToFree = false;

  constructor(
    private cdr: ChangeDetectorRef,
    private zone: NgZone,
    private themeService: ThemeService,
    private mapsLoader: GoogleMapsLoaderService,
    private freeMapEngine: FreeMapEngineService,
    private geocoding: GeocodingService,
    private freeAutocompleteService: FreePlacesAutocompleteService,
    private locationService: LocationService
  ) { }

  ngOnInit() {
    const explicitValid =
      typeof this.initialLat === 'number' &&
      typeof this.initialLng === 'number' &&
      Number.isFinite(this.initialLat) &&
      Number.isFinite(this.initialLng) &&
      this.initialLat !== 0 &&
      this.initialLng !== 0;

    const savedCoords = this.locationService.getCoordinates();
    const savedLoc = (this.locationService.getCurrentLocation() || '').trim().toLowerCase();
    const incomingLoc = (this.initialCity || '').trim().toLowerCase();
    const matchesSaved =
      !!savedCoords &&
      Number.isFinite(savedCoords.lat) &&
      Number.isFinite(savedCoords.lng) &&
      savedCoords.lat !== 0 &&
      savedCoords.lng !== 0 &&
      (!incomingLoc || incomingLoc === savedLoc);

    if (explicitValid) {
      const healed = this.locationService.refineDetectedCoordinates(this.initialCity, {
        lat: this.initialLat!,
        lng: this.initialLng!
      });
      this.currentLat = healed.lat;
      this.currentLng = healed.lng;
      this.hasExactInitialCoords = true;
    } else if (matchesSaved && savedCoords) {
      const healed = this.locationService.refineDetectedCoordinates(this.initialCity || savedLoc, savedCoords);
      this.currentLat = healed.lat;
      this.currentLng = healed.lng;
      this.hasExactInitialCoords = true;
    } else {
      [this.currentLat, this.currentLng] = getGeoCentroid(this.initialCity);
      this.hasExactInitialCoords = false;
    }

    if (this.hasExactInitialCoords && this.initialCity) {
      this.detectedAddress = this.initialCity;
    }

    document.body.style.overflow = 'hidden';

    this.fallbackSub = this.mapsLoader.fallbackTriggered$.subscribe(() => {
      if (!this.isDestroyed && !this.freeMap) {
        void this.switchToFreeMap();
      }
    });
  }

  ngAfterViewInit() {
    this.mapsLoader.load().then((ready) => {
      if (this.isDestroyed) return;
      if (ready && this.mapsLoader.canUseGoogle()) {
        this.initGoogleMap();
      } else {
        void this.initFreeMap();
      }
    }).catch(() => {
      if (!this.isDestroyed) {
        void this.initFreeMap();
      }
    });
  }

  ngOnDestroy() {
    this.isDestroyed = true;
    document.body.style.overflow = '';
    if (this.readyTimeoutId) {
      clearTimeout(this.readyTimeoutId);
      this.readyTimeoutId = null;
    }
    this.fallbackSub?.unsubscribe();
    this.stopMapWatcher?.();
    this.stopPlacesWatcher?.();
    this.freeAutocomplete?.destroy();
    this.mapThemeUnregister?.();
    this.cleanupGoogleMap();
    this.freeMarker?.remove();
    this.freeMap?.destroy();
    this.freeMarker = null;
    this.freeMap = null;
  }

  private cleanupGoogleMap(): void {
    if (this.searchBox && (window as any).google?.maps?.event) {
      try {
        google.maps.event.clearInstanceListeners(this.searchBox);
      } catch {
        // Ignore
      }
    }
    this.searchBox = null;
    if (this.googleMarker) {
      try {
        this.googleMarker.setMap(null);
      } catch {
        // Ignore
      }
      this.googleMarker = null;
    }
    if (this.googleMap && (window as any).google?.maps?.event) {
      try {
        google.maps.event.clearInstanceListeners(this.googleMap);
      } catch {
        // Ignore
      }
    }
    this.googleMap = null;
  }

  private async switchToFreeMap(): Promise<void> {
    if (this.isSwitchingToFree || this.isDestroyed || this.freeMap) return;
    this.isSwitchingToFree = true;
    this.stopMapWatcher?.();
    this.stopPlacesWatcher?.();
    this.mapThemeUnregister?.();
    this.cleanupGoogleMap();
    await this.initFreeMap();
    this.isSwitchingToFree = false;
  }

  private initGoogleMap() {
    const mapEl = document.getElementById('location-modal-map');
    if (!mapEl || !this.mapsLoader.canUseGoogle()) {
      void this.initFreeMap();
      return;
    }

    try {
      this.googleMap = new google.maps.Map(mapEl, {
        center: { lat: this.currentLat, lng: this.currentLng },
        zoom: 14,
        disableDefaultUI: true,
        zoomControl: true,
        fullscreenControl: false,
        streetViewControl: false,
        mapTypeControl: false
      });

      this.stopMapWatcher?.();
      this.stopMapWatcher = this.mapsLoader.watchMapContainer(mapEl, () => {
        this.zone.run(() => void this.switchToFreeMap());
      });

      this.mapThemeUnregister?.();
      this.mapThemeUnregister = this.themeService.registerMap(this.googleMap, () => this.mapMode === 'satellite');

      this.googleMarker = new google.maps.Marker({
        position: { lat: this.currentLat, lng: this.currentLng },
        map: this.googleMap,
        draggable: true,
        animation: google.maps.Animation.DROP
      });

      // Sync map and pin to initial location before interactive edits
      if (!this.hasExactInitialCoords && this.initialCity && !this.hasKnownCentroid(this.initialCity)) {
        void this.resolveInitialCustomCity();
      } else if (!this.detectedAddress) {
        void this.reverseGeocode(this.currentLat, this.currentLng);
      }

      if ((window as any).google?.maps?.event) {
        google.maps.event.addListenerOnce(this.googleMap, 'idle', () => {
          if (this.readyTimeoutId) {
            clearTimeout(this.readyTimeoutId);
            this.readyTimeoutId = null;
          }
          this.zone.run(() => {
            this.isMapReady = true;
            this.cdr.markForCheck();
          });
        });
      }
      if (!this.isMapReady) {
        if (this.readyTimeoutId) clearTimeout(this.readyTimeoutId);
        this.readyTimeoutId = setTimeout(() => {
          if (!this.isMapReady && !this.isDestroyed) {
            this.isMapReady = true;
            this.cdr.markForCheck();
          }
        }, 2200);
      }

      this.googleMarker.addListener('dragend', () => {
        this.zone.run(() => {
          this.accuracyHint = null;
          const pos = this.googleMarker.getPosition();
          this.currentLat = pos.lat();
          this.currentLng = pos.lng();
          void this.reverseGeocode(this.currentLat, this.currentLng);
        });
      });

      this.googleMap.addListener('click', (event: any) => {
        this.zone.run(() => {
          this.accuracyHint = null;
          this.currentLat = event.latLng.lat();
          this.currentLng = event.latLng.lng();
          this.googleMarker.setPosition(event.latLng);
          void this.reverseGeocode(this.currentLat, this.currentLng);
        });
      });

      this.attachGoogleSearchAutocomplete();
    } catch {
      void this.switchToFreeMap();
    }
  }

  private attachGoogleSearchAutocomplete(): void {
    const searchInput = document.getElementById('modal-location-search') as HTMLInputElement | null;
    if (!searchInput) return;

    const originalPlaceholder = searchInput.placeholder || 'Search location, sector, city...';

    if (this.mapsLoader.canUseGoogle() && (window as any).google?.maps?.places?.Autocomplete) {
      try {
        this.searchBox = new google.maps.places.Autocomplete(searchInput, {
          componentRestrictions: { country: 'in' }
        });
        this.searchBox.addListener('place_changed', () => {
          this.zone.run(() => {
            const place = this.searchBox?.getPlace?.();
            if (place?.geometry?.location) {
              const lat = place.geometry.location.lat();
              const lng = place.geometry.location.lng();
              this.applyPickedCoordinates(lat, lng, place.formatted_address || place.name || '', true);
            } else if (place?.name) {
              this.searchQuery = place.name;
              void this.searchGeocode();
            }
          });
        });

        this.stopPlacesWatcher?.();
        this.stopPlacesWatcher = this.mapsLoader.watchPlacesInput(searchInput, originalPlaceholder, () => {
          this.cleanupBrokenGoogleAutocomplete(searchInput);
          this.attachFreeSearchAutocomplete(searchInput);
        });
        return;
      } catch {
        // Fall through to free autocomplete
      }
    }

    this.attachFreeSearchAutocomplete(searchInput);
  }

  private cleanupBrokenGoogleAutocomplete(input: HTMLInputElement): void {
    if (this.searchBox && (window as any).google?.maps?.event) {
      try {
        google.maps.event.clearInstanceListeners(this.searchBox);
      } catch {
        // Ignore
      }
    }
    this.searchBox = null;
    input.disabled = false;
    input.readOnly = false;
  }

  private attachFreeSearchAutocomplete(searchInput?: HTMLInputElement | null): void {
    const el = searchInput || (document.getElementById('modal-location-search') as HTMLInputElement | null);
    if (!el || this.isDestroyed) return;

    this.freeAutocomplete?.destroy();
    this.freeAutocomplete = this.freeAutocompleteService.attach(el, {
      bias: () => ({ lat: this.currentLat, lng: this.currentLng }),
      onSelect: (pred) => {
        this.applyPickedCoordinates(pred.lat, pred.lng, pred.displayName, true);
      }
    });
  }

  private async initFreeMap(): Promise<void> {
    const mapEl = document.getElementById('location-modal-map');
    if (!mapEl || this.isDestroyed) return;

    try {
      // Resolve custom initial city BEFORE mounting map so pin never jumps from New Delhi
      if (!this.hasExactInitialCoords && this.initialCity && !this.hasKnownCentroid(this.initialCity)) {
        await this.resolveInitialCustomCity();
        if (this.isDestroyed) return;
      }

      this.freeMap = await this.freeMapEngine.createMap(mapEl, {
        center: [this.currentLat, this.currentLng],
        zoom: 14,
        isDark: this.themeService.isDarkMode(),
        isSatellite: this.mapMode === 'satellite',
        showZoomControl: true
      });

      if (this.isDestroyed) {
        this.freeMap.destroy();
        this.freeMap = null;
        return;
      }

      this.mapThemeUnregister?.();
      this.mapThemeUnregister = this.themeService.registerMap(this.freeMap, () => this.mapMode === 'satellite');

      this.freeMarker = this.freeMap.addMarker({
        lat: this.currentLat,
        lng: this.currentLng,
        draggable: true,
        iconSize: [36, 41],
        iconAnchor: [18, 39],
        html: this.freeMapEngine.buildPinMarkerHtml('#ef4444', 36),
        onDragEnd: (lat, lng) => {
          this.zone.run(() => {
            this.accuracyHint = null;
            this.freeMap?.clearAccuracyCircle?.();
            this.currentLat = lat;
            this.currentLng = lng;
            void this.reverseGeocode(lat, lng);
          });
        }
      });

      this.freeMap.onClick((lat, lng) => {
        this.zone.run(() => {
          this.accuracyHint = null;
          this.freeMap?.clearAccuracyCircle?.();
          this.currentLat = lat;
          this.currentLng = lng;
          this.freeMarker?.setPosition(lat, lng);
          void this.reverseGeocode(lat, lng);
        });
      });

      this.freeMap.onReady(() => {
        if (this.readyTimeoutId) {
          clearTimeout(this.readyTimeoutId);
          this.readyTimeoutId = null;
        }
        this.zone.run(() => {
          this.isMapReady = true;
          this.cdr.markForCheck();
        });
      });

      if (!this.isMapReady) {
        if (this.readyTimeoutId) clearTimeout(this.readyTimeoutId);
        this.readyTimeoutId = setTimeout(() => {
          if (!this.isMapReady && !this.isDestroyed) {
            this.isMapReady = true;
            this.cdr.markForCheck();
          }
        }, 5800);
      }

      if (!this.detectedAddress) {
        void this.reverseGeocode(this.currentLat, this.currentLng);
      }

      this.attachFreeSearchAutocomplete();
      this.cdr.markForCheck();
    } catch (err) {
      console.error('[LocationMapModal] Failed to initialize free map', err);
      this.isMapReady = true;
      this.attachFreeSearchAutocomplete();
      this.cdr.markForCheck();
    }
  }

  private hasKnownCentroid(locationName: string): boolean {
    const clean = (locationName || '')
      .toLowerCase()
      .split(',')[0]
      .replace(/\b(district|city|urban|tehsil|taluk)\b/gi, '')
      .trim();
    return !!clean && !!INDIAN_GEO_CENTROIDS[clean];
  }

  private async resolveInitialCustomCity(): Promise<void> {
    const resolved = await this.geocoding.forwardGeocode(this.initialCity);
    if (this.isDestroyed) return;
    if (resolved) {
      this.hasExactInitialCoords = true;
      this.applyPickedCoordinates(resolved.lat, resolved.lng, resolved.address || this.initialCity, false);
    } else if (!this.detectedAddress) {
      this.detectedAddress = this.initialCity;
    }
    this.cdr.markForCheck();
  }

  private applyPickedCoordinates(lat: number, lng: number, address?: string, updateSearchInput = false): void {
    const refined = this.locationService.refineDetectedCoordinates(address || this.initialCity || '', { lat, lng });
    this.currentLat = refined.lat;
    this.currentLng = refined.lng;
    this.accuracyHint = null;
    this.freeMap?.clearAccuracyCircle?.();

    if (this.freeMap) {
      this.freeMap.panTo(this.currentLat, this.currentLng, 14);
      this.freeMarker?.setPosition(this.currentLat, this.currentLng);
    } else if (this.googleMap) {
      const target = { lat: this.currentLat, lng: this.currentLng };
      this.googleMap.panTo(target);
      this.googleMap.setZoom(14);
      this.googleMarker?.setPosition(target);
    }

    if (address) {
      this.detectedAddress = address;
      if (updateSearchInput) {
        this.searchQuery = address;
      }
      this.isLoadingAddress = false;
      this.cdr.markForCheck();
    } else {
      void this.reverseGeocode(this.currentLat, this.currentLng);
    }
  }

  async reverseGeocode(lat: number, lng: number) {
    const seq = ++this.geocodeSeq;
    this.isLoadingAddress = true;
    this.cdr.markForCheck();

    try {
      const address = await this.geocoding.reverseGeocode(lat, lng);
      if (this.isDestroyed || seq !== this.geocodeSeq) return;
      this.zone.run(() => {
        this.isLoadingAddress = false;
        this.detectedAddress = address || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        this.cdr.markForCheck();
      });
    } catch {
      if (this.isDestroyed || seq !== this.geocodeSeq) return;
      this.zone.run(() => {
        this.isLoadingAddress = false;
        this.detectedAddress = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
        this.cdr.markForCheck();
      });
    }
  }

  clearSearch(event?: Event): void {
    event?.stopPropagation();
    this.searchQuery = '';
    const searchInput = document.getElementById('modal-location-search') as HTMLInputElement | null;
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    this.cdr.markForCheck();
  }

  async searchGeocode() {
    const query = this.searchQuery?.trim();
    if (!query) return;

    const seq = ++this.geocodeSeq;
    this.isLoadingAddress = true;
    this.cdr.markForCheck();

    try {
      const hit = await this.geocoding.forwardGeocode(query);
      if (this.isDestroyed || seq !== this.geocodeSeq) return;
      this.zone.run(() => {
        this.isLoadingAddress = false;
        if (hit) {
          this.applyPickedCoordinates(hit.lat, hit.lng, hit.address);
        } else {
          this.detectedAddress = 'Location not found. Try dragging the pin.';
          this.snackbar.show('Could not locate that query. Try dragging the pin or searching a nearby landmark.', 'warning');
        }
        this.cdr.markForCheck();
      });
    } catch {
      if (this.isDestroyed || seq !== this.geocodeSeq) return;
      this.zone.run(() => {
        this.isLoadingAddress = false;
        this.detectedAddress = 'Location not found. Try dragging the pin.';
        this.snackbar.show('Location search failed. Please try again or place the pin manually.', 'error');
        this.cdr.markForCheck();
      });
    }
  }

  useMyLocation() {
    const seq = ++this.geocodeSeq;
    this.isDetectingGps = true;
    this.accuracyHint = null;
    this.detectedAddress = 'Detecting your location...';
    this.cdr.markForCheck();

    const applyDetectedPosition = async (lat: number, lng: number, accuracy?: number, isIpFallback = false) => {
      const address = await this.geocoding.reverseGeocode(lat, lng);
      if (this.isDestroyed || seq !== this.geocodeSeq) return;

      const refined = this.locationService.refineDetectedCoordinates(address, { lat, lng, accuracy });
      // Keep zoom at neighborhood/street level (14-15) so local landmarks and streets remain visible;
      // never drop to zoom 12 where only cities and highways render.
      const isAccurateGps = !isIpFallback && Number.isFinite(accuracy) && (accuracy as number) <= 800;
      const targetZoom = refined.refined ? 14 : isAccurateGps ? 15 : 14;
      const isCoarse = isIpFallback || (Number.isFinite(accuracy) && (accuracy as number) > 1500 && !refined.refined);

      this.zone.run(() => {
        this.currentLat = refined.lat;
        this.currentLng = refined.lng;
        this.detectedAddress = address || `${refined.lat.toFixed(4)}, ${refined.lng.toFixed(4)}`;

        if (isCoarse) {
          const km = Number.isFinite(accuracy) ? Math.max(1, Math.round((accuracy as number) / 1000)) : null;
          this.accuracyHint = km
            ? `Approximate network location (~${km} km) • Drag pin or search exact street`
            : 'Approximate location • Drag pin or search exact street';
          this.snackbar.show('Showing approximate area location. Drag the pin or search to set your exact street.', 'info');
        } else {
          this.accuracyHint = null;
        }

        if (this.freeMap) {
          this.freeMap.panTo(refined.lat, refined.lng, targetZoom);
          this.freeMarker?.setPosition(refined.lat, refined.lng);
          this.freeMarker?.bounce();
          if (isCoarse) {
            this.freeMap.setAccuracyCircle?.(
              refined.lat,
              refined.lng,
              Math.min(Number.isFinite(accuracy) ? (accuracy as number) : 1500, 3000)
            );
          } else {
            this.freeMap.clearAccuracyCircle?.();
          }
        } else if (this.googleMap) {
          this.googleMap.panTo({ lat: refined.lat, lng: refined.lng });
          this.googleMap.setZoom(targetZoom);
          this.googleMarker?.setPosition({ lat: refined.lat, lng: refined.lng });
        }

        this.isDetectingGps = false;
        this.cdr.markForCheck();
      });
    };

    const handleGeolocationFailure = () => {
      void this.geocoding.locateByIp().then(async (ipLoc) => {
        if (this.isDestroyed || seq !== this.geocodeSeq) return;
        if (ipLoc) {
          await applyDetectedPosition(ipLoc.lat, ipLoc.lng, 3000, true);
          return;
        }
        this.zone.run(() => {
          this.isDetectingGps = false;
          this.detectedAddress = 'Could not get location. Please drag the pin or search above.';
          this.snackbar.show('Location permission unavailable. Drag the map pin or search above.', 'warning');
          this.cdr.markForCheck();
        });
      });
    };

    if (!navigator.geolocation) {
      handleGeolocationFailure();
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void applyDetectedPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      },
      () => {
        handleGeolocationFailure();
      },
      { timeout: 8000, maximumAge: 30000, enableHighAccuracy: true }
    );
  }

  setMapMode(mode: 'map' | 'satellite') {
    this.mapMode = mode;
    const activeMap = this.freeMap || this.googleMap;
    this.themeService.applyMapTheme(activeMap, mode === 'satellite');
    this.cdr.markForCheck();
  }

  recenterMap() {
    if (this.freeMap) {
      this.freeMap.panTo(this.currentLat, this.currentLng, 14);
      this.freeMarker?.bounce();
      return;
    }

    if (this.googleMap && this.mapsLoader.canUseGoogle()) {
      const target = { lat: this.currentLat, lng: this.currentLng };
      this.googleMap.panTo(target);
      this.googleMap.setZoom(14);
      if (this.googleMarker) {
        this.googleMarker.setAnimation(google.maps.Animation.BOUNCE);
        setTimeout(() => {
          this.googleMarker?.setAnimation(null);
        }, 800);
      }
    }
  }

  confirm() {
    if (!this.detectedAddress) return;
    this.locationConfirmed.emit({
      address: this.detectedAddress,
      lat: this.currentLat,
      lng: this.currentLng
    });
  }

  close() {
    this.closed.emit();
  }

  onBackdropClick(event: MouseEvent) {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.close();
    }
  }
}