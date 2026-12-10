import {
  Component,
  Input,
  Output,
  EventEmitter,
  AfterViewInit,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ElementRef,
  ViewChild,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  PLATFORM_ID,
  inject,
  effect
} from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import {
  AdminFreeMapEngineService,
  AdminFreeMapController,
  AdminFreeMarkerHandle
} from '../../../core/services/admin-free-map-engine.service';
import { AdminThemeService } from '../../../core/services/admin-theme.service';
import { AdminIconComponent } from '../icon/icon.component';
import { TooltipDirective } from '../../directives/tooltip.directive';

/**
 * Reusable Admin Free Mini-Map Component (MapLibre GL JS + Leaflet Fallback)
 *
 * Replaces fragile Google Maps Embed iframes whenever API key is missing, unbilled,
 * or blocked, and supports interactive drag/click coordinate selection in forms.
 */
@Component({
  selector: 'admin-mini-map',
  standalone: true,
  imports: [CommonModule, AdminIconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative w-full h-full min-h-[180px] overflow-hidden bg-slate-900">
      <div #mapHost class="w-full h-full"></div>

      <!-- Responsive skeleton loader blending into dark admin card while map mounts -->
      <div *ngIf="!isMapReady"
        class="absolute inset-0 z-[10] pointer-events-none flex flex-col justify-between p-3 bg-slate-900/95 animate-pulse">
        <div class="flex items-center justify-between">
          <div class="h-4 w-20 rounded bg-slate-800"></div>
          <div class="h-6 w-6 rounded-lg bg-slate-800"></div>
        </div>
        <div class="mx-auto my-auto flex flex-col items-center gap-2">
          <div class="w-7 h-7 rounded-full bg-indigo-500/20 border-2 border-indigo-400/40"></div>
          <div class="h-2 w-20 rounded-full bg-slate-800"></div>
        </div>
        <div class="h-2 w-28 rounded-full bg-slate-800/80"></div>
      </div>

      <!-- Recenter action with custom admin icon and tooltip -->
      <div class="absolute top-2.5 right-2.5 z-[15]">
        <button type="button" (click)="recenter()"
          [adminTooltip]="'Recenter location pin'" tooltipPosition="left" aria-label="Recenter map"
          class="w-7 h-7 rounded-lg bg-slate-900/90 backdrop-blur-md border border-slate-700/80 text-slate-200 shadow-sm hover:border-indigo-400 transition-all cursor-pointer flex items-center justify-center">
          <admin-icon name="compass" [size]="13"></admin-icon>
        </button>
      </div>
    </div>
  `
})
export class AdminMiniMapComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('mapHost', { static: false }) mapHost!: ElementRef<HTMLDivElement>;

  @Input() lat = 28.6139;
  @Input() lng = 77.2090;
  @Input() zoom = 15;
  @Input() mapType: 'roadmap' | 'satellite' = 'roadmap';
  @Input() title = '';
  @Input() address = '';
  @Input() markerColor = '#ef4444';
  @Input() draggable = false;

  @Output() coordinatesChanged = new EventEmitter<{ lat: number; lng: number }>();
  @Output() mapReady = new EventEmitter<void>();

  private readonly platformId = inject(PLATFORM_ID);
  private readonly freeMapEngine = inject(AdminFreeMapEngineService);
  private readonly adminTheme = inject(AdminThemeService);
  private readonly cdr = inject(ChangeDetectorRef);

  private map: AdminFreeMapController | null = null;
  private marker: AdminFreeMarkerHandle | null = null;
  private destroyed = false;

  isMapReady = false;

  constructor() {
    effect(() => {
      const isDark = this.adminTheme.currentTheme() === 'dark';
      if (this.map) {
        this.map.setTheme(isDark, this.mapType === 'satellite');
      }
    });
  }

  ngAfterViewInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      void this.initMap();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.map) return;

    if (changes['mapType'] && !changes['mapType'].firstChange) {
      const isDark = this.adminTheme.currentTheme() === 'dark';
      this.map.setTheme(isDark, this.mapType === 'satellite');
    }

    if (changes['lat'] || changes['lng']) {
      const lat = this.safeCoord(this.lat, 28.6139);
      const lng = this.safeCoord(this.lng, 77.2090);
      if (this.marker) {
        const cur = this.marker.getPosition();
        if (Math.abs(cur.lat - lat) > 0.00001 || Math.abs(cur.lng - lng) > 0.00001) {
          this.marker.setPosition(lat, lng);
          this.map.panTo(lat, lng);
        }
      } else {
        this.map.panTo(lat, lng);
      }
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.marker?.remove();
    this.marker = null;
    this.map?.destroy();
    this.map = null;
  }

  recenter(): void {
    if (!this.map) return;
    this.map.panTo(this.safeCoord(this.lat, 28.6139), this.safeCoord(this.lng, 77.2090), this.zoom);
  }

  private async initMap(): Promise<void> {
    if (!this.mapHost?.nativeElement || this.destroyed) return;

    const lat = this.safeCoord(this.lat, 28.6139);
    const lng = this.safeCoord(this.lng, 77.2090);
    const isDark = this.adminTheme.currentTheme() === 'dark';

    try {
      const controller = await this.freeMapEngine.createMap(this.mapHost.nativeElement, {
        center: [lat, lng],
        zoom: this.zoom,
        isDark,
        isSatellite: this.mapType === 'satellite',
        showZoomControl: true,
        interactive: true
      });

      if (this.destroyed) {
        controller.destroy();
        return;
      }

      this.map = controller;
      const pinHtml = this.freeMapEngine.buildPinMarkerHtml(this.markerColor, 30);

      const popupHtml = this.title
        ? `<div style="padding: 6px 8px; font-family: system-ui, sans-serif;">
            <div style="font-size: 12px; font-weight: 700;">${this.escapeHtml(this.title)}</div>
            ${this.address ? `<div style="font-size: 11px; opacity: 0.8; margin-top: 2px;">${this.escapeHtml(this.address)}</div>` : ''}
          </div>`
        : undefined;

      this.marker = controller.addMarker({
        lat,
        lng,
        html: pinHtml,
        iconSize: [30, 35],
        iconAnchor: [15, 34],
        draggable: this.draggable,
        title: this.title || 'Selected Location',
        popupHtml,
        onDragEnd: (newLat, newLng) => {
          this.coordinatesChanged.emit({
            lat: Number(newLat.toFixed(6)),
            lng: Number(newLng.toFixed(6))
          });
        }
      });

      if (this.draggable) {
        controller.onClick((clickLat, clickLng) => {
          const roundedLat = Number(clickLat.toFixed(6));
          const roundedLng = Number(clickLng.toFixed(6));
          this.marker?.setPosition(roundedLat, roundedLng);
          this.coordinatesChanged.emit({ lat: roundedLat, lng: roundedLng });
        });
      }

      this.isMapReady = true;
      this.cdr.markForCheck();

      controller.onReady(() => {
        this.isMapReady = true;
        this.mapReady.emit();
        this.cdr.markForCheck();
      });
    } catch (err) {
      this.isMapReady = true;
      this.cdr.markForCheck();
      console.warn('[AdminMiniMap] Failed to initialize mini-map:', err);
    }
  }

  private safeCoord(val: number, fallback: number): number {
    return typeof val === 'number' && Number.isFinite(val) && val !== 0 ? val : fallback;
  }

  private escapeHtml(str: string): string {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}