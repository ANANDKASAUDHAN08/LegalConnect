import { Injectable, NgZone, inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { GeocodingService, PlacePrediction } from './geocoding.service';
import { LocationService } from './location.service';
import { IconService } from '../components/icon/icon.service';

export interface FreeAutocompleteOptions {
  bias?: () => { lat: number; lng: number } | undefined;
  onSelect: (prediction: PlacePrediction) => void;
}

export interface FreeAutocompleteHandle {
  destroy(): void;
}

const RECENT_PLACES_KEY = 'lc_recent_places_v3';
const MAX_RECENT_PLACES = 3;

const POPULAR_INDIAN_HUBS: PlacePrediction[] = [
  {
    displayName: 'New Delhi, Delhi',
    primaryText: 'New Delhi',
    secondaryText: 'Delhi • Supreme Court & NCT',
    lat: 28.6139,
    lng: 77.2090,
    source: 'local',
    city: 'New Delhi',
    state: 'Delhi'
  },
  {
    displayName: 'Mumbai, Maharashtra',
    primaryText: 'Mumbai',
    secondaryText: 'Maharashtra • High Court Hub',
    lat: 19.0760,
    lng: 72.8777,
    source: 'local',
    city: 'Mumbai',
    state: 'Maharashtra'
  },
  {
    displayName: 'Bengaluru, Karnataka',
    primaryText: 'Bengaluru',
    secondaryText: 'Karnataka • Tech & Judicial Hub',
    lat: 12.9716,
    lng: 77.5946,
    source: 'local',
    city: 'Bengaluru',
    state: 'Karnataka'
  },
  {
    displayName: 'Chennai, Tamil Nadu',
    primaryText: 'Chennai',
    secondaryText: 'Tamil Nadu • High Court Hub',
    lat: 13.0827,
    lng: 80.2707,
    source: 'local',
    city: 'Chennai',
    state: 'Tamil Nadu'
  },
  {
    displayName: 'Kolkata, West Bengal',
    primaryText: 'Kolkata',
    secondaryText: 'West Bengal • High Court Hub',
    lat: 22.5726,
    lng: 88.3639,
    source: 'local',
    city: 'Kolkata',
    state: 'West Bengal'
  },
  {
    displayName: 'Hyderabad, Telangana',
    primaryText: 'Hyderabad',
    secondaryText: 'Telangana • High Court Hub',
    lat: 17.3850,
    lng: 78.4867,
    source: 'local',
    city: 'Hyderabad',
    state: 'Telangana'
  }
];

/**
 * Portal-rendered Free Places Autocomplete Controller
 *
 * Replaces `google.maps.places.Autocomplete` seamlessly when Google Maps API is unconfigured,
 * billing-blocked, or offline. Features body-portal positioning, query match highlighting,
 * Haversine distance badges, instant focus Recent/Quick Picks, keyboard nav & dark mode sync.
 */
@Injectable({
  providedIn: 'root'
})
export class FreePlacesAutocompleteService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly ngZone = inject(NgZone);
  private readonly geocoding = inject(GeocodingService);
  private readonly locationService = inject(LocationService);
  private readonly iconService = inject(IconService);

  attach(input: HTMLInputElement, opts: FreeAutocompleteOptions): FreeAutocompleteHandle {
    if (!isPlatformBrowser(this.platformId) || !input) {
      return { destroy: () => { } };
    }

    const existingDestroy = (input as any).__lcFreeAutocompleteDestroy;
    if (typeof existingDestroy === 'function') {
      existingDestroy();
    }

    let dropdown: HTMLDivElement | null = null;
    let predictions: PlacePrediction[] = [];
    let activeIndex = -1;
    let isLoading = false;
    let isQuickPicksMode = false;
    let debounceTimer: any = null;
    let activeAbort: AbortController | null = null;
    let destroyed = false;

    const ensureDropdown = (): HTMLDivElement => {
      if (dropdown && document.body.contains(dropdown)) {
        return dropdown;
      }
      dropdown = document.createElement('div');
      dropdown.className = 'lc-free-pac-dropdown';
      dropdown.setAttribute('role', 'listbox');
      dropdown.style.cssText = `
        position: fixed;
        z-index: 99999;
        border-radius: 12px;
        overflow: hidden;
        font-family: 'Inter', system-ui, sans-serif;
        display: none;
      `;
      document.body.appendChild(dropdown);
      return dropdown;
    };

    const syncDropdownThemeAndPosition = () => {
      if (!dropdown) return;
      const rect = input.getBoundingClientRect();
      const isDark = document.documentElement.classList.contains('dark');

      dropdown.style.top = `${Math.round(rect.bottom + 6)}px`;
      dropdown.style.left = `${Math.round(Math.max(8, rect.left))}px`;
      dropdown.style.width = `${Math.round(Math.min(rect.width, window.innerWidth - 16))}px`;
      dropdown.style.backgroundColor = isDark ? '#0f172a' : '#ffffff';
      dropdown.style.border = isDark
        ? '1px solid rgba(255, 255, 255, 0.12)'
        : '1px solid rgba(226, 232, 240, 0.95)';
      dropdown.style.boxShadow = isDark
        ? '0 16px 36px rgba(0, 0, 0, 0.6)'
        : '0 12px 28px rgba(15, 23, 42, 0.14)';
      dropdown.style.color = isDark ? '#e2e8f0' : '#1e293b';
    };

    const hideDropdown = () => {
      if (dropdown) {
        dropdown.style.display = 'none';
      }
      activeIndex = -1;
    };

    const escapeHtml = (s: string): string =>
      (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const highlightMatch = (text: string, query: string, accentColor: string): string => {
      const cleanQuery = (query || '').trim();
      if (cleanQuery.length < 2) {
        return escapeHtml(text);
      }
      const lowerText = text.toLowerCase();
      const lowerQuery = cleanQuery.toLowerCase();
      const idx = lowerText.indexOf(lowerQuery);
      if (idx === -1) {
        return escapeHtml(text);
      }
      const before = escapeHtml(text.slice(0, idx));
      const matched = escapeHtml(text.slice(idx, idx + cleanQuery.length));
      const after = escapeHtml(text.slice(idx + cleanQuery.length));
      return `${before}<strong style="color:${accentColor};font-weight:700;">${matched}</strong>${after}`;
    };

    const formatDistance = (pred: PlacePrediction, bias?: { lat: number; lng: number }): string => {
      if (!bias || !Number.isFinite(bias.lat) || !Number.isFinite(bias.lng)) return '';
      if (!Number.isFinite(pred.lat) || !Number.isFinite(pred.lng)) return '';
      const R = 6371;
      const dLat = ((pred.lat - bias.lat) * Math.PI) / 180;
      const dLon = ((pred.lng - bias.lng) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((bias.lat * Math.PI) / 180) *
          Math.cos((pred.lat * Math.PI) / 180) *
          Math.sin(dLon / 2) *
          Math.sin(dLon / 2);
      const km = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      if (!Number.isFinite(km)) return '';
      if (km < 1) return `${Math.max(50, Math.round(km * 1000))} m`;
      if (km < 20) return `${km.toFixed(1)} km`;
      return `${Math.round(km)} km`;
    };

    const healPrediction = (pred: PlacePrediction): PlacePrediction => {
      const refined = this.locationService.refineDetectedCoordinates(pred.displayName || pred.primaryText || '', {
        lat: pred.lat,
        lng: pred.lng
      });
      return refined.refined ? { ...pred, lat: refined.lat, lng: refined.lng } : pred;
    };

    const loadRecentPlaces = (): PlacePrediction[] => {
      try {
        const raw = localStorage.getItem(RECENT_PLACES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_PLACES).map(healPrediction) : [];
      } catch {
        return [];
      }
    };

    const saveRecentPlace = (pred: PlacePrediction): void => {
      try {
        const cleanPred = healPrediction(pred);
        const existing = loadRecentPlaces().filter(
          (p) => p.primaryText.toLowerCase() !== cleanPred.primaryText.toLowerCase()
        );
        const updated = [{ ...cleanPred }, ...existing].slice(0, MAX_RECENT_PLACES);
        localStorage.setItem(RECENT_PLACES_KEY, JSON.stringify(updated));
      } catch {
        // Ignore storage errors
      }
    };

    const buildQuickPicks = (): PlacePrediction[] => {
      const recents = loadRecentPlaces().map((r) => ({
        ...r,
        secondaryText: r.secondaryText ? `Recent • ${r.secondaryText}` : 'Recent selection'
      }));
      const merged = [...recents];
      for (const hub of POPULAR_INDIAN_HUBS) {
        if (!merged.some((m) => m.primaryText.toLowerCase() === hub.primaryText.toLowerCase())) {
          merged.push(hub);
        }
      }
      return merged.slice(0, 6);
    };

    const selectPrediction = (pred: PlacePrediction) => {
      const cleanPred = healPrediction(pred);
      saveRecentPlace(cleanPred);
      hideDropdown();
      this.ngZone.run(() => {
        opts.onSelect(cleanPred);
      });
    };

    const renderDropdown = () => {
      if (destroyed) return;
      const el = ensureDropdown();
      syncDropdownThemeAndPosition();

      if (!isLoading && predictions.length === 0) {
        hideDropdown();
        return;
      }

      const isDark = document.documentElement.classList.contains('dark');
      const borderCol = isDark ? 'rgba(255,255,255,0.06)' : '#f1f5f9';
      const hoverBg = isDark ? 'rgba(255,255,255,0.06)' : '#f8fafc';
      const activeBg = isDark ? 'rgba(59,130,246,0.18)' : '#eff6ff';
      const subColor = isDark ? '#94a3b8' : '#64748b';
      const titleColor = isDark ? '#f8fafc' : '#0f172a';
      const accentColor = isDark ? '#60a5fa' : '#2563eb';
      const badgeBg = isDark ? 'rgba(148,163,184,0.14)' : '#f1f5f9';
      const query = input.value || '';
      const bias = opts.bias?.();

      const headerRow =
        isQuickPicksMode && predictions.length > 0
          ? `<div style="padding:6px 14px 4px;font-size:10px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${subColor};border-bottom:1px solid ${borderCol};">Recent &amp; Quick Picks</div>`
          : '';

      const rowsHtml = predictions
        .map((pred, idx) => {
          const isSelected = idx === activeIndex;
          const distLabel = formatDistance(pred, bias);
          const highlightedTitle = isQuickPicksMode
            ? escapeHtml(pred.primaryText)
            : highlightMatch(pred.primaryText, query, accentColor);
          const distBadge = distLabel
            ? `<span style="flex-shrink:0;font-size:10px;font-weight:600;padding:2px 7px;border-radius:999px;background:${badgeBg};color:${subColor};margin-top:2px;">${escapeHtml(distLabel)}</span>`
            : '';

          return `
            <button type="button" data-idx="${idx}" role="option" aria-selected="${isSelected}"
              style="
                width: 100%;
                text-align: left;
                padding: 9px 14px;
                display: flex;
                align-items: flex-start;
                gap: 9px;
                border: none;
                border-top: ${idx === 0 ? 'none' : `1px solid ${borderCol}`};
                background: ${isSelected ? activeBg : 'transparent'};
                cursor: pointer;
                transition: background-color 0.12s ease;
              "
            >
              ${this.iconService.getStyledSvg('map-pin', {
                size: 14,
                strokeWidth: 2.2,
                style: `color:${isSelected ? '#3b82f6' : subColor};flex-shrink:0;margin-top:2px;`
              })}
              <div style="min-width:0;flex:1;">
                <div style="font-size:13px;font-weight:600;color:${titleColor};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${highlightedTitle}
                </div>
                <div style="font-size:11px;color:${subColor};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px;">
                  ${escapeHtml(pred.secondaryText)}
                </div>
              </div>
              ${distBadge}
            </button>
          `;
        })
        .join('');

      const loadingRow = isLoading
        ? `<div style="padding:8px 14px;font-size:11.5px;color:${subColor};border-top:${predictions.length ? `1px solid ${borderCol}` : 'none'};">Searching places across India...</div>`
        : '';

      const footerRow =
        predictions.length > 0
          ? `<div style="padding:5px 12px;font-size:10px;color:${subColor};border-top:1px solid ${borderCol};display:flex;justify-content:flex-end;opacity:0.75;">OpenStreetMap Search</div>`
          : '';

      el.innerHTML = `${headerRow}<div style="max-height:260px;overflow-y:auto;">${rowsHtml}${loadingRow}</div>${footerRow}`;
      el.style.display = 'block';

      const buttons = el.querySelectorAll<HTMLButtonElement>('button[data-idx]');
      buttons.forEach((btn) => {
        btn.addEventListener('mouseenter', () => {
          btn.style.background = hoverBg;
        });
        btn.addEventListener('mouseleave', () => {
          const i = Number(btn.getAttribute('data-idx'));
          btn.style.background = i === activeIndex ? activeBg : 'transparent';
        });
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const i = Number(btn.getAttribute('data-idx'));
          if (predictions[i]) {
            selectPrediction(predictions[i]);
          }
        });
      });
    };

    const runSearch = async (query: string) => {
      if (destroyed) return;
      if (activeAbort) {
        activeAbort.abort();
      }
      if (query.trim().length < 2) {
        isQuickPicksMode = true;
        predictions = buildQuickPicks();
        activeIndex = -1;
        isLoading = false;
        renderDropdown();
        return;
      }

      isQuickPicksMode = false;
      activeAbort = new AbortController();
      isLoading = true;
      renderDropdown();

      try {
        const res = await this.geocoding.autocomplete(query, {
          bias: opts.bias?.(),
          limit: 6,
          signal: activeAbort.signal
        });
        if (destroyed || activeAbort.signal.aborted) return;
        predictions = res;
        activeIndex = -1;
        isLoading = false;
        renderDropdown();
      } catch {
        if (!destroyed) {
          isLoading = false;
          renderDropdown();
        }
      }
    };

    const onInput = () => {
      clearTimeout(debounceTimer);
      const q = input.value;
      if (q.trim().length < 2) {
        isQuickPicksMode = true;
        predictions = buildQuickPicks();
        activeIndex = -1;
        isLoading = false;
        renderDropdown();
        return;
      }
      isQuickPicksMode = false;
      debounceTimer = setTimeout(() => void runSearch(q), 220);
    };

    const onFocus = () => {
      const q = input.value.trim();
      if (q.length < 2) {
        isQuickPicksMode = true;
        predictions = buildQuickPicks();
        activeIndex = -1;
        isLoading = false;
        renderDropdown();
      } else if (predictions.length > 0) {
        isQuickPicksMode = false;
        renderDropdown();
      }
    };

    const onBlur = () => {
      setTimeout(() => hideDropdown(), 160);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (!dropdown || dropdown.style.display === 'none' || predictions.length === 0) return;
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        activeIndex = (activeIndex + 1) % predictions.length;
        renderDropdown();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        activeIndex = activeIndex <= 0 ? predictions.length - 1 : activeIndex - 1;
        renderDropdown();
      } else if (ev.key === 'Enter' && activeIndex >= 0 && predictions[activeIndex]) {
        ev.preventDefault();
        ev.stopPropagation();
        selectPrediction(predictions[activeIndex]);
      } else if (ev.key === 'Escape') {
        hideDropdown();
      }
    };

    const onWindowReposition = () => {
      if (dropdown && dropdown.style.display !== 'none') {
        syncDropdownThemeAndPosition();
      }
    };

    const onDocClick = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (target !== input && (!dropdown || !dropdown.contains(target))) {
        hideDropdown();
      }
    };

    input.addEventListener('input', onInput);
    input.addEventListener('focus', onFocus);
    input.addEventListener('blur', onBlur);
    input.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onWindowReposition, { passive: true });
    window.addEventListener('scroll', onWindowReposition, { passive: true, capture: true });
    document.addEventListener('click', onDocClick);

    const destroy = () => {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(debounceTimer);
      activeAbort?.abort();
      input.removeEventListener('input', onInput);
      input.removeEventListener('focus', onFocus);
      input.removeEventListener('blur', onBlur);
      input.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onWindowReposition);
      window.removeEventListener('scroll', onWindowReposition, true);
      document.removeEventListener('click', onDocClick);
      if (dropdown && dropdown.parentNode) {
        dropdown.parentNode.removeChild(dropdown);
      }
      dropdown = null;
      delete (input as any).__lcFreeAutocompleteDestroy;
    };

    (input as any).__lcFreeAutocompleteDestroy = destroy;
    return { destroy };
  }
}
