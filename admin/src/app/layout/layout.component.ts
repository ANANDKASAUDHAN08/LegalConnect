import { Component, ElementRef, HostListener, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet, RouterLink, RouterLinkActive, Router, NavigationEnd } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import { AdminAuthService } from '../core/auth.service';
import { TooltipDirective } from '../shared/directives/tooltip.directive';
import { DialogComponent } from '../shared/components/dialog/dialog.component';
import { AdminThemeService } from '../core/services/admin-theme.service';
import { ActivityEvent, ActivityStreamService } from '../core/services/activity-stream.service';
import { CommandPaletteService, CommandPaletteComponent } from '../shared/components/command-palette/command-palette.component';
import { TwoFactorModalComponent } from '../shared/components/two-factor-modal/two-factor-modal.component';
import { AdminIconComponent } from '../shared/components/icon/icon.component';
import { AdminLogoComponent } from '../shared/components/logo/logo.component';

@Component({
  selector: 'admin-layout',
  standalone: true,
  imports: [
    CommonModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    TooltipDirective,
    DialogComponent,
    CommandPaletteComponent,
    TwoFactorModalComponent,
    AdminIconComponent,
    AdminLogoComponent
  ],
  templateUrl: './layout.component.html',
  styleUrl: './layout.component.scss'
})
export class LayoutComponent implements OnInit, OnDestroy {
  @ViewChild('contentBody') contentBody?: ElementRef<HTMLElement>;
  private routerSub?: Subscription;

  isCollapsed = false;
  showActivityDropdown = false;

  get user() {
    return this.auth.user;
  }

  constructor(
    private auth: AdminAuthService,
    private router: Router,
    public themeService: AdminThemeService,
    public activityService: ActivityStreamService,
    public commandPalette: CommandPaletteService,
    private elementRef: ElementRef
  ) { }

  private previousPath = '';

  ngOnInit(): void {
    this.previousPath = this.cleanPath(this.router.url);

    this.routerSub = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => {
        const currentPath = this.cleanPath(event.urlAfterRedirects || event.url);
        // Only scroll to top if the user has navigated to an entirely DIFFERENT page/route.
        // Never scroll to top when opening/closing modals, drawers, or updating query params on the same page!
        if (currentPath !== this.previousPath) {
          this.previousPath = currentPath;
          if (this.contentBody?.nativeElement) {
            this.contentBody.nativeElement.scrollTop = 0;
          }
        }
      });
  }

  private cleanPath(url: string): string {
    return url ? url.split('?')[0].split('#')[0] : '';
  }

  ngOnDestroy(): void {
    this.routerSub?.unsubscribe();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.showActivityDropdown) return;
    const target = event.target as HTMLElement;
    const dropdownWrapper = this.elementRef.nativeElement.querySelector('.activity-dropdown-wrapper');
    if (dropdownWrapper && !dropdownWrapper.contains(target)) {
      this.showActivityDropdown = false;
    }
  }

  toggleSidebar(): void {
    this.isCollapsed = !this.isCollapsed;
  }

  toggleTheme(): void {
    this.themeService.toggleTheme();
  }

  openCommandPalette(): void {
    this.commandPalette.open();
  }

  toggleActivityDropdown(event?: MouseEvent): void {
    if (event) {
      event.stopPropagation();
    }
    this.showActivityDropdown = !this.showActivityDropdown;
  }

  markItemRead(ev: ActivityEvent): void {
    if (ev && !ev.read) {
      this.activityService.markAsRead(ev.id);
    }
    this.showActivityDropdown = false;
  }

  markAllDropdownRead(event: MouseEvent): void {
    event.stopPropagation();
    this.activityService.markAllAsRead().subscribe();
  }

  logout(): void {
    this.auth.logout();
  }
}