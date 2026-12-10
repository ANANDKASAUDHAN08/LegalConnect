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
import { FreeMapEngineService, FreeMapController, FreeMarkerHandle } from '../../services/free-map-engine.service';
import { ThemeService } from '../../services/theme.service';
import { IconComponent } from '../icon/icon.component';
import { TooltipDirective } from '../../directives/tooltip.directive';

/**
 * Reusable Interactive Free Mini-Map Component (MapLibre GL JS + Leaflet Fallback)
 * Used as a drop-in replacement for Google Maps Embed iframes whenever Google Maps API
 * is unconfigured, billing-disabled, or blocked.
 */
@Component({
  selector: 'app-mini-map',
  standalone: true,
  imports: [CommonModule, IconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative w-full h-full min-h-[200px] bg-slate-100 dark:bg-slate-900 overflow-hidden">
      <div #mapHost class="w-full h-full"></div>

      <!-- Responsive skeleton shimmer while vector tiles / map provider load -->
      <div *ngIf="!isMapReady"
        class="absolute inset-0 z-[10] pointer-events-none flex flex-col justify-between p-3 bg-slate-100/95 dark:bg-slate-900/95 animate-pulse">
        <div class="flex items-center justify-between gap-2">
          <div class="h-5 w-16 sm:w-20 rounded-lg bg-slate-200 dark:bg-slate-800"></div>
          <div class="flex items-center gap-1.5">
            <div class="h-6 w-14 sm:w-16 rounded-lg bg-slate-200 dark:bg-slate-800"></div>
            <div class="h-6 w-6 rounded-lg bg-slate-200 dark:bg-slate-800"></div>
          </div>
        </div>
        <div class="mx-auto my-auto flex flex-col items-center gap-2">
          <div class="w-8 h-8 rounded-full bg-indigo-500/20 border-2 border-indigo-400/50"></div>
          <div class="h-2.5 w-20 sm:w-28 rounded-full bg-slate-200 dark:bg-slate-800"></div>
        </div>
        <div class="h-2.5 w-28 sm:w-36 rounded-full bg-slate-200 dark:bg-slate-800/80"></div>
      </div>

      <!-- Street / Satellite Toggle & Recenter -->
      <div class="absolute top-2.5 right-2.5 z-[15] flex items-center gap-1.5">
        <button type="button" (click)="toggleSatellite()"
          [appTooltip]="isSatellite ? 'Switch to street map' : 'Switch to satellite view'"
          tooltipPlacement="bottom"
          class="px-2.5 py-1 rounded-lg bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/80 dark:border-slate-700/80 text-[10px] font-bold text-slate-700 dark:text-slate-200 shadow-sm hover:border-indigo-400 transition-all cursor-pointer">
          {{ isSatellite ? 'Street Map' : 'Satellite' }}
        </button>
        <button type="button" (click)="recenter()"
          appTooltip="Recenter pin" tooltipPlacement="left" aria-label="Recenter map pin"
          class="w-7 h-7 rounded-lg bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/80 dark:border-slate-700/80 text-slate-700 dark:text-slate-200 shadow-sm hover:border-indigo-400 transition-all cursor-pointer flex items-center justify-center">
          <app-icon name="crosshair" [size]="13"></app-icon>
        </button>
      </div>
    </div>
  `
})
export class MiniMapComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('mapHost', { static: false }) mapHost!: ElementRef<HTMLDivElement>;

  @Input() lat = 28.6139;
  @Input() lng = 77.2090;
  @Input() zoom = 15;
  @Input() title = '';
  @Input() address = '';
  @Input() markerColor = '#4f46e5';

  @Output() mapReady = new EventEmitter<void>();

  private readonly platformId = inject(PLATFORM_ID);
  private readonly freeMapEngine = inject(FreeMapEngineService);
  private readonly themeService = inject(ThemeService);
  private readonly cdr = inject(ChangeDetectorRef);

  private map: FreeMapController | null = null;
  private marker: FreeMarkerHandle | null = null;
  private themeUnregister: (() => void) | null = null;
  private destroyed = false;

  isSatellite = false;
  isMapReady = false;

  constructor() {
    effect(() => {
      this.themeService.isDarkMode();
      if (this.map) {
        this.themeService.applyMapTheme(this.map, this.isSatellite);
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
    if (changes['lat'] || changes['lng']) {
      const targetLat = this.validLat;
      const targetLng = this.validLng;
      this.map.panTo(targetLat, targetLng, this.zoom);
      this.marker?.setPosition(targetLat, targetLng);
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.themeUnregister?.();
    this.marker?.remove();
    this.map?.destroy();
    this.map = null;
    this.marker = null;
  }

  toggleSatellite(): void {
    this.isSatellite = !this.isSatellite;
    if (this.map) {
      this.themeService.applyMapTheme(this.map, this.isSatellite);
    }
    this.cdr.markForCheck();
  }

  recenter(): void {
    this.map?.panTo(this.validLat, this.validLng, this.zoom);
    this.marker?.bounce();
  }

  private get validLat(): number {
    const n = Number(this.lat);
    return Number.isFinite(n) && n !== 0 ? n : 28.6139;
  }

  private get validLng(): number {
    const n = Number(this.lng);
    return Number.isFinite(n) && n !== 0 ? n : 77.2090;
  }

  private async initMap(): Promise<void> {
    if (!this.mapHost?.nativeElement || this.destroyed) return;
    const lat = this.validLat;
    const lng = this.validLng;

    try {
      const ctrl = await this.freeMapEngine.createMap(this.mapHost.nativeElement, {
        center: [lat, lng],
        zoom: this.zoom,
        isDark: this.themeService.isDarkMode(),
        isSatellite: this.isSatellite,
        showZoomControl: true
      });

      if (this.destroyed) {
        ctrl.destroy();
        return;
      }

      this.map = ctrl;
      this.themeUnregister = this.themeService.registerMap(this.map, () => this.isSatellite);

      const safeTitle = this.escapeHtml(this.title);
      const safeAddr = this.escapeHtml(this.address);
      const popupHtml = safeTitle
        ? `<div style="padding:8px 11px;font-family:Inter,system-ui,sans-serif;max-width:220px;">
             <div style="font-size:12px;font-weight:700;line-height:1.35;">${safeTitle}</div>
             ${safeAddr ? `<div style="font-size:11px;opacity:0.75;margin-top:3px;line-height:1.4;">${safeAddr}</div>` : ''}
           </div>`
        : undefined;

      this.marker = this.map.addMarker({
        lat,
        lng,
        iconSize: [34, 39],
        iconAnchor: [17, 37],
        title: this.title,
        popupHtml,
        html: this.freeMapEngine.buildPinMarkerHtml(this.markerColor, 34)
      });

      this.isMapReady = true;
      this.cdr.markForCheck();

      this.map.onReady(() => {
        this.isMapReady = true;
        this.mapReady.emit();
        this.cdr.markForCheck();
      });
    } catch {
      this.isMapReady = true;
      this.mapReady.emit();
      this.cdr.markForCheck();
    }
  }

  private escapeHtml(v: string): string {
    return (v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}