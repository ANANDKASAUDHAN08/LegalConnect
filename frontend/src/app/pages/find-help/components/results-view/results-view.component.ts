import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnInit,
  OnDestroy,
  OnChanges,
  SimpleChanges,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  NgZone,
  HostListener,
  inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';

// Injected Services
import { LegalService } from '../../../../services/legal.service';
import { LocationService } from '../../../../services/location.service';
import { SnackbarService } from '../../../../services/snackbar.service';
import { ThemeService } from '../../../../services/theme.service';
import { FreeAidService } from '../../../../services/free-aid.service';
import { PrintService } from '../../../../services/print.service';
import { GoogleMapsLoaderService } from '../../../../services/google-maps-loader.service';
import {
  FreeMapEngineService,
  FreeMapController,
  FreeMarkerHandle,
  ClusterPointItem
} from '../../../../services/free-map-engine.service';
import { Subscription } from 'rxjs';

// Child Components
import { FiltersPanelComponent } from '../filters-panel/filters-panel.component';
import { ResultsHeaderComponent } from '../results-header/results-header.component';
import { CasePackPreviewModalComponent } from '../case-pack-preview-modal/case-pack-preview-modal.component';
import { ResourceCardComponent } from '../resource-card/resource-card.component';
import { HelplineCardComponent } from '../helpline-card/helpline-card.component';
import { LawyerCardComponent } from '../../../../components/lawyer-card/lawyer-card.component';
import { FreeAidCheckerComponent } from '../free-aid-checker/free-aid-checker.component';
import { LegalRoadmapComponent } from '../legal-roadmap/legal-roadmap.component';
import { LegalAuthoritiesHubComponent } from '../legal-authorities-hub/legal-authorities-hub.component';
import { QrModalComponent } from '../../../../components/qr-modal/qr-modal.component';

import { IconComponent } from '../../../../components/icon';

// Directives & Pipes
import { TooltipDirective } from '../../../../directives/tooltip.directive';
import { CategoryInsightsPipe } from '../../pipes/category-insights.pipe';

// Config
import { CITY_COORDINATES, INDIAN_STATES } from '../../config/category-data.config';

declare var google: any;

@Component({
  selector: 'app-results-view',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    FiltersPanelComponent,
    ResultsHeaderComponent,
    CasePackPreviewModalComponent,
    ResourceCardComponent,
    HelplineCardComponent,
    LawyerCardComponent,
    FreeAidCheckerComponent,
    LegalRoadmapComponent,
    LegalAuthoritiesHubComponent,
    TooltipDirective,
    CategoryInsightsPipe,
    QrModalComponent,
    IconComponent
  ],
  templateUrl: './results-view.component.html',
  styleUrls: ['./results-view.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResultsViewComponent implements OnInit, OnDestroy, OnChanges {
  @Input() activeCategory = '';
  @Input() locationQuery = '';

  @Output() back = new EventEmitter<void>();
  @Output() suggestClicked = new EventEmitter<void>();
  @Output() changeLocation = new EventEmitter<void>();

  isLoading = true;
  isMobile = false;
  showMobileFilters = false;

  // Split View Navigation and Tabs
  activeViewMode: 'split' | 'list' | 'map' = 'split';
  activeTab = 'All';
  private _activeResultsTab: 'roadmap' | 'nearby' | 'lawyers' = 'roadmap';
  get activeResultsTab(): 'roadmap' | 'nearby' | 'lawyers' {
    return this._activeResultsTab;
  }
  set activeResultsTab(value: 'roadmap' | 'nearby' | 'lawyers') {
    if (this._activeResultsTab !== value) {
      this._activeResultsTab = value;
      this.updateMapMarkers();
    }
  }

  // API Retrieved Raw Results
  resources: any[] = [];
  lawyers: any[] = [];
  helplines: any[] = [];

  // Filtered Lists
  filteredResources: any[] = [];
  filteredLawyers: any[] = [];
  nonSlsaFilteredResources: any[] = [];
  nationalAuthorities: any[] = [];
  slsaResources: any[] = [];
  allSlsaResources: any[] = [];

  allResultsCount = 0;
  allSubcategories: string[] = [];
  resourcePage = 1;
  lawyerPage = 1;
  itemsPerPage = 10;

  // Sort Options
  resourceSortBy: 'nearest' | 'az' | 'verified' | 'facilities' = 'nearest';
  readonly sortOptions = [
    { value: 'nearest' as const, label: 'Nearest First', icon: 'map-pin' },
    { value: 'az' as const, label: 'A — Z', icon: 'arrow-down-a-z' },
    { value: 'verified' as const, label: 'Recently Verified', icon: 'shield-check' },
    { value: 'facilities' as const, label: 'Most Facilities', icon: 'landmark' }
  ];

  onSortChange(sort: 'nearest' | 'az' | 'verified' | 'facilities'): void {
    this.resourceSortBy = sort;
    this.resourcePage = 1;
    this.applySortToResources();
    this.updateMapMarkers();
    this.scrollListToTop();
    this.cdr.markForCheck();
  }

  // Filters State
  filters = {
    radius: 50,
    resourceTypes: {
      LegalAid: true,
      Court: true,
      GovernmentOffice: true,
      Helpline: true,
      Lawyer: true
    },
    openNow: true,
    verifiedOnly: false,
    languages: {
      English: false,
      Hindi: false,
      Punjabi: false,
      Bengali: false
    },
    lawyerGender: 'Any',
    maxConsultationFee: 3000,
    subcategories: {} as Record<string, boolean>
  };

  // Eligibility Flow
  private freeAidService = inject(FreeAidService);

  get eligibilityStep(): number {
    return this.freeAidService.eligibilityStep;
  }

  get eligibilityAnswers(): any {
    return this.freeAidService.eligibilityAnswers;
  }

  get isFreeAidEligible(): boolean {
    return this.freeAidService.isFreeAidEligible;
  }
  isFiltering = false;
  filterTimeout: any = null;
  isMapReady = false;
  isInitialLoad = true;

  // Case Pack
  isCasePackSaved = false;
  roadmap: any = null;
  showCasePackPreviewModal = false;

  // Text-To-Speech Narrator
  isSpeaking = false;
  speakingTextKey: string | null = null;

  // QR Modal
  showQrModal = false;
  qrModalItem: any = null;

  // Free Aid Modal
  showFreeAidModal = false;

  // Map state (supports Google Maps primary + Free MapLibre/Leaflet fallback)
  private freeMapEngine = inject(FreeMapEngineService);
  private map: any = null;
  private markers: any[] = [];
  private mapCenter: [number, number] = [28.6139, 77.2090]; // Delhi Default
  private userMarker: any = null;
  private openInfoWindow: any = null;
  private markersMap = new Map<string, any>();
  private infoWindowsMap = new Map<string, any>();

  private freeMap: FreeMapController | null = null;
  private freeUserMarker: FreeMarkerHandle | null = null;
  private freeMarkersMap = new Map<string, FreeMarkerHandle>();
  private freeClusterPoints: ClusterPointItem[] = [];
  private fallbackSub: Subscription | null = null;
  private stopMapWatcher: (() => void) | null = null;
  private isDestroyed = false;
  private isSwitchingToFree = false;

  highlightedResourceId: string | null = null;
  userGpsLat: number | null = null;
  userGpsLng: number | null = null;
  isSatelliteView = false;
  private mapThemeUnregister: (() => void) | null = null;
  get nearbyTypeFilter(): 'all' | 'LegalAid' | 'Court' | 'GovernmentOffice' | 'Helpline' {
    const types = this.filters.resourceTypes;
    if (types.LegalAid && types.Court && types.GovernmentOffice && types.Helpline) {
      return 'all';
    }
    if (types.LegalAid && !types.Court && !types.GovernmentOffice && !types.Helpline) {
      return 'LegalAid';
    }
    if (!types.LegalAid && types.Court && !types.GovernmentOffice && !types.Helpline) {
      return 'Court';
    }
    if (!types.LegalAid && !types.Court && types.GovernmentOffice && !types.Helpline) {
      return 'GovernmentOffice';
    }
    if (!types.LegalAid && !types.Court && !types.GovernmentOffice && types.Helpline) {
      return 'Helpline';
    }
    return 'all';
  }
  isDropdownOpen = false;
  isSortDropdownOpen = false;

  nearbyFilterOptions = [
    {
      key: 'all' as const,
      label: 'All Help',
      activeClass: 'bg-slate-700 dark:bg-slate-200 text-white dark:text-slate-900 shadow-sm',
      inactiveClass: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700',
      dotColor: 'bg-slate-400',
      showDot: false
    },
    {
      key: 'LegalAid' as const,
      label: 'Legal Aid',
      activeClass: 'bg-purple-600 text-white shadow-sm shadow-purple-500/20',
      inactiveClass: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20',
      dotColor: 'bg-purple-600',
      showDot: true
    },
    {
      key: 'Court' as const,
      label: 'District Courts',
      activeClass: 'bg-blue-600 text-white shadow-sm shadow-blue-500/20',
      inactiveClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20',
      dotColor: 'bg-blue-600',
      showDot: true
    },
    {
      key: 'GovernmentOffice' as const,
      label: 'Gov. Offices',
      activeClass: 'bg-orange-500 text-white shadow-sm shadow-orange-500/20',
      inactiveClass: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 hover:bg-orange-500/20',
      dotColor: 'bg-orange-500',
      showDot: true
    },
    {
      key: 'Helpline' as const,
      label: 'Helplines',
      activeClass: 'bg-amber-500 text-white shadow-sm shadow-amber-500/20',
      inactiveClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20',
      dotColor: 'bg-amber-500',
      showDot: true
    }
  ];

  get visibleFilterOptions() {
    return this.nearbyFilterOptions.filter(opt => {
      if (opt.key === 'Helpline') {
        return this.filters.resourceTypes.Helpline && this.helplines.length > 0;
      }
      return true;
    });
  }

  toggleDropdown(event: Event): void {
    event.stopPropagation();
    this.isDropdownOpen = !this.isDropdownOpen;
  }

  selectFilter(filterType: 'all' | 'LegalAid' | 'Court' | 'GovernmentOffice' | 'Helpline'): void {
    if (filterType === 'all') {
      this.filters.resourceTypes.LegalAid = true;
      this.filters.resourceTypes.Court = true;
      this.filters.resourceTypes.GovernmentOffice = true;
      this.filters.resourceTypes.Helpline = true;
    } else {
      this.filters.resourceTypes.LegalAid = (filterType === 'LegalAid');
      this.filters.resourceTypes.Court = (filterType === 'Court');
      this.filters.resourceTypes.GovernmentOffice = (filterType === 'GovernmentOffice');
      this.filters.resourceTypes.Helpline = (filterType === 'Helpline');
    }

    this.resourcePage = 1;
    this.isDropdownOpen = false;
    this.applyFilters();
  }

  getFilterLabel(): string {
    const active = this.nearbyFilterOptions.find(o => o.key === this.nearbyTypeFilter);
    return active ? active.label : 'All Help';
  }

  @HostListener('document:click')
  closeDropdown(): void {
    this.isDropdownOpen = false;
    this.isSortDropdownOpen = false;
  }

  getSortLabel(): string {
    const active = this.sortOptions.find(o => o.value === this.resourceSortBy);
    return active ? active.label : 'Nearest First';
  }

  trackByKey(index: number, opt: any): string {
    return opt.key;
  }

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private zone: NgZone,
    private legalService: LegalService,
    private locationService: LocationService,
    private snackbar: SnackbarService,
    public themeService: ThemeService,
    private printService: PrintService,
    private mapsLoader: GoogleMapsLoaderService
  ) { }

  ngOnInit() {
    this.checkMobile();
    this.syncFiltersFromUrl();

    this.fallbackSub = this.mapsLoader.fallbackTriggered$.subscribe(() => {
      if (!this.isDestroyed && !this.freeMap && this.showMap) {
        void this.switchToFreeMap();
      }
    });

    // Initialize user GPS coordinates and map center from URL or LocationService
    const queryParams = this.route.snapshot.queryParams;
    const serviceCoords = this.locationService.getCoordinates();
    const lat = queryParams['lat'] ? Number(queryParams['lat']) : (serviceCoords ? serviceCoords.lat : null);
    const lng = queryParams['lng'] ? Number(queryParams['lng']) : (serviceCoords ? serviceCoords.lng : null);
    if (lat && lng) {
      this.userGpsLat = lat;
      this.userGpsLng = lng;
      this.mapCenter = [lat, lng];
    }

    // Sync allSLSA authorities once for the cross-picker
    this.legalService.getAllAuthorities().subscribe((res: any) => {
      if (res) {
        this.allSlsaResources = res || [];
        this.cdr.markForCheck();
      }
    });

    // Query physical GPS once on startup to store origin
    if (navigator.geolocation && this.userGpsLat === null) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.userGpsLat = pos.coords.latitude;
          this.userGpsLng = pos.coords.longitude;
          this.applyFilters();
          this.cdr.markForCheck();
        },
        (err) => {
          console.warn('Startup geolocation query failed:', err);
        },
        { timeout: 4000, maximumAge: 60000 }
      );
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['activeCategory'] || changes['locationQuery']) {
      if (this.activeCategory && this.locationQuery) {
        this.fetchData();
      }
    }
  }

  ngOnDestroy() {
    this.isDestroyed = true;
    this.stopSpeaking();
    this.fallbackSub?.unsubscribe();
    this.stopMapWatcher?.();
    this.clearMapMarkers();
    if (this.mapThemeUnregister) {
      this.mapThemeUnregister();
    }
    if (this.freeMap) {
      this.freeMap.destroy();
      this.freeMap = null;
    }
    if (this.map) {
      if ((window as any).google?.maps?.event) {
        try {
          google.maps.event.clearInstanceListeners(this.map);
        } catch {
          // Ignore
        }
      }
      this.map = null;
    }
    document.body.style.overflow = '';
  }

  @HostListener('window:resize', [])
  onResize() {
    this.checkMobile();
  }

  private checkMobile() {
    const mobile = window.innerWidth < 768;
    if (this.isMobile !== mobile) {
      this.isMobile = mobile;
      if (this.isMobile) {
        if (this.activeViewMode === 'split') {
          this.activeViewMode = 'list';
        }
      } else {
        if (this.activeViewMode === 'list') {
          this.activeViewMode = 'split';
        }
      }
      this.cdr.markForCheck();
    }
  }

  scrollListToTop() {
    // Desktop: scroll the fixed-height panel
    const panel = document.querySelector('.list-scroll-panel');
    if (panel) {
      panel.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // Mobile: scroll to tab bar (not page top)
    if (this.isMobile) {
      const tabBar = document.getElementById('results-tab-bar') as HTMLElement | null;
      if (tabBar) {
        window.scrollTo({ top: tabBar.offsetTop - 95, behavior: 'smooth' });
      }
    }
  }

  switchTab(tab: 'roadmap' | 'nearby' | 'lawyers') {
    if (this.activeResultsTab === tab) return;
    this.activeResultsTab = tab;
    this.scrollListToTop();
    this.isFiltering = true;
    if (this.filterTimeout) {
      clearTimeout(this.filterTimeout);
    }
    this.filterTimeout = setTimeout(() => {
      this.isFiltering = false;
      this.filterTimeout = null;
      this.cdr.markForCheck();
    }, 300);
  }

  toggleMobileFilters() {
    this.showMobileFilters = !this.showMobileFilters;
    if (this.showMobileFilters) {
      document.body.classList.add('overflow-hidden');
    } else {
      document.body.classList.remove('overflow-hidden');
    }
    this.cdr.markForCheck();
  }

  // Load help resources from service
  fetchData() {
    this.clearMapMarkers();
    this.isLoading = true;
    this.isCasePackSaved = false;
    this.isMapReady = false;
    this.isInitialLoad = true;
    this.cdr.markForCheck();

    // Check if offline and load cached Case Pack
    if (!navigator.onLine) {
      const key = `offline_casepack_${this.activeCategory.toLowerCase()}_${this.locationService.cleanAddress(this.locationQuery).toLowerCase()}`;
      const saved = localStorage.getItem(key);
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          this.roadmap = parsed.roadmap;
          this.helplines = parsed.helplines || [];
          this.resources = parsed.resources || [];
          this.lawyers = []; // No lawyers available offline

          // Extract unique subcategories
          const subSet = new Set<string>();
          (this.resources || []).forEach((r: any) => {
            if (r.subcategories) {
              r.subcategories.forEach((s: string) => subSet.add(s));
            }
          });
          this.allSubcategories = Array.from(subSet);

          this.isCasePackSaved = true;
          this.isLoading = false;
          this.applyFilters();
          this.cdr.markForCheck();
          return;
        } catch (e) {
          console.error('Failed to parse offline Case Pack data', e);
        }
      }
    }

    const state = this.extractState(this.locationQuery);
    const params = this.route.snapshot.queryParams;
    const serviceCoords = this.locationService.getCoordinates();
    const latParam = params['lat'];
    const lngParam = params['lng'];
    const lat = (latParam && latParam !== 'null' && latParam !== 'undefined') ? Number(latParam) : (serviceCoords ? serviceCoords.lat : undefined);
    const lng = (lngParam && lngParam !== 'null' && lngParam !== 'undefined') ? Number(lngParam) : (serviceCoords ? serviceCoords.lng : undefined);

    this.legalService.getHelpNearMe(
      this.activeCategory,
      this.locationService.cleanAddress(this.locationQuery),
      state,
      lat,
      lng
    ).subscribe({
      next: (res: any) => {
        try {
          this.isLoading = false;
          if (res && res.success) {
            this.roadmap = res.roadmap;
            this.helplines = res.helplines || [];
            this.resources = res.resources || [];
            this.lawyers = res.lawyers || [];

            // Extract unique subcategories
            const subSet = new Set<string>();
            (res.resources || []).forEach((r: any) => {
              if (r.subcategories) {
                r.subcategories.forEach((s: string) => subSet.add(s));
              }
            });
            (res.lawyers || []).forEach((l: any) => {
              if (l.specializations) {
                l.specializations.forEach((s: string) => subSet.add(s));
              }
            });
            this.allSubcategories = Array.from(subSet);

            // Determine mapCenter coordinates based on search location
            const localResource = (res.resources || []).find((r: any) =>
              !r.isNationalAuthority && !r.isStateAuthority &&
              r.coordinates && typeof r.coordinates.lat === 'number'
            );
            if (localResource) {
              this.mapCenter = [localResource.coordinates.lat, localResource.coordinates.lng];
            } else {
              const serviceCoords = this.locationService.getCoordinates();
              if (serviceCoords) {
                this.mapCenter = [serviceCoords.lat, serviceCoords.lng];
              } else {
                const city = this.locationService.cleanAddress(this.locationQuery).toLowerCase();
                const matched = Object.keys(CITY_COORDINATES).find(k => city.includes(k));
                this.mapCenter = matched ? CITY_COORDINATES[matched] : [28.6139, 77.2090];
              }
            }

            this.applyFilters();
            this.checkOfflineCasePackStatus();
            this.isInitialLoad = false;
            setTimeout(() => {
              this.initMap();
              this.cdr.markForCheck();
            }, 100);
          }
        } catch (err) {
          this.isInitialLoad = false;
          console.error('Error during data processing in next callback:', err);
          this.isLoading = false;
        } finally {
          this.cdr.markForCheck();
        }
      },
      error: (err) => {
        this.isLoading = false;
        this.isInitialLoad = false;
        console.error('Failed to retrieve nearby help resources', err);
        this.cdr.markForCheck();
      }
    });
  }

  private extractState(address: string): string {
    if (!address) return '';
    const normalized = address.toLowerCase();
    for (const state of INDIAN_STATES) {
      if (normalized.includes(state.toLowerCase())) {
        return state;
      }
    }
    return '';
  }

  private calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth radius in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  applyFilters() {
    try {
      if (!this.isLoading && !this.isInitialLoad) {
        this.isFiltering = true;
      }
      this.syncFiltersToUrl();
      this.resourcePage = 1;
      this.lawyerPage = 1;

      let originLat = this.mapCenter[0];
      let originLng = this.mapCenter[1];

      if (this.userGpsLat !== null && this.userGpsLat !== undefined &&
        this.userGpsLng !== null && this.userGpsLng !== undefined) {
        const gpsToCenterDist = this.calculateDistance(
          this.userGpsLat,
          this.userGpsLng,
          this.mapCenter[0],
          this.mapCenter[1]
        );
        // If user GPS is within 80km of the searched map center, use precise GPS.
        // Otherwise, use map center to prevent showing huge distances for other cities.
        if (gpsToCenterDist <= 80) {
          originLat = this.userGpsLat;
          originLng = this.userGpsLng;
        }
      }

      // Enrich resources with distance
      (this.resources || []).forEach(item => {
        if (item && item.coordinates && typeof item.coordinates.lat === 'number' && typeof item.coordinates.lng === 'number') {
          item.distanceKm = this.calculateDistance(originLat, originLng, item.coordinates.lat, item.coordinates.lng);
        } else {
          item.distanceKm = null;
        }
      });

      // Enrich lawyers with distance and gender
      (this.lawyers || []).forEach((lawyer, i) => {
        if (lawyer) {
          if (!lawyer.gender) {
            lawyer.gender = 'Male';
          }

          if (lawyer.coordinates && typeof lawyer.coordinates.lat === 'number' && typeof lawyer.coordinates.lng === 'number') {
            lawyer.distanceKm = this.calculateDistance(originLat, originLng, lawyer.coordinates.lat, lawyer.coordinates.lng);
          } else {
            const offsetLat = (Math.sin(i) * 0.015) + 0.005;
            const offsetLng = (Math.cos(i) * 0.015) - 0.005;
            const simulatedLat = originLat + offsetLat;
            const simulatedLng = originLng + offsetLng;
            lawyer.coordinates = { lat: simulatedLat, lng: simulatedLng };
            lawyer.distanceKm = this.calculateDistance(originLat, originLng, simulatedLat, simulatedLng);
          }
        }
      });

      this.filteredResources = (this.resources || []).filter(item => {
        if (!item) return false;
        const matchedType =
          (item.type === 'LegalAid' && this.filters.resourceTypes.LegalAid) ||
          (item.type === 'Court' && this.filters.resourceTypes.Court) ||
          (item.type === 'GovernmentOffice' && this.filters.resourceTypes.GovernmentOffice) ||
          (item.type === 'PoliceStation' && this.filters.resourceTypes.GovernmentOffice);

        if (!matchedType) return false;

        // Filter by radius unless it's a National or State Authority
        const isNationalOrState = item.isNationalAuthority || item.isStateAuthority;
        if (!isNationalOrState && item.distanceKm !== null && item.distanceKm !== undefined) {
          if (item.distanceKm > this.filters.radius) return false;
        }

        // Subcategory Filter
        const activeSubcats = Object.keys(this.filters.subcategories).filter(k => this.filters.subcategories[k]);
        if (activeSubcats.length > 0) {
          const hasMatchingSub = (item.subcategories || []).some((s: string) => activeSubcats.includes(s));
          if (!hasMatchingSub) return false;
        }

        if (this.filters.openNow && !item.isOpenNow) return false;
        if (this.filters.verifiedOnly && !item.isVerified) return false;

        return true;
      });

      // Apply user-selected sort
      this.applySortToResources();

      this.filteredLawyers = (this.lawyers || []).filter(lawyer => {
        if (!lawyer) return false;
        if (!this.filters.resourceTypes.Lawyer) return false;

        // Filter by radius
        if (lawyer.distanceKm !== null && lawyer.distanceKm !== undefined) {
          if (lawyer.distanceKm > this.filters.radius) return false;
        }

        // Gender Filter
        if (this.filters.lawyerGender !== 'Any' && lawyer.gender) {
          if (lawyer.gender.toLowerCase() !== this.filters.lawyerGender.toLowerCase()) return false;
        }

        // Consultation Fee Filter
        if (lawyer.consultationFee !== undefined && lawyer.consultationFee !== null) {
          if (lawyer.consultationFee > this.filters.maxConsultationFee) return false;
        }

        // Specialization (Subcategory) Filter
        const activeSubcats = Object.keys(this.filters.subcategories).filter(k => this.filters.subcategories[k]);
        if (activeSubcats.length > 0) {
          const hasMatchingSub = (lawyer.specializations || []).some((s: string) => activeSubcats.includes(s));
          if (!hasMatchingSub) return false;
        }

        const activeLangs = Object.keys(this.filters.languages).filter(k => (this.filters.languages as any)[k]);
        if (activeLangs.length > 0) {
          const speaks = (lawyer.languagesSpoken || []).some((l: string) =>
            activeLangs.some(al => l.toLowerCase().includes(al.toLowerCase()))
          );
          if (!speaks) return false;
        }

        if (this.filters.verifiedOnly && !lawyer.isVerified) return false;

        return true;
      });

      // Sort lawyers by distance (nearest first)
      this.filteredLawyers.sort((a, b) => {
        if (a.distanceKm === null || a.distanceKm === undefined) return 1;
        if (b.distanceKm === null || b.distanceKm === undefined) return -1;
        return a.distanceKm - b.distanceKm;
      });

      this.nationalAuthorities = this.filteredResources.filter((r: any) => r.isNationalAuthority === true);
      this.slsaResources = this.filteredResources.filter((r: any) => r.isStateAuthority === true);
      this.nonSlsaFilteredResources = this.filteredResources.filter((r: any) => !r.isStateAuthority && !r.isNationalAuthority);

      this.allResultsCount = this.filteredResources.length + this.filteredLawyers.length + (this.filters.resourceTypes.Helpline ? this.helplines.length : 0);
      this.updateMapMarkers();

      if (this.isFiltering) {
        if (this.filterTimeout) {
          clearTimeout(this.filterTimeout);
        }
        this.filterTimeout = setTimeout(() => {
          this.isFiltering = false;
          this.filterTimeout = null;
          this.cdr.markForCheck();
        }, 300);
      }
    } catch (err) {
      this.isFiltering = false;
      if (this.filterTimeout) {
        clearTimeout(this.filterTimeout);
        this.filterTimeout = null;
      }
      console.error('Error executing applyFilters():', err);
    }
  }

  private applySortToResources(): void {
    switch (this.resourceSortBy) {
      case 'nearest':
        // Default: group by type, then nearest first within each group
        const typeOrder: Record<string, number> = {
          'LegalAid': 0, 'Court': 1, 'GovernmentOffice': 2, 'PoliceStation': 2
        };
        this.filteredResources.sort((a, b) => {
          const typeA = typeOrder[a.type] ?? 99;
          const typeB = typeOrder[b.type] ?? 99;
          if (typeA !== typeB) return typeA - typeB;
          if (a.distanceKm == null) return 1;
          if (b.distanceKm == null) return -1;
          return a.distanceKm - b.distanceKm;
        });
        break;

      case 'az':
        this.filteredResources.sort((a, b) =>
          (a.name || '').localeCompare(b.name || '', 'en', { sensitivity: 'base' })
        );
        break;

      case 'verified':
        this.filteredResources.sort((a, b) => {
          const dateA = a.lastAuditDate ? new Date(a.lastAuditDate).getTime() : 0;
          const dateB = b.lastAuditDate ? new Date(b.lastAuditDate).getTime() : 0;
          return dateB - dateA; // Most recently verified first
        });
        break;

      case 'facilities':
        this.filteredResources.sort((a, b) => {
          const countFacilities = (r: any) => {
            const f = r.facilities;
            if (!f) return 0;
            return (f.hasEfiling ? 1 : 0) + (f.hasLADCS ? 1 : 0) +
              (f.hasVCRoom ? 1 : 0) + (f.hasLegalAidClinic ? 1 : 0) +
              (f.isWheelchairAccessible ? 1 : 0);
          };
          return countFacilities(b) - countFacilities(a);
        });
        break;
    }
  }

  // URL sync logic
  private syncFiltersFromUrl() {
    const params = this.route.snapshot.queryParams;
    if (params['radius']) this.filters.radius = Number(params['radius']);
    if (params['openNow']) this.filters.openNow = params['openNow'] === 'true';
    if (params['verified']) this.filters.verifiedOnly = params['verified'] === 'true';
    if (params['gender']) this.filters.lawyerGender = params['gender'];
    if (params['maxFee']) this.filters.maxConsultationFee = Number(params['maxFee']);
    if (params['types']) {
      const types = params['types'].split(',');
      Object.keys(this.filters.resourceTypes).forEach(k => {
        (this.filters.resourceTypes as any)[k] = types.includes(k);
      });
    }
    if (params['langs']) {
      const langs = params['langs'].split(',');
      Object.keys(this.filters.languages).forEach(k => {
        (this.filters.languages as any)[k] = langs.includes(k);
      });
    }
    if (params['subcats']) {
      const subcats = params['subcats'].split(',');
      this.filters.subcategories = {};
      subcats.forEach((s: string) => {
        this.filters.subcategories[s] = true;
      });
    }
  }

  private syncFiltersToUrl() {
    const typesCsv = Object.keys(this.filters.resourceTypes)
      .filter(k => (this.filters.resourceTypes as any)[k])
      .join(',');

    const langsCsv = Object.keys(this.filters.languages)
      .filter(k => (this.filters.languages as any)[k])
      .join(',');

    const subcatsCsv = Object.keys(this.filters.subcategories)
      .filter(k => this.filters.subcategories[k])
      .join(',');

    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        radius: this.filters.radius || null,
        types: typesCsv || null,
        openNow: this.filters.openNow ? 'true' : null,
        langs: langsCsv || null,
        verified: this.filters.verifiedOnly ? 'true' : null,
        gender: this.filters.lawyerGender !== 'Any' ? this.filters.lawyerGender : null,
        maxFee: this.filters.maxConsultationFee !== 3000 ? this.filters.maxConsultationFee : null,
        subcats: subcatsCsv || null
      },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  // Pagination getters & methods
  get paginatedResources(): any[] {
    const limit = this.resourcePage * this.itemsPerPage;
    return this.nonSlsaFilteredResources.slice(0, limit);
  }

  get paginatedLawyers(): any[] {
    const limit = this.lawyerPage * this.itemsPerPage;
    return this.filteredLawyers.slice(0, limit);
  }

  get hasMoreResults(): boolean {
    const resourceLimit = this.resourcePage * this.itemsPerPage;
    const lawyerLimit = this.lawyerPage * this.itemsPerPage;
    return this.nonSlsaFilteredResources.length > resourceLimit || this.filteredLawyers.length > lawyerLimit;
  }

  get remainingCount(): number {
    const resourceLimit = this.resourcePage * this.itemsPerPage;
    const lawyerLimit = this.lawyerPage * this.itemsPerPage;
    const resRem = Math.max(0, this.nonSlsaFilteredResources.length - resourceLimit);
    const lawRem = Math.max(0, this.filteredLawyers.length - lawyerLimit);
    return resRem + lawRem;
  }

  loadMoreResults() {
    this.resourcePage++;
    this.lawyerPage++;
    this.cdr.markForCheck();
  }

  // Eligibility Flow Check
  startEligibilityCheck() {
    this.freeAidService.startEligibilityCheck();
    this.cdr.markForCheck();
  }

  openFreeAidModal() {
    this.showFreeAidModal = true;
    document.body.style.overflow = 'hidden';
    this.cdr.markForCheck();
  }

  closeFreeAidModal() {
    this.showFreeAidModal = false;
    document.body.style.overflow = '';
    this.cdr.markForCheck();
  }

  submitEligibilityStepFromModal() {
    this.submitEligibilityStep();
    this.showFreeAidModal = false;
    document.body.style.overflow = '';
    this.cdr.markForCheck();
  }

  resetEligibilityCheckFromModal() {
    this.resetEligibilityCheck();
    this.showFreeAidModal = false;
    document.body.style.overflow = '';
    this.cdr.markForCheck();
  }

  submitEligibilityStep() {
    this.freeAidService.submitEligibilityStep(this.eligibilityAnswers);
    if (this.isFreeAidEligible) {
      this.filters.resourceTypes.Court = false;
      this.filters.resourceTypes.GovernmentOffice = false;
      this.filters.resourceTypes.Lawyer = false;
      this.filters.resourceTypes.LegalAid = true;
      this.activeTab = 'LegalAid';
      this.applyFilters();
    }
    this.cdr.markForCheck();
  }

  resetEligibilityCheck() {
    this.freeAidService.resetEligibilityCheck();
    this.filters.resourceTypes.Court = true;
    this.filters.resourceTypes.GovernmentOffice = true;
    this.filters.resourceTypes.Lawyer = true;
    this.filters.resourceTypes.LegalAid = true;
    this.activeTab = 'All';
    this.applyFilters();
    this.cdr.markForCheck();
  }

  setEligibilityStep(step: number) {
    this.freeAidService.setStep(step);
    this.cdr.markForCheck();
  }

  resetFilters() {
    this.filters = {
      radius: 50,
      resourceTypes: {
        LegalAid: true,
        Court: true,
        GovernmentOffice: true,
        Helpline: true,
        Lawyer: true
      },
      openNow: true,
      verifiedOnly: false,
      languages: {
        English: false,
        Hindi: false,
        Punjabi: false,
        Bengali: false
      },
      lawyerGender: 'Any',
      maxConsultationFee: 3000,
      subcategories: {} as Record<string, boolean>
    };
    this.applyFilters();
  }

  // Case Pack Storage
  checkOfflineCasePackStatus() {
    if (!this.activeCategory || !this.locationQuery) return;
    const key = `offline_casepack_${this.activeCategory.toLowerCase()}_${this.locationService.cleanAddress(this.locationQuery).toLowerCase()}`;
    this.isCasePackSaved = !!localStorage.getItem(key);
    this.cdr.markForCheck();
  }

  saveCasePackOffline() {
    if (!this.roadmap || !this.activeCategory || !this.locationQuery) return;
    const key = `offline_casepack_${this.activeCategory.toLowerCase()}_${this.locationService.cleanAddress(this.locationQuery).toLowerCase()}`;
    const payload = {
      category: this.activeCategory,
      location: this.locationQuery,
      roadmap: this.roadmap,
      helplines: this.helplines,
      resources: this.filteredResources.slice(0, 8),
      savedAt: new Date().toISOString()
    };
    localStorage.setItem(key, JSON.stringify(payload));
    this.isCasePackSaved = true;
    this.cdr.markForCheck();
    this.snackbar.show('Case Pack saved successfully to your offline library! You can access it anytime from this browser.', 'success');
  }

  removeOfflineCasePack() {
    if (!this.activeCategory || !this.locationQuery) return;
    const key = `offline_casepack_${this.activeCategory.toLowerCase()}_${this.locationService.cleanAddress(this.locationQuery).toLowerCase()}`;
    localStorage.removeItem(key);
    this.isCasePackSaved = false;
    this.cdr.markForCheck();
    this.snackbar.show('Case Pack removed from your offline library.', 'info');
  }

  downloadCasePack() {
    this.showCasePackPreviewModal = true;
    this.cdr.markForCheck();
  }

  triggerPrintDownload() {
    this.showCasePackPreviewModal = false;
    this.cdr.markForCheck();

    setTimeout(() => {
      this.executePrintProcess();
    }, 300);
  }

  executePrintProcess() {
    const documentChecklistHtml = (this.roadmap?.documents || []).map((d: string) => `
      <div style="padding:6px 0;border-bottom:1px solid #f1f5f9;display:flex;align-items:center;gap:8px">
        ${this.printService.getSvg('checkbox', { size: 13, color: '#475569' })}
        <span style="font-size:11px;color:#334155">${this.printService.escapeHtml(d)}</span>
      </div>
    `).join('');

    const actionStepsHtml = (this.roadmap?.steps || []).map((s: any, i: number) => `
      <div style="margin-bottom:12px;padding:10px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc">
        <div style="font-weight:700;font-size:12px;color:#1e3a8a;margin-bottom:3px">Step ${i + 1}: ${this.printService.escapeHtml(s.title)}</div>
        <p style="margin:0;color:#475569;font-size:11px;line-height:1.5">${this.printService.escapeHtml(s.detail)}</p>
      </div>
    `).join('');

    const nearbyCardsHtml = this.printService.buildResourceCards(this.filteredResources.slice(0, 4));

    let contentHtml = '';
    if (actionStepsHtml) {
      contentHtml += this.printService.buildSection('Personalized Legal Roadmap', actionStepsHtml, `${(this.roadmap?.steps || []).length} Steps`);
    }
    if (documentChecklistHtml) {
      contentHtml += this.printService.buildSection('Required Documents Checklist', documentChecklistHtml, 'Mandatory Checklist');
    }
    if (nearbyCardsHtml) {
      contentHtml += this.printService.buildSection('Nearby Verified Support Contacts', nearbyCardsHtml, 'Immediate Assistance');
    }
    if (this.roadmap?.lokAdalatGuidance) {
      contentHtml += this.printService.buildSection('Lok Adalat / ADR Advisory', `<p style="font-size:11px;color:#475569;line-height:1.6">${this.printService.escapeHtml(this.roadmap.lokAdalatGuidance)}</p>`);
    }

    this.printService.print({
      title: `Offline Legal Case Pack — ${this.activeCategory || 'Legal Aid'}`,
      subtitle: `Location Scope: ${this.locationQuery || 'All India'} • Generated Offline Resource Dossier`,
      content: contentHtml,
      sealText: 'Official LegalConnect Case Pack • Citizen Legal Aid',
      accentColor: '#1e40af',
      extraMeta: [
        { label: 'Matter Category', value: this.activeCategory || 'General' },
        { label: 'Target Location', value: this.locationQuery || 'National' },
      ],
    });
  }

  // Speech synthesis narrator
  speakText(textKey: string, textToSpeak: string, langCode: 'en' | 'hi') {
    if (!('speechSynthesis' in window)) {
      this.snackbar.show('Your browser does not support voice narration.', 'error');
      return;
    }

    if (this.isSpeaking && this.speakingTextKey === textKey) {
      this.stopSpeaking();
      return;
    }

    this.stopSpeaking();

    const utterance = new SpeechSynthesisUtterance(textToSpeak);
    utterance.lang = langCode === 'hi' ? 'hi-IN' : 'en-IN';

    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find(v => v.lang.startsWith(langCode));
    if (voice) utterance.voice = voice;

    utterance.onend = () => {
      this.zone.run(() => {
        this.isSpeaking = false;
        this.speakingTextKey = null;
        this.cdr.markForCheck();
      });
    };

    utterance.onerror = (e) => {
      console.error('Speech synthesis error', e);
      this.zone.run(() => {
        this.isSpeaking = false;
        this.speakingTextKey = null;
        this.cdr.markForCheck();
      });
    };

    this.isSpeaking = true;
    this.speakingTextKey = textKey;
    setTimeout(() => {
      if (this.speakingTextKey === textKey) {
        window.speechSynthesis.speak(utterance);
      }
    }, 100);
    this.cdr.markForCheck();
  }

  stopSpeaking() {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.isSpeaking = false;
    this.speakingTextKey = null;
    this.cdr.markForCheck();
  }

  // QR Code Modal
  openQrModal(item: any) {
    this.qrModalItem = item;
    this.showQrModal = true;
    this.cdr.markForCheck();
  }

  closeQrModal() {
    this.showQrModal = false;
    this.qrModalItem = null;
    this.cdr.markForCheck();
  }

  goToLawyerDetail(lawyerId: string) {
    this.router.navigate(['/lawyers', lawyerId]);
  }

  shareViaWhatsApp(resource: any) {
    let text = `*Legal Support Contact Details*\n\n`;
    text += `*Name:* ${resource.name}\n`;
    if (resource.type) text += `*Type:* ${resource.type}\n`;
    if (resource.contactNumber) text += `*Phone:* ${resource.contactNumber}\n`;
    if (resource.address) text += `*Address:* ${resource.address}\n`;
    if (resource.coordinates) {
      text += `*Directions:* https://www.google.com/maps/dir/?api=1&destination=${resource.coordinates.lat},${resource.coordinates.lng}\n`;
    }
    text += `\n_Shared via LegalConnect Find-Help Portal_`;

    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
  }

  setViewMode(mode: 'split' | 'list' | 'map') {
    this.activeViewMode = mode;
    this.cdr.markForCheck();
    setTimeout(() => {
      const container = document.getElementById('google-map-container');
      if (this.freeMap) {
        if (!container) {
          this.clearMapMarkers();
          this.freeMap.destroy();
          this.freeMap = null;
        } else {
          this.freeMap.resize();
          this.freeMap.setCenter(this.mapCenter[0], this.mapCenter[1]);
        }
        return;
      }

      if (this.map && (!container || !document.body.contains(this.map.getDiv()))) {
        this.clearMapMarkers();
        this.map = null;
      }
      if (this.map && this.mapsLoader.canUseGoogle()) {
        google.maps.event.trigger(this.map, 'resize');
        this.map.setCenter({ lat: this.mapCenter[0], lng: this.mapCenter[1] });
      } else if (this.showMap && !this.map && !this.freeMap) {
        this.initMap();
      }
    }, 100);
  }

  get showMap() {
    if (this.isMobile) {
      return this.activeViewMode === 'map';
    }
    return this.activeViewMode === 'split' || this.activeViewMode === 'map';
  }

  get showList() {
    if (this.isMobile) {
      return this.activeViewMode === 'list' || this.activeViewMode === 'split';
    }
    return this.activeViewMode === 'split' || this.activeViewMode === 'list';
  }

  openDirections(lat: number, lng: number) {
    const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    window.open(url, '_blank');
  }

  initMap() {
    if (this.isDestroyed || !this.showMap) return;
    const mapEl = document.getElementById('google-map-container');
    if (!mapEl) {
      setTimeout(() => this.initMap(), 100);
      return;
    }

    this.mapsLoader.load().then((ready) => {
      if (this.isDestroyed) return;
      if (!ready || !this.mapsLoader.canUseGoogle()) {
        void this.initFreeMap(mapEl);
        return;
      }

      const latLng = { lat: this.mapCenter[0], lng: this.mapCenter[1] };

      if (this.map) {
        try {
          if (document.getElementById('google-map-container') && document.body.contains(this.map.getDiv())) {
            this.map.setCenter(latLng);
            this.map.setZoom(this.getZoomLevel());
            this.updateMapMarkers();
            this.isMapReady = true;
            this.cdr.markForCheck();
            return;
          } else {
            this.clearMapMarkers();
            this.map = null;
          }
        } catch {
          this.clearMapMarkers();
          this.map = null;
        }
      }

      try {
        this.map = new google.maps.Map(mapEl, {
          center: latLng,
          zoom: this.getZoomLevel(),
          disableDefaultUI: this.isMobile,
          zoomControl: !this.isMobile,
          mapTypeControl: false,
          scaleControl: true,
          streetViewControl: false,
          rotateControl: false,
          fullscreenControl: false
        });

        this.stopMapWatcher?.();
        this.stopMapWatcher = this.mapsLoader.watchMapContainer(mapEl, () => {
          this.zone.run(() => void this.switchToFreeMap());
        });

        google.maps.event.addListenerOnce(this.map, 'idle', () => {
          this.isMapReady = true;
          this.cdr.markForCheck();
        });

        // 3-second fallback to prevent getting stuck in skeleton loader
        setTimeout(() => {
          if (!this.isMapReady) {
            this.isMapReady = true;
            this.cdr.markForCheck();
          }
        }, 3000);

        this.mapThemeUnregister?.();
        this.mapThemeUnregister = this.themeService.registerMap(this.map, () => this.isSatelliteView);

        this.updateMapMarkers();
        this.cdr.markForCheck();
      } catch {
        void this.switchToFreeMap();
      }
    }).catch(() => {
      if (!this.isDestroyed) {
        void this.initFreeMap(mapEl);
      }
    });
  }

  private async switchToFreeMap(): Promise<void> {
    if (this.isSwitchingToFree || this.isDestroyed || this.freeMap) return;
    this.isSwitchingToFree = true;
    this.stopMapWatcher?.();
    this.mapThemeUnregister?.();
    this.clearMapMarkers();
    this.map = null;
    const mapEl = document.getElementById('google-map-container');
    if (mapEl) {
      await this.initFreeMap(mapEl);
    } else {
      this.isMapReady = true;
      this.cdr.markForCheck();
    }
    this.isSwitchingToFree = false;
  }

  private async initFreeMap(mapEl: HTMLElement): Promise<void> {
    if (this.isDestroyed) return;
    if (this.freeMap) {
      this.freeMap.setCenter(this.mapCenter[0], this.mapCenter[1], this.getZoomLevel());
      this.updateMapMarkers();
      this.isMapReady = true;
      this.cdr.markForCheck();
      return;
    }

    try {
      this.freeMap = await this.freeMapEngine.createMap(mapEl, {
        center: this.mapCenter,
        zoom: this.getZoomLevel(),
        isDark: this.themeService.isDarkMode(),
        isSatellite: this.isSatelliteView,
        showZoomControl: !this.isMobile
      });

      if (this.isDestroyed) {
        this.freeMap.destroy();
        this.freeMap = null;
        return;
      }

      this.mapThemeUnregister?.();
      this.mapThemeUnregister = this.themeService.registerMap(this.freeMap, () => this.isSatelliteView);

      this.freeMap.onReady(() => {
        this.isMapReady = true;
        this.cdr.markForCheck();
      });

      setTimeout(() => {
        if (!this.isMapReady) {
          this.isMapReady = true;
          this.cdr.markForCheck();
        }
      }, 5800);

      this.updateMapMarkers();
      this.cdr.markForCheck();
    } catch (err) {
      this.isMapReady = true;
      this.cdr.markForCheck();
      console.error('Free map fallback failed to initialize', err);
    }
  }

  setMapLayer() {
    const activeMap = this.freeMap || this.map;
    this.themeService.applyMapTheme(activeMap, this.isSatelliteView);
  }

  toggleSatelliteView() {
    this.isSatelliteView = !this.isSatelliteView;
    this.setMapLayer();
  }

  getZoomLevel(): number {
    const r = this.filters.radius;
    if (r <= 2) return 14;
    if (r <= 5) return 13;
    if (r <= 10) return 12;
    return 11;
  }

  clearMapMarkers() {
    this.markers.forEach(m => {
      try { m.setMap(null); } catch { }
    });
    this.markers = [];
    this.markersMap.clear();
    this.infoWindowsMap.clear();
    if (this.userMarker) {
      try { this.userMarker.setMap(null); } catch { }
      this.userMarker = null;
    }

    this.freeMarkersMap.forEach(m => m.remove());
    this.freeMarkersMap.clear();
    this.freeClusterPoints = [];
    this.freeMap?.clearClusteredPoints();
    if (this.freeUserMarker) {
      this.freeUserMarker.remove();
      this.freeUserMarker = null;
    }
  }

  private getMarkerSvg(type: string): string {
    let pinColor = '#9333ea';
    let iconPath = `<path d="M12 6.2v4.5M12 13.2h.01" stroke="white" stroke-width="2" stroke-linecap="round" />`;

    if (type === 'User') {
      pinColor = '#10b981';
      iconPath = `<circle cx="12" cy="9.2" r="3.2" fill="white" />`;
    } else if (type === 'Court') {
      pinColor = '#2563eb';
      iconPath = `<path d="M7 9.2h10M12 6.2v8M9.5 14.2a2.5 2.5 0 01-5 0M19.5 14.2a2.5 2.5 0 01-5 0" stroke="white" stroke-width="1.2" stroke-linecap="round" fill="none"/>`;
    } else if (type === 'GovernmentOffice' || type === 'PoliceStation') {
      pinColor = '#f97316';
      iconPath = `<path d="M12 5.2l5 2.5v4.5c0 3.1-2.1 6-5 6.8-2.9-.8-5-3.7-5-6.8V7.7l5-2.5z" stroke="white" stroke-width="1.2" fill="none" stroke-linejoin="round" />`;
    } else if (type === 'Lawyer') {
      pinColor = '#d97706';
      iconPath = `<path d="M12 7.2a2 2 0 100 4 2 2 0 000-4zM6 16.2c0-2 3-3.5 6-3.5s6 1.5 6 3.5" stroke="white" stroke-width="1.2" fill="none" stroke-linecap="round" />`;
    }

    return `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="34" height="34">
        <path fill="${pinColor}" stroke="#ffffff" stroke-width="1.5" d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 12 7 12s7-6.75 7-12c0-3.87-3.13-7-7-7z" />
        <circle cx="12" cy="9.2" r="5" fill="${pinColor}" />
        ${iconPath}
      </svg>
    `.trim();
  }

  getMarkerIcon(type: string): any {
    if (!this.mapsLoader.canUseGoogle()) return null;
    const svg = this.getMarkerSvg(type);
    return {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new google.maps.Size(34, 34),
      anchor: new google.maps.Point(17, 34)
    };
  }

  private buildInfoWindowContent(opts: {
    title: string;
    subtitle?: string;
    tag?: string;
    tagColor?: string;
    address?: string;
    extra?: string;
  }): string {
    const isDark = document.documentElement.classList.contains('dark');
    const titleColor = isDark ? '#f1f5f9' : '#0f172a';
    const subColor = isDark ? '#94a3b8' : '#64748b';
    const addrColor = isDark ? '#cbd5e1' : '#475569';
    const tagBg = isDark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.06)';
    return `
      <div style="
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        padding: 8px 11px 9px;
        width: 220px;
      ">
        <div style="font-size:13px; font-weight:700; color:${titleColor}; line-height:1.35; margin-bottom:${opts.tag ? '5px' : '0'};">${opts.title}</div>
        ${opts.tag ? `<div style="margin-bottom:${opts.address || opts.subtitle ? '4px' : '0'};"><span style="font-size:10px; font-weight:700; color:${opts.tagColor || subColor}; background:${tagBg}; border-radius:4px; padding:2px 7px; white-space:nowrap;">${opts.tag}</span></div>` : ''}
        ${opts.subtitle ? `<div style="font-size:11px; color:${subColor}; margin-top:2px; line-height:1.4;">${opts.subtitle}</div>` : ''}
        ${opts.address ? `<div style="font-size:11px; color:${addrColor}; line-height:1.4; margin-top:2px;">${opts.address}</div>` : ''}
        ${opts.extra ? `<div style="font-size:11px; color:${subColor}; margin-top:3px;">${opts.extra}</div>` : ''}
      </div>
    `;
  }

  private openMarkerPopup(infoWindow: any, marker: any) {
    if (this.openInfoWindow) {
      try { this.openInfoWindow.close(); } catch (_) { }
    }
    infoWindow.open(this.map, marker);
    this.openInfoWindow = infoWindow;
  }

  private getEffectiveUserCoords(): { lat: number; lng: number; isGpsUsed: boolean } {
    let lat = this.mapCenter[0];
    let lng = this.mapCenter[1];
    let isGpsUsed = false;

    if (this.userGpsLat !== null && this.userGpsLat !== undefined &&
      this.userGpsLng !== null && this.userGpsLng !== undefined) {
      const gpsToCenterDist = this.calculateDistance(
        this.userGpsLat,
        this.userGpsLng,
        this.mapCenter[0],
        this.mapCenter[1]
      );
      if (gpsToCenterDist <= 80) {
        lat = this.userGpsLat;
        lng = this.userGpsLng;
        isGpsUsed = true;
      }
    }

    return { lat, lng, isGpsUsed };
  }

  private buildMapItems(userLat: number, userLng: number): Map<string, { lat: number; lng: number; title: string; type: string; details: any }> {
    const newItemsMap = new Map<string, { lat: number; lng: number; title: string; type: string; details: any }>();

    if (this.activeResultsTab === 'roadmap' || this.activeResultsTab === 'nearby') {
      (this.filteredResources || []).forEach(res => {
        if (res && res.coordinates && typeof res.coordinates.lat === 'number' && typeof res.coordinates.lng === 'number') {
          newItemsMap.set(res._id, {
            lat: res.coordinates.lat,
            lng: res.coordinates.lng,
            title: res.name || 'Resource',
            type: res.type,
            details: res
          });
        }
      });
    }

    if (this.activeResultsTab === 'lawyers') {
      (this.filteredLawyers || []).forEach((lawyer, i) => {
        if (lawyer) {
          const offsetLat = (Math.sin(i) * 0.015) + 0.005;
          const offsetLng = (Math.cos(i) * 0.015) - 0.005;
          newItemsMap.set(lawyer._id, {
            lat: userLat + offsetLat,
            lng: userLng + offsetLng,
            title: lawyer.name || 'Lawyer',
            type: 'Lawyer',
            details: lawyer
          });
        }
      });
    }

    return newItemsMap;
  }

  private buildItemInfoContent(item: { type: string; details: any }): string {
    if (item.type === 'Lawyer') {
      const lawyer = item.details;
      return this.buildInfoWindowContent({
        title: lawyer.name || 'Lawyer',
        tag: `Rating: ${lawyer.rating ? lawyer.rating + ' / 5.0' : 'N/A'}`,
        tagColor: '#d97706',
        subtitle: (lawyer.specializations && lawyer.specializations[0]) || '',
        extra: `Consultation: ₹${lawyer.consultationFee || 0}`
      });
    }
    const res = item.details;
    return this.buildInfoWindowContent({
      title: res.name || 'Resource',
      tag: `${res.type || ''}${res.operatingHours ? ' · ' + res.operatingHours : ''}`,
      tagColor: res.type === 'Court' ? '#2563eb' : res.type === 'GovernmentOffice' ? '#f97316' : '#9333ea',
      address: res.address || ''
    });
  }

  updateMapMarkers() {
    if (this.freeMap) {
      this.updateFreeMapMarkers();
      return;
    }
    if (!this.map || !this.mapsLoader.canUseGoogle()) return;

    try {
      const { lat: userLat, lng: userLng, isGpsUsed } = this.getEffectiveUserCoords();

      if (!this.userMarker) {
        this.userMarker = new google.maps.Marker({
          position: { lat: userLat, lng: userLng },
          map: this.map,
          title: isGpsUsed ? 'Your Location' : (this.locationQuery || 'Search Center'),
          icon: this.getMarkerIcon('User'),
          zIndex: 999
        });
        const userInfoContent = this.buildInfoWindowContent({
          title: isGpsUsed ? 'Your Location' : (this.locationQuery || 'Search Center'),
          tag: isGpsUsed ? 'You are here' : 'Search Center',
          tagColor: '#10b981'
        });
        const userPopup = new google.maps.InfoWindow({ content: userInfoContent, disableAutoPan: false });
        this.userMarker.addListener('click', () => this.openMarkerPopup(userPopup, this.userMarker));
        this.userMarker.addListener('mouseover', () => this.openMarkerPopup(userPopup, this.userMarker));
      } else {
        this.userMarker.setPosition({ lat: userLat, lng: userLng });
        this.userMarker.setTitle(isGpsUsed ? 'Your Location' : (this.locationQuery || 'Search Center'));
      }

      const newItemsMap = this.buildMapItems(userLat, userLng);

      this.markersMap.forEach((marker, id) => {
        if (!newItemsMap.has(id)) {
          marker.setMap(null);
          this.markersMap.delete(id);
          this.infoWindowsMap.delete(id);
          const idx = this.markers.indexOf(marker);
          if (idx > -1) {
            this.markers.splice(idx, 1);
          }
        }
      });

      newItemsMap.forEach((item, id) => {
        if (!this.markersMap.has(id)) {
          const marker = new google.maps.Marker({
            position: { lat: item.lat, lng: item.lng },
            map: this.map,
            title: item.title,
            icon: this.getMarkerIcon(item.type)
          });

          const infoContent = this.buildItemInfoContent(item);
          const infoWindow = new google.maps.InfoWindow({ content: infoContent, disableAutoPan: false });
          marker.addListener('click', () => {
            this.openMarkerPopup(infoWindow, marker);
            this.scrollToResourceCard(id);
          });
          marker.addListener('mouseover', () => this.openMarkerPopup(infoWindow, marker));

          this.markers.push(marker);
          this.markersMap.set(id, marker);
          this.infoWindowsMap.set(id, infoWindow);
        }
      });

      this.fitAllMarkers();
    } catch (err) {
      console.error('Error executing updateMapMarkers():', err);
    }
  }

  private updateFreeMapMarkers(): void {
    if (!this.freeMap) return;
    try {
      const { lat: userLat, lng: userLng, isGpsUsed } = this.getEffectiveUserCoords();

      if (!this.freeUserMarker) {
        const userPopup = this.buildInfoWindowContent({
          title: isGpsUsed ? 'Your Location' : (this.locationQuery || 'Search Center'),
          tag: isGpsUsed ? 'You are here' : 'Search Center',
          tagColor: '#10b981'
        });
        this.freeUserMarker = this.freeMap.addMarker({
          lat: userLat,
          lng: userLng,
          title: isGpsUsed ? 'Your Location' : (this.locationQuery || 'Search Center'),
          html: this.getMarkerSvg('User'),
          iconSize: [34, 34],
          iconAnchor: [17, 34],
          zIndex: 999,
          popupHtml: userPopup,
          openPopupOnHover: true
        });
      } else {
        this.freeUserMarker.setPosition(userLat, userLng);
      }

      const newItemsMap = this.buildMapItems(userLat, userLng);
      const useClustering = newItemsMap.size > 30;

      if (useClustering) {
        // Dense results (> 30): render via MapLibre 60fps GPU GeoJSON clustering
        this.freeMarkersMap.forEach(marker => marker.remove());
        this.freeMarkersMap.clear();

        const clusterItems: ClusterPointItem[] = [];
        newItemsMap.forEach((item, id) => {
          clusterItems.push({
            id,
            lat: item.lat,
            lng: item.lng,
            color: this.getTypePinColor(item.type),
            title: item.title,
            popupHtml: this.buildItemInfoContent(item),
            category: item.type
          });
        });
        this.freeClusterPoints = clusterItems;
        this.freeMap.setClusteredPoints(clusterItems, (pt) => {
          this.zone.run(() => this.scrollToResourceCard(pt.id));
        });
      } else {
        // Focused results (<= 30): individual rich SVG markers with hover popup & bounce animation
        this.freeClusterPoints = [];
        this.freeMap.clearClusteredPoints();

        this.freeMarkersMap.forEach((marker, id) => {
          if (!newItemsMap.has(id)) {
            marker.remove();
            this.freeMarkersMap.delete(id);
          }
        });

        newItemsMap.forEach((item, id) => {
          if (!this.freeMarkersMap.has(id)) {
            const infoContent = this.buildItemInfoContent(item);
            const handle = this.freeMap!.addMarker({
              lat: item.lat,
              lng: item.lng,
              title: item.title,
              html: this.getMarkerSvg(item.type),
              iconSize: [34, 34],
              iconAnchor: [17, 34],
              popupHtml: infoContent,
              openPopupOnHover: true,
              onClick: () => {
                this.zone.run(() => this.scrollToResourceCard(id));
              }
            });
            this.freeMarkersMap.set(id, handle);
          }
        });
      }

      this.fitAllMarkers();
    } catch (err) {
      console.error('Error updating free map markers:', err);
    }
  }

  scrollToResourceCard(id: string) {
    this.highlightedResourceId = id;
    this.cdr.markForCheck();

    setTimeout(() => {
      const element = document.getElementById(`resource-card-${id}`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 100);

    setTimeout(() => {
      if (this.highlightedResourceId === id) {
        this.highlightedResourceId = null;
        this.cdr.markForCheck();
      }
    }, 3000);
  }

  private getTypePinColor(type: string): string {
    if (type === 'User') return '#10b981';
    if (type === 'Court') return '#2563eb';
    if (type === 'GovernmentOffice' || type === 'PoliceStation') return '#f97316';
    if (type === 'Lawyer') return '#d97706';
    return '#9333ea';
  }

  highlightResource(id: string) {
    if (this.freeMap) {
      const handle = this.freeMarkersMap.get(id);
      if (handle) {
        const pos = handle.getPosition();
        this.freeMap.panTo(pos.lat, pos.lng);
        handle.bounce();
        handle.openPopup();
        return;
      }
      const clusterMatch = this.freeClusterPoints.find((p) => p.id === id);
      if (clusterMatch) {
        this.freeMap.panTo(clusterMatch.lat, clusterMatch.lng, 14);
      }
      return;
    }

    if (!this.map || !this.mapsLoader.canUseGoogle()) return;

    const marker = this.markersMap.get(id);
    const infoWindow = this.infoWindowsMap.get(id);

    if (marker) {
      this.map.panTo(marker.getPosition());
      marker.setAnimation(google.maps.Animation.BOUNCE);
      setTimeout(() => marker.setAnimation(null), 1400);

      if (infoWindow) {
        this.openMarkerPopup(infoWindow, marker);
      }
    }
  }

  clearHighlightResource(id: string) { }

  fitAllMarkers() {
    const { lat: userLat, lng: userLng } = this.getEffectiveUserCoords();

    if (this.freeMap) {
      const points: Array<{ lat: number; lng: number }> = [{ lat: userLat, lng: userLng }];
      if (this.freeClusterPoints.length > 0) {
        this.freeClusterPoints.forEach((p) => points.push({ lat: p.lat, lng: p.lng }));
      } else {
        this.freeMarkersMap.forEach((m) => points.push(m.getPosition()));
      }
      if (points.length > 2) {
        this.freeMap.fitBounds(points, { top: 60, right: 24, bottom: 24, left: 24 }, 14);
      } else {
        this.freeMap.setCenter(userLat, userLng, 14);
      }
      return;
    }

    if (!this.map || !this.mapsLoader.canUseGoogle()) return;

    const bounds = new google.maps.LatLngBounds();
    bounds.extend({ lat: userLat, lng: userLng });
    this.markers.forEach(m => { const pos = m.getPosition(); if (pos) bounds.extend(pos); });
    if (this.markers.length > 1) {
      this.map.fitBounds(bounds, { top: 60, right: 24, bottom: 24, left: 24 });
    } else {
      this.map.setCenter({ lat: userLat, lng: userLng });
      this.map.setZoom(14);
    }
  }

  recenterMap() {
    const { lat: userLat, lng: userLng } = this.getEffectiveUserCoords();

    if (this.freeMap) {
      this.freeMap.panTo(userLat, userLng, 14);
      return;
    }

    if (!this.map || !this.mapsLoader.canUseGoogle()) return;
    this.map.panTo({ lat: userLat, lng: userLng });
    this.map.setZoom(14);
  }

  get activeFiltersCount(): number {
    let count = 0;
    if (this.filters.radius !== 50) count++;
    if (!this.filters.openNow) count++;
    if (this.filters.verifiedOnly) count++;
    if (this.filters.lawyerGender !== 'Any') count++;
    if (this.filters.maxConsultationFee !== 3000) count++;

    // Resource Types (defaults to all checked)
    const uncheckedTypes = Object.keys(this.filters.resourceTypes).filter(
      k => !this.filters.resourceTypes[k as keyof typeof this.filters.resourceTypes]
    );
    if (uncheckedTypes.length > 0) count++;

    // Languages (defaults to all unchecked)
    const checkedLangs = Object.keys(this.filters.languages).filter(
      k => (this.filters.languages as any)[k]
    );
    if (checkedLangs.length > 0) count++;

    // Subcategories (defaults to empty/unchecked)
    const checkedSubcats = Object.keys(this.filters.subcategories).filter(
      k => this.filters.subcategories[k]
    );
    if (checkedSubcats.length > 0) count++;

    return count;
  }

  trackByIndex(index: number): number {
    return index;
  }

  trackByResourceId(_: number, res: any): string {
    return res._id;
  }

  trackByLawyerId(_: number, lawyer: any): string {
    return lawyer._id;
  }

  trackByHelplineId(_: number, phone: any): string {
    return phone._id || phone.number;
  }
}
