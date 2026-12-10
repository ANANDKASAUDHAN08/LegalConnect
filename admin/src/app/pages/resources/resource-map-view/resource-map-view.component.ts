import {
  Component,
  Input,
  Output,
  EventEmitter,
  AfterViewInit,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  ElementRef,
  ViewChild,
  DestroyRef,
  inject,
  effect
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LegalResourceItem } from '../../legal-content/legal-content.models';
import { INDIAN_STATES } from '../../../core/constants/geo.constants';
import { AdminApiService } from '../../../core/admin-api.service';
import { AdminGoogleMapsLoaderService } from '../../../core/services/admin-google-maps-loader.service';
import {
  AdminFreeMapEngineService,
  AdminFreeMapController,
  AdminFreeMarkerHandle
} from '../../../core/services/admin-free-map-engine.service';
import { AdminThemeService } from '../../../core/services/admin-theme.service';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';

declare var google: any;

interface MapPoint {
  id: string;
  name: string;
  type: string;
  address?: string;
  state?: string;
  district?: string;
  city?: string;
  contactNumber?: string | string[];
  status?: string;
  coordinates: { lat: number; lng: number };
}

@Component({
  selector: 'admin-resource-map-view',
  standalone: true,
  imports: [CommonModule, TooltipDirective],
  templateUrl: './resource-map-view.component.html',
  styleUrls: ['./resource-map-view.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResourceMapViewComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() resources: LegalResourceItem[] = [];
  @Input() loading = false;
  @Output() inspectResource = new EventEmitter<LegalResourceItem>();

  @ViewChild('mapContainer', { static: false }) mapContainer!: ElementRef<HTMLDivElement>;

  map: any = null;
  markers: any[] = [];
  infoWindow: any = null;
  freeMap: AdminFreeMapController | null = null;
  freeMarkers: AdminFreeMarkerHandle[] = [];
  isUsingFreeMap = false;
  private stopWatchingContainer?: () => void;
  private destroyed = false;

  private readonly destroyRef = inject(DestroyRef);
  private readonly mapsLoader = inject(AdminGoogleMapsLoaderService);
  private readonly freeMapEngine = inject(AdminFreeMapEngineService);
  private readonly adminTheme = inject(AdminThemeService);

  selectedFilterType: 'ALL' | 'Court' | 'LegalAid' | 'PoliceStation' | 'GovernmentOffice' = 'ALL';
  isMapReady = false;

  // Coverage telemetry
  stateCounts: Record<string, number> = {};
  gapStates: string[] = [];
  wellCoveredStates: string[] = [];
  totalMappedCount = 0;
  isGeoJsonLoading = false;
  allMapPoints: MapPoint[] = [];

  // Dark Mode Map Styles
  private darkMapStyles = [
    { elementType: 'geometry', stylers: [{ color: '#0f172a' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#0f172a' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#94a3b8' }] },
    {
      featureType: 'administrative.locality',
      elementType: 'labels.text.fill',
      stylers: [{ color: '#cbd5e1' }]
    },
    {
      featureType: 'poi',
      elementType: 'labels.text.fill',
      stylers: [{ color: '#64748b' }]
    },
    {
      featureType: 'poi.park',
      elementType: 'geometry',
      stylers: [{ color: '#1e293b' }]
    },
    {
      featureType: 'road',
      elementType: 'geometry',
      stylers: [{ color: '#334155' }]
    },
    {
      featureType: 'road',
      elementType: 'geometry.stroke',
      stylers: [{ color: '#1e293b' }]
    },
    {
      featureType: 'road',
      elementType: 'labels.text.fill',
      stylers: [{ color: '#94a3b8' }]
    },
    {
      featureType: 'road.highway',
      elementType: 'geometry',
      stylers: [{ color: '#475569' }]
    },
    {
      featureType: 'transit',
      elementType: 'geometry',
      stylers: [{ color: '#1e293b' }]
    },
    {
      featureType: 'water',
      elementType: 'geometry',
      stylers: [{ color: '#0284c7' }, { lightness: -50 }]
    },
    {
      featureType: 'water',
      elementType: 'labels.text.fill',
      stylers: [{ color: '#0284c7' }]
    }
  ];

  constructor(
    private api: AdminApiService,
    private cdr: ChangeDetectorRef
  ) {
    effect(() => {
      const isDark = this.adminTheme.currentTheme() === 'dark';
      if (this.freeMap) {
        this.freeMap.setTheme(isDark, false);
      } else if (this.map && typeof this.map.setOptions === 'function') {
        this.map.setOptions({ styles: isDark ? this.darkMapStyles : [] });
      }
    });
  }

  ngAfterViewInit(): void {
    this.registerGlobalInspectCallback();
    this.mapsLoader.fallbackTriggered$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (!this.isUsingFreeMap && !this.destroyed) {
          void this.initFreeMap();
        }
      });

    void this.initMap();
    this.loadNationwideGeoJson();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['resources']) {
      if (this.allMapPoints.length === 0) {
        this.syncFromInputResources();
      }
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopWatchingContainer?.();
    this.stopWatchingContainer = undefined;
    this.clearMarkers();
    if (this.infoWindow) {
      this.infoWindow.close();
    }
    if (this.freeMap) {
      this.freeMap.destroy();
      this.freeMap = null;
    }
    if (this.map && (window as any).google?.maps?.event) {
      try {
        google.maps.event.clearInstanceListeners(this.map);
      } catch {
        // Ignore
      }
    }
    this.map = null;
  }

  private loadNationwideGeoJson(): void {
    this.isGeoJsonLoading = true;
    this.cdr.markForCheck();

    this.api.getResourceGeoJson().subscribe({
      next: (res: any) => {
        this.isGeoJsonLoading = false;
        if (res?.features && Array.isArray(res.features)) {
          this.allMapPoints = res.features.map((f: any) => ({
            id: f.properties?.id || f.id,
            name: f.properties?.name || 'Institution',
            type: f.properties?.type || 'Court',
            address: f.properties?.address,
            state: f.properties?.state || '',
            district: f.properties?.district,
            city: f.properties?.city,
            contactNumber: f.properties?.contactNumber,
            status: f.properties?.status || (f.properties?.isVerified ? 'approved' : 'pending'),
            coordinates: {
              lng: f.geometry?.coordinates[0],
              lat: f.geometry?.coordinates[1]
            }
          }));
          this.calculateCoverageGaps();
          if (this.map || this.freeMap) {
            this.renderMarkers();
          }
        } else {
          this.syncFromInputResources();
        }
        this.cdr.markForCheck();
      },
      error: () => {
        this.isGeoJsonLoading = false;
        this.syncFromInputResources();
        this.cdr.markForCheck();
      }
    });
  }

  private syncFromInputResources(): void {
    this.allMapPoints = this.resources
      .filter(r => r.coordinates?.lat && r.coordinates?.lng)
      .map(r => ({
        id: r._id || r.id || '',
        name: r.name,
        type: r.type,
        address: r.address,
        state: r.state,
        district: r.district,
        city: r.city,
        contactNumber: r.contactNumber,
        status: r.status,
        coordinates: { lat: r.coordinates!.lat, lng: r.coordinates!.lng }
      }));
    this.calculateCoverageGaps();
    if (this.map || this.freeMap) {
      this.renderMarkers();
    }
  }

  private registerGlobalInspectCallback(): void {
    (window as any)._adminInspectResourceById = (id: string) => {
      const found = this.resources.find(r => (r._id || r.id) === id) ||
        this.allMapPoints.find(p => p.id === id);
      if (found) {
        this.inspectResource.emit(found as any);
      }
    };
  }

  private async initMap(): Promise<void> {
    if (!this.mapContainer || this.destroyed) return;

    const googleReady = await this.mapsLoader.load();
    if (this.destroyed) return;

    if (!googleReady || !this.mapsLoader.canUseGoogle() || typeof google === 'undefined' || !google.maps) {
      await this.initFreeMap();
      return;
    }

    const defaultCenter = { lat: 22.5937, lng: 78.9629 }; // India Center
    const isDark = this.adminTheme.currentTheme() === 'dark';

    try {
      this.isUsingFreeMap = false;
      this.map = new google.maps.Map(this.mapContainer.nativeElement, {
        center: defaultCenter,
        zoom: 5,
        styles: isDark ? this.darkMapStyles : [],
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true,
        zoomControl: true,
        zoomControlOptions: {
          position: google.maps.ControlPosition.RIGHT_BOTTOM
        }
      });

      this.infoWindow = new google.maps.InfoWindow();
      google.maps.event.addListenerOnce(this.map, 'idle', () => {
        if (!this.destroyed) {
          this.isMapReady = true;
          this.cdr.markForCheck();
        }
      });
      this.stopWatchingContainer = this.mapsLoader.watchMapContainer(this.mapContainer.nativeElement, () => {
        if (!this.isUsingFreeMap && !this.destroyed) {
          void this.initFreeMap();
        }
      });

      this.renderMarkers();
    } catch {
      this.mapsLoader.reportRuntimeError('runtime_error');
      await this.initFreeMap();
    }
  }

  private async initFreeMap(): Promise<void> {
    if (!this.mapContainer?.nativeElement || this.destroyed) return;

    this.stopWatchingContainer?.();
    this.stopWatchingContainer = undefined;
    this.clearMarkers();
    if (this.infoWindow) {
      try {
        this.infoWindow.close();
      } catch {
        // Ignore
      }
      this.infoWindow = null;
    }
    this.map = null;

    if (this.freeMap) {
      this.freeMap.destroy();
      this.freeMap = null;
    }

    this.isUsingFreeMap = true;
    const isDark = this.adminTheme.currentTheme() === 'dark';

    try {
      const controller = await this.freeMapEngine.createMap(this.mapContainer.nativeElement, {
        center: [22.5937, 78.9629],
        zoom: 5,
        isDark,
        isSatellite: false,
        showZoomControl: true
      });

      if (this.destroyed) {
        controller.destroy();
        return;
      }

      this.freeMap = controller;
      controller.onReady(() => {
        if (!this.destroyed) {
          this.isMapReady = true;
          this.cdr.markForCheck();
        }
      });
      // Unblock skeleton immediately once fallback controller is mounted
      this.isMapReady = true;
      this.renderMarkers();
      this.cdr.markForCheck();
    } catch (err) {
      this.isMapReady = true;
      this.cdr.markForCheck();
      console.warn('[ResourceMapView] Failed to initialize free map engine:', err);
    }
  }

  setFilterType(type: 'ALL' | 'Court' | 'LegalAid' | 'PoliceStation' | 'GovernmentOffice'): void {
    this.selectedFilterType = type;
    this.renderMarkers();
    this.cdr.markForCheck();
  }

  private clearMarkers(): void {
    this.markers.forEach(m => m.setMap(null));
    this.markers = [];
    this.freeMarkers.forEach(m => m.remove());
    this.freeMarkers = [];
    this.freeMap?.clearClusteredPoints();
  }

  private getFilteredValidPoints(): MapPoint[] {
    const source: MapPoint[] = this.allMapPoints.length > 0 ? this.allMapPoints : this.resources.map(r => ({
      id: r._id || r.id || '',
      name: r.name,
      type: r.type,
      address: r.address,
      state: r.state,
      district: r.district,
      city: r.city,
      contactNumber: r.contactNumber,
      status: r.status,
      coordinates: r.coordinates || { lat: 0, lng: 0 }
    }));

    return source.filter(r => {
      if (this.selectedFilterType !== 'ALL' && r.type !== this.selectedFilterType) {
        return false;
      }
      return (
        !!r.coordinates &&
        typeof r.coordinates.lat === 'number' &&
        typeof r.coordinates.lng === 'number' &&
        Number.isFinite(r.coordinates.lat) &&
        Number.isFinite(r.coordinates.lng) &&
        !(r.coordinates.lat === 0 && r.coordinates.lng === 0)
      );
    });
  }

  private renderMarkers(): void {
    const validPoints = this.getFilteredValidPoints();
    if (this.freeMap) {
      this.renderFreeMarkers(validPoints);
      return;
    }
    if (!this.map || typeof google === 'undefined') return;

    this.clearMarkers();
    const bounds = new google.maps.LatLngBounds();

    validPoints.forEach(r => {
      const pos = { lat: r.coordinates.lat, lng: r.coordinates.lng };
      bounds.extend(pos);

      const color = this.getTypeMarkerColor(r.type);
      const marker = new google.maps.Marker({
        position: pos,
        map: this.map,
        title: r.name,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 6.5,
          fillColor: color,
          fillOpacity: 0.9,
          strokeWeight: 1.5,
          strokeColor: '#ffffff'
        }
      });

      marker.addListener('click', () => {
        this.openInfoWindowForPoint(r, marker);
      });

      this.markers.push(marker);
    });

    this.totalMappedCount = validPoints.length;

    if (validPoints.length > 0) {
      this.map.fitBounds(bounds);
      const listener = google.maps.event.addListener(this.map, 'idle', () => {
        if (this.map.getZoom() > 13) this.map.setZoom(13);
        google.maps.event.removeListener(listener);
      });
    }

    this.cdr.markForCheck();
  }

  private renderFreeMarkers(validPoints: MapPoint[]): void {
    if (!this.freeMap) return;
    this.markers.forEach(m => m.setMap(null));
    this.markers = [];
    this.freeMarkers.forEach(m => m.remove());
    this.freeMarkers = [];

    const clusterItems = validPoints.map(r => ({
      id: r.id,
      lat: r.coordinates.lat,
      lng: r.coordinates.lng,
      color: this.getTypeMarkerColor(r.type),
      title: r.name,
      popupHtml: this.buildInfoContent(r)
    }));

    this.freeMap.setClusteredPoints(clusterItems, (pt) => {
      const found = this.resources.find(r => (r._id || r.id) === pt.id) ||
        this.allMapPoints.find(p => p.id === pt.id);
      if (found) {
        this.inspectResource.emit(found as any);
      }
    });

    this.totalMappedCount = validPoints.length;
    if (validPoints.length > 0) {
      this.freeMap.fitBounds(validPoints.map(p => p.coordinates), 56, 13);
    }

    this.cdr.markForCheck();
  }

  private openInfoWindowForPoint(r: MapPoint | any, marker: any): void {
    if (!this.infoWindow || !this.map) return;
    this.infoWindow.setContent(this.buildInfoContent(r));
    this.infoWindow.open(this.map, marker);
  }

  private buildInfoContent(r: MapPoint | any): string {
    const resId = String(r.id || r._id || '').replace(/'/g, "\\'");
    const typeLabel = r.type === 'LegalAid' ? 'Legal Aid Center' : r.type === 'Court' ? 'District Court' : r.type;
    const rawPhone = Array.isArray(r.contactNumber) ? r.contactNumber[0] : (r.contactNumber || 'N/A');
    const locationText = r.address || ((r.district || r.city || '') + ', ' + (r.state || ''));

    return `
      <div style="font-family: system-ui, sans-serif; min-width: 240px; max-width: 300px; padding: 6px;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px;">
          <span style="font-size: 9px; font-weight: 800; text-transform: uppercase; padding: 2px 6px; border-radius: 4px; background: #e0e7ff; color: #4338ca;">
            ${this.escapeHtml(typeLabel)}
          </span>
          <span style="font-size: 9px; font-weight: 700; color: ${r.status === 'approved' ? '#059669' : '#d97706'};">
            ● ${r.status === 'approved' ? 'Verified' : 'Pending'}
          </span>
        </div>
        <h4 style="margin: 0 0 4px 0; font-size: 13px; font-weight: 800; line-height: 1.3;">
          ${this.escapeHtml(r.name)}
        </h4>
        <p style="margin: 0 0 6px 0; font-size: 11px; opacity: 0.78; line-height: 1.4;">
          ${this.escapeHtml(locationText)}
        </p>
        <div style="font-size: 11px; font-weight: 600; margin-bottom: 8px; display: flex; align-items: center; gap: 4px;">
          <svg style="width: 12px; height: 12px; display: inline-block; vertical-align: middle;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
          <span>${this.escapeHtml(rawPhone)}</span>
        </div>
        <button onclick="window._adminInspectResourceById('${resId}')"
          style="width: 100%; padding: 6px 12px; background: #4f46e5; color: #ffffff; font-size: 11px; font-weight: 700; border: none; border-radius: 8px; cursor: pointer;">
          Inspect Full Dossier →
        </button>
      </div>
    `;
  }

  private escapeHtml(str: string): string {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private getTypeMarkerColor(type: string): string {
    switch (type) {
      case 'Court': return '#38bdf8'; // Sky Blue
      case 'LegalAid': return '#818cf8'; // Indigo
      case 'PoliceStation': return '#f59e0b'; // Amber
      case 'GovernmentOffice': return '#fb923c'; // Orange
      default: return '#10b981'; // Emerald
    }
  }

  private calculateCoverageGaps(): void {
    this.stateCounts = {};
    const dataset = this.allMapPoints.length > 0 ? this.allMapPoints : this.resources;
    dataset.forEach(r => {
      if (r.state) {
        this.stateCounts[r.state] = (this.stateCounts[r.state] || 0) + 1;
      }
    });

    this.gapStates = INDIAN_STATES.filter(st => (this.stateCounts[st] || 0) < 3);
    this.wellCoveredStates = INDIAN_STATES.filter(st => (this.stateCounts[st] || 0) >= 3);
    this.cdr.markForCheck();
  }
}