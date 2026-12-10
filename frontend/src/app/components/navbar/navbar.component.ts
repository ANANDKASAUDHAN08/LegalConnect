import { Component, HostListener, OnInit, OnDestroy, ChangeDetectorRef, NgZone, ChangeDetectionStrategy } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { AsyncPipe, NgClass, NgIf, NgForOf, UpperCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { ThemeService } from '../../services/theme.service';
import { NotificationService } from '../../services/notification.service';
import { SnackbarService } from '../../services/snackbar.service';
import { LocationService } from '../../services/location.service';
import { MobileMenuComponent } from '../mobile-menu/mobile-menu.component';
import { UserProfileMenuComponent } from '../user-profile-menu/user-profile-menu.component';
import { TooltipDirective } from '../../directives/tooltip.directive';
import { NAV_DROPDOWN_DIRECTIVES } from '../../directives/nav-dropdown.directive';
import { LocationMapModalComponent } from '../location-map-modal/location-map-modal.component';
import { IconComponent } from '../icon/icon.component';
import { LogoComponent } from '../logo/logo.component';
import { Subscription } from 'rxjs';
import { ScrollService } from '../../services/scroll.service';
import { NavigationEnd } from '@angular/router';
import { filter } from 'rxjs/operators';

import { PwaInstallService } from '../../services/pwa-install.service';
import { SystemAnnouncementService } from '../../services/system-announcement.service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { GoogleMapsLoaderService } from '../../services/google-maps-loader.service';
import { FreePlacesAutocompleteService, FreeAutocompleteHandle } from '../../services/free-places-autocomplete.service';
import { MediaUrlPipe } from '../../pipes/media-url.pipe';
import { LegalService } from '../../services/legal.service';

export interface SubtitleItem {
  text: string;
  icon: 'dot' | 'zap' | 'scale' | 'map-pin' | null;
  colorClass: string;
}

declare var google: any;

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [
    RouterLink,
    RouterLinkActive,
    AsyncPipe,
    NgClass,
    NgIf,
    NgForOf,
    UpperCasePipe,
    FormsModule,
    MobileMenuComponent,
    UserProfileMenuComponent,
    TooltipDirective,
    NAV_DROPDOWN_DIRECTIVES,
    LocationMapModalComponent,
    IconComponent,
    LogoComponent,
    MediaUrlPipe
  ],
  templateUrl: './navbar.component.html',
  styleUrls: ['./navbar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NavbarComponent implements OnInit, OnDestroy {
  menuOpen = false;
  isScrolled = false;
  avatarImageFailed = false;
  showNavbar = true;
  scrollPercentage = 0;
  showProgressBar = false;

  // Location Selection state
  dropdownOpen = false;
  activeLocation = 'New Delhi';
  isLocationEstimated = true;
  searchQuery = '';

  // GPS detecting states (for pill text)
  isDetecting = false;
  detectingText = '';

  // Map modal state
  showMapModal = false;

  // Approach B: 3D Vertical Rotating Carousel for Mobile Subtitle Ticker (Dynamic Option C: Hybrid)
  liveStatusSubtitles: SubtitleItem[] = [
    { text: 'Legal help, simplified.', icon: null, colorClass: 'text-blue-600 dark:text-blue-400' },
    { text: 'Verified Advocates Active', icon: 'dot', colorClass: 'text-emerald-600 dark:text-emerald-400' },
    { text: 'Legal Aid & Courts Active', icon: 'scale', colorClass: 'text-indigo-600 dark:text-indigo-400' },
    { text: '24/7 Emergency Aid Active', icon: 'zap', colorClass: 'text-amber-600 dark:text-amber-400' }
  ];
  currentSubtitleIndex = 0;
  currentSubtitle: SubtitleItem = this.liveStatusSubtitles[0];
  prevSubtitle: SubtitleItem | null = null;
  isSubtitleAnimating = false;
  private subtitleTimer: any = null;
  private subtitleAnimTimer: any = null;
  private statsSub?: Subscription;

  // Sync / Network state
  syncStatus: 'synced' | 'syncing' | 'offline' = navigator.onLine ? 'synced' : 'offline';
  private syncTimeout: any = null;

  private locationSub!: Subscription;
  private scrollSub!: Subscription;
  private routerSub!: Subscription;
  private freeAutocomplete: FreeAutocompleteHandle | null = null;
  private stopPlacesWatcher: (() => void) | null = null;

  constructor(
    public auth: AuthService,
    public themeService: ThemeService,
    public notificationService: NotificationService,
    public pwaInstall: PwaInstallService,
    public systemAnnouncements: SystemAnnouncementService,
    private snackbar: SnackbarService,
    public router: Router,
    private locationService: LocationService,
    private cdr: ChangeDetectorRef,
    private zone: NgZone,
    private scrollService: ScrollService,
    private commandPaletteService: CommandPaletteService,
    private mapsLoader: GoogleMapsLoaderService,
    private freeAutocompleteService: FreePlacesAutocompleteService,
    private legalService: LegalService
  ) { }

  ngOnInit() {
    this.locationSub = this.locationService.activeLocation$.subscribe(loc => {
      this.activeLocation = loc;
      this.loadLivePlatformStats(loc);
      this.cdr.markForCheck();
    });
    this.locationSub.add(
      this.locationService.isEstimated$.subscribe(est => {
        this.isLocationEstimated = est;
        this.cdr.markForCheck();
      })
    );

    // Subscribe to ScrollService events
    this.scrollSub = this.scrollService.isScrolled$.subscribe(scrolled => {
      this.isScrolled = scrolled;
      this.cdr.markForCheck();
    });

    this.scrollSub.add(
      this.scrollService.scrollPercentage$.subscribe(pct => {
        this.scrollPercentage = pct;
        this.cdr.markForCheck();
      })
    );

    // Track active route changes to show/hide reading progress bar
    this.updateProgressBarVisibility(this.router.url);
    this.routerSub = this.router.events.pipe(
      filter(event => event instanceof NavigationEnd)
    ).subscribe((event: any) => {
      this.updateProgressBarVisibility(event.urlAfterRedirects || event.url);
      this.menuOpen = false;
    });

    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);

    // Approach B: 3D Vertical Rotating Carousel (cycles smoothly every 4 seconds)
    if (typeof window !== 'undefined') {
      this.subtitleTimer = setInterval(() => {
        this.prevSubtitle = this.currentSubtitle;
        this.currentSubtitleIndex = (this.currentSubtitleIndex + 1) % this.liveStatusSubtitles.length;
        this.currentSubtitle = this.liveStatusSubtitles[this.currentSubtitleIndex];
        this.isSubtitleAnimating = true;
        this.cdr.markForCheck();

        if (this.subtitleAnimTimer) clearTimeout(this.subtitleAnimTimer);
        this.subtitleAnimTimer = setTimeout(() => {
          this.isSubtitleAnimating = false;
          this.prevSubtitle = null;
          this.cdr.markForCheck();
        }, 530);
      }, 4000);
    }
  }

  private onOnline = () => {
    this.syncStatus = 'syncing';
    this.cdr.markForCheck();
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
    this.syncTimeout = setTimeout(() => {
      this.syncStatus = 'synced';
      this.cdr.markForCheck();
    }, 1800);
  };

  private onOffline = () => {
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
    this.syncStatus = 'offline';
    this.cdr.markForCheck();
  };

  ngOnDestroy() {
    if (this.subtitleTimer) {
      clearInterval(this.subtitleTimer);
      this.subtitleTimer = null;
    }
    if (this.subtitleAnimTimer) {
      clearTimeout(this.subtitleAnimTimer);
      this.subtitleAnimTimer = null;
    }
    if (this.statsSub) {
      this.statsSub.unsubscribe();
    }
    if (this.locationSub) {
      this.locationSub.unsubscribe();
    }
    if (this.scrollSub) {
      this.scrollSub.unsubscribe();
    }
    if (this.routerSub) {
      this.routerSub.unsubscribe();
    }
    this.stopPlacesWatcher?.();
    this.freeAutocomplete?.destroy();
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
  }

  private updateProgressBarVisibility(url: string) {
    this.showProgressBar = url.includes('/laws/') || url.includes('/lawyers/');
    this.cdr.markForCheck();
  }

  private loadLivePlatformStats(location: string) {
    const cleanCity = this.cleanLocation(location) || 'India';
    if (this.statsSub) {
      this.statsSub.unsubscribe();
    }
    this.statsSub = this.legalService.getHelpStats(cleanCity).subscribe({
      next: (res) => {
        if (res && res.success && res.data) {
          this.buildDynamicSubtitles(res.data, cleanCity);
        }
      },
      error: (err) => {
        console.warn('Could not refresh live navbar stats, keeping pre-hydrated metrics:', err);
      }
    });
  }

  private buildDynamicSubtitles(
    stats: { verifiedLawyers: number; legalClinics: number; distCourts: number; cityLawyers?: number; cityClinics?: number },
    cleanCity: string
  ) {
    const verifiedText = stats.verifiedLawyers > 0
      ? `${stats.verifiedLawyers} Verified Advocates Online`
      : 'Verified Advocates Online';

    const totalClinicsAndCourts = (stats.legalClinics || 0) + (stats.distCourts || 0);
    const courtsText = (stats.cityClinics && stats.cityClinics > 0)
      ? `${stats.cityClinics} Legal Aid & Courts Nearby`
      : (totalClinicsAndCourts > 0 ? `${totalClinicsAndCourts} Legal Aid & Courts Active` : 'Legal Aid & Courts Active');

    const newSubtitles: SubtitleItem[] = [
      { text: 'Legal help, simplified.', icon: null, colorClass: 'text-blue-600 dark:text-blue-400' },
      { text: verifiedText, icon: 'dot', colorClass: 'text-emerald-600 dark:text-emerald-400' },
      { text: courtsText, icon: 'scale', colorClass: 'text-indigo-600 dark:text-indigo-400' },
      { text: '24/7 Emergency Aid Active', icon: 'zap', colorClass: 'text-amber-600 dark:text-amber-400' }
    ];

    this.liveStatusSubtitles = newSubtitles;
    if (!this.isSubtitleAnimating) {
      this.currentSubtitle = this.liveStatusSubtitles[this.currentSubtitleIndex % this.liveStatusSubtitles.length];
    }
    this.cdr.markForCheck();
  }

  trackBySubtitleIndex(index: number): number {
    return index;
  }

  @HostListener('document:click', ['$event'])
  onClickOutside(event: Event) {
    const target = event.target as HTMLElement;
    if (this.dropdownOpen && !target.closest('.location-selector-container')) {
      this.dropdownOpen = false;
      this.cdr.markForCheck();
    }
  }

  openSearchPalette(event?: Event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    this.commandPaletteService.open();
  }

  @HostListener('document:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.commandPaletteService.toggle();
      return;
    }

    if (event.key === 'Escape') {
      if (this.showMapModal) {
        this.closeMapModal();
      }
      if (this.dropdownOpen) {
        this.dropdownOpen = false;
      }
      this.cdr.markForCheck();
      return;
    }

    const target = event.target as HTMLElement;
    const isEditing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.tagName === 'SELECT';

    if (!isEditing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === '/') {
        event.preventDefault();
        this.commandPaletteService.open();
      } else if ((event.key === 't' || event.key === 'T') && !this.router.url.startsWith('/laws/')) {
        event.preventDefault();
        this.themeService.toggleTheme();
      } else if (event.key === 'h' || event.key === 'H') {
        event.preventDefault();
        this.router.navigate(['/home']);
      }
    }
  }

  toggleLocationDropdown(event: Event) {
    event.stopPropagation();
    this.dropdownOpen = !this.dropdownOpen;
    this.cdr.markForCheck();
    if (this.dropdownOpen) {
      this.mapsLoader.load().then((ready) => {
        if (!this.dropdownOpen) return;
        setTimeout(() => {
          if (ready && this.mapsLoader.canUseGoogle()) {
            this.initNavbarAutocomplete();
          } else {
            this.attachFreeNavbarAutocomplete();
          }
        }, 50);
      }).catch(() => {
        if (this.dropdownOpen) {
          setTimeout(() => this.attachFreeNavbarAutocomplete(), 50);
        }
      });
    } else {
      this.stopPlacesWatcher?.();
      this.freeAutocomplete?.destroy();
      this.freeAutocomplete = null;
    }
  }

  initNavbarAutocomplete() {
    const searchInput = document.getElementById('location-search-input') as HTMLInputElement;
    if (!searchInput) return;

    const originalPlaceholder = searchInput.placeholder || 'Enter city name or pin code...';

    if (this.mapsLoader.canUseGoogle() && (window as any).google?.maps?.places?.Autocomplete) {
      try {
        const autocomplete = new google.maps.places.Autocomplete(searchInput, {
          componentRestrictions: { country: 'in' }
        });
        autocomplete.addListener('place_changed', () => {
          this.zone.run(() => {
            const place = autocomplete.getPlace();
            if (place?.geometry?.location) {
              const address = place.formatted_address || place.name;
              const coords = { lat: place.geometry.location.lat(), lng: place.geometry.location.lng() };
              this.locationService.setLocation(address, false, coords);
              this.dropdownOpen = false;
              this.searchQuery = '';
              this.snackbar.show(`Location switched to ${address}`, 'success');
              this.cdr.markForCheck();
            } else if (place?.name) {
              void this.resolveCustomLocationQuery(place.name);
            }
          });
        });

        this.stopPlacesWatcher?.();
        this.stopPlacesWatcher = this.mapsLoader.watchPlacesInput(searchInput, originalPlaceholder, () => {
          try {
            google.maps.event.clearInstanceListeners(autocomplete);
          } catch {
            // Ignore
          }
          this.attachFreeNavbarAutocomplete(searchInput);
        });
        return;
      } catch {
        // Fall through to free autocomplete
      }
    }

    this.attachFreeNavbarAutocomplete(searchInput);
  }

  private attachFreeNavbarAutocomplete(searchInput?: HTMLInputElement | null): void {
    const el = searchInput || (document.getElementById('location-search-input') as HTMLInputElement | null);
    if (!el || !this.dropdownOpen) return;

    this.freeAutocomplete?.destroy();
    this.freeAutocomplete = this.freeAutocompleteService.attach(el, {
      bias: () => this.locationService.getCoordinates() || undefined,
      onSelect: (pred) => {
        this.locationService.setLocation(pred.displayName, false, { lat: pred.lat, lng: pred.lng });
        this.dropdownOpen = false;
        this.freeAutocomplete?.destroy();
        this.freeAutocomplete = null;
        this.searchQuery = '';
        this.snackbar.show(`Location switched to ${pred.displayName}`, 'success');
        this.cdr.markForCheck();
      }
    });
  }

  private async resolveCustomLocationQuery(rawQuery: string): Promise<void> {
    const query = (rawQuery || '').trim();
    if (!query) return;

    this.dropdownOpen = false;
    this.isDetecting = true;
    this.detectingText = 'Resolving...';
    this.cdr.markForCheck();

    const resolved = await this.locationService.forwardGeocode(query);
    this.zone.run(() => {
      this.isDetecting = false;
      this.detectingText = '';
      if (resolved) {
        this.locationService.setLocation(resolved.address, false, { lat: resolved.lat, lng: resolved.lng });
        this.snackbar.show(`Location switched to ${resolved.address}`, 'success');
      } else {
        this.selectLocation(query, false);
      }
      this.searchQuery = '';
      this.cdr.markForCheck();
    });
  }

  selectLocation(city: string, isEstimated: boolean = false) {
    this.locationService.setLocation(city, isEstimated);
    this.dropdownOpen = false;
    this.freeAutocomplete?.destroy();
    this.freeAutocomplete = null;
    this.snackbar.show(`Location switched to ${city}`, 'success');
  }

  selectCustomLocation() {
    if (this.searchQuery?.trim()) {
      void this.resolveCustomLocationQuery(this.searchQuery);
    }
  }

  useCurrentLocation() {
    // Close dropdown and show detecting state in pill
    this.dropdownOpen = false;
    this.isDetecting = true;
    this.detectingText = 'Detecting...';
    this.cdr.markForCheck();

    this.locationService.detectGpsPosition()
      .then(async (coords) => {
        this.detectingText = 'Getting address...';
        this.cdr.markForCheck();

        const address = await this.locationService.reverseGeocode(coords.lat, coords.lng);
        const refined = this.locationService.refineDetectedCoordinates(address, coords);
        this.zone.run(() => {
          this.isDetecting = false;
          this.detectingText = '';
          this.locationService.setLocation(address, false, { lat: refined.lat, lng: refined.lng });
          const clean = this.locationService.cleanAddress(address);
          const displayAddress = clean.length > 20 ? clean.substring(0, 17) + '...' : clean;
          this.snackbar.show(`Location set to ${displayAddress}`, 'success');
          this.cdr.markForCheck();
        });
      })
      .catch((err) => {
        this.zone.run(() => {
          console.warn('Geolocation error', err);
          this.isDetecting = false;
          this.detectingText = '';
          this.snackbar.show('Failed to detect location. Please search manually.', 'error');
          this.cdr.markForCheck();
        });
      });
  }

  openMapModal(event?: Event) {
    if (event) event.stopPropagation();
    this.dropdownOpen = false;
    this.showMapModal = true;
    this.cdr.markForCheck();
  }

  closeMapModal() {
    this.showMapModal = false;
    this.cdr.markForCheck();
  }

  onMapLocationConfirmed(event: { address: string; lat: number; lng: number }) {
    this.showMapModal = false;
    this.locationService.setLocation(event.address, false, { lat: event.lat, lng: event.lng });
    const clean = this.locationService.cleanAddress(event.address);
    const displayAddress = clean.length > 20 ? clean.substring(0, 17) + '...' : clean;
    this.snackbar.show(`Location set to ${displayAddress}`, 'success');
    this.cdr.markForCheck();
  }

  getLocationTooltip(): string {
    if (this.isLocationEstimated) {
      return `Location set to default (${this.activeLocation}). Click to set your exact location.`;
    }
    return `Location set to ${this.activeLocation}. Click to change.`;
  }

  get activeCoordinates(): { lat: number; lng: number } | null {
    return this.locationService.getCoordinates();
  }

  truncateLocation(loc: string): string {
    if (!loc) return '';
    return loc.length > 18 ? loc.substring(0, 15) + '...' : loc;
  }

  cleanLocation(loc: string): string {
    return this.locationService.cleanAddress(loc);
  }

  handleAvatarError() {
    this.avatarImageFailed = true;
    this.cdr.markForCheck();
  }

  toggleMenu() {
    this.menuOpen = !this.menuOpen;
    this.cdr.markForCheck();
  }

  logout() {
    this.snackbar.show('Logged out successfully. See you soon!', 'info');
    this.menuOpen = false;
    this.cdr.markForCheck();
    this.auth.logout().subscribe();
  }
}