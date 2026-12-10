import { Component, AfterViewInit, inject, PLATFORM_ID, DestroyRef } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterOutlet } from '@angular/router';
import { ToastComponent } from './shared/components/toast/toast.component';
import { AdminHeartbeatService } from './core/services/heartbeat.service';
import { AdminThemeService } from './core/services/admin-theme.service';
import { AdminGoogleMapsLoaderService } from './core/services/admin-google-maps-loader.service';
import { AdminFreeMapEngineService } from './core/services/admin-free-map-engine.service';

@Component({
  selector: 'admin-root',
  standalone: true,
  imports: [RouterOutlet, ToastComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent implements AfterViewInit {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly mapsLoader = inject(AdminGoogleMapsLoaderService);
  private readonly freeMapEngine = inject(AdminFreeMapEngineService);
  private readonly adminTheme = inject(AdminThemeService);

  constructor(private heartbeat: AdminHeartbeatService) { }

  ngAfterViewInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;

    this.mapsLoader.fallbackTriggered$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.freeMapEngine.scheduleIdlePrewarm(this.adminTheme.currentTheme() === 'dark');
      });

    void this.mapsLoader.bootstrap().then((cfg) => {
      if (this.mapsLoader.shouldUseFallback() || cfg?.provider !== 'google') {
        this.freeMapEngine.scheduleIdlePrewarm(this.adminTheme.currentTheme() === 'dark');
      } else {
        this.mapsLoader.scheduleBackgroundHealthProbe();
      }
    });
  }
}