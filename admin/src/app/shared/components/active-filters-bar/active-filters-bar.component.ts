import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent, IconName } from '../icon/icon.component';
import { TooltipDirective } from '../../directives/tooltip.directive';

export interface ActiveFilterPill {
  key: string;
  label: string;
  value?: string;
  icon?: IconName | string;
  removeTooltip?: string;
  tone?: 'sky' | 'amber' | 'indigo' | 'emerald' | 'purple' | 'rose';
}

const DEFAULT_ICON_BY_KEY: Record<string, IconName> = {
  search: 'search',
  dateRange: 'calendar',
  date: 'calendar',
  status: 'check-circle',
  moderation: 'check-circle',
  verification: 'check-circle',
  category: 'briefcase',
  type: 'briefcase',
  domain: 'briefcase',
  role: 'users',
  advocates: 'users',
  city: 'map-pin',
  state: 'map-pin',
  district: 'map-pin',
  court: 'map-pin',
  jurisdictionLevel: 'map-pin',
  severity: 'alert-triangle',
  priority: 'alert-triangle',
  sla: 'alert-triangle',
  rating: 'star',
  sort: 'sliders',
  health: 'activity',
  facility: 'building',
  favorites: 'star-filled',
  pinned: 'star-filled'
};

const TONE_CLASSES: Record<NonNullable<ActiveFilterPill['tone']>, { chip: string; icon: string; text: string }> = {
  sky: {
    chip: 'bg-slate-800/90 border-slate-700/80 hover:border-sky-500/40',
    icon: 'text-sky-400',
    text: 'text-sky-200'
  },
  amber: {
    chip: 'bg-amber-500/15 border-amber-500/40 hover:border-amber-400/60',
    icon: 'text-amber-400',
    text: 'text-amber-200'
  },
  indigo: {
    chip: 'bg-indigo-500/15 border-indigo-500/40 hover:border-indigo-400/60',
    icon: 'text-indigo-400',
    text: 'text-indigo-200'
  },
  emerald: {
    chip: 'bg-emerald-500/15 border-emerald-500/40 hover:border-emerald-400/60',
    icon: 'text-emerald-400',
    text: 'text-emerald-200'
  },
  purple: {
    chip: 'bg-purple-500/15 border-purple-500/40 hover:border-purple-400/60',
    icon: 'text-purple-400',
    text: 'text-purple-200'
  },
  rose: {
    chip: 'bg-rose-500/15 border-rose-500/40 hover:border-rose-400/60',
    icon: 'text-rose-400',
    text: 'text-rose-200'
  }
};

/**
 * Shared active-filter ribbon: pinned active-count badge + horizontally scrollable
 * single-line chip strip on the left, paired with pinned result counts & Clear All on the right.
 */
@Component({
  selector: 'admin-active-filters-bar',
  standalone: true,
  imports: [CommonModule, AdminIconComponent, TooltipDirective],
  templateUrl: './active-filters-bar.component.html',
  styleUrls: ['./active-filters-bar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminActiveFiltersBarComponent {
  @Input() pills: ActiveFilterPill[] = [];
  @Input() isActive?: boolean;
  @Input() shownCount?: number;
  @Input() totalCount?: number;
  @Input() showHiddenCount = true;
  @Input() idleLabel = '';
  @Input() idleEntityLabel = 'records';
  @Input() clearTooltip = 'Reset all active filters and search query';
  @Input() showTopBorder = true;
  @Input() compactValues = true;

  @Output() remove = new EventEmitter<string>();
  @Output() clearAll = new EventEmitter<void>();

  get effectiveActive(): boolean {
    return this.isActive ?? this.pills.length > 0;
  }

  /** Converts vertical mouse-wheel scrolling to horizontal scroll only when chips overflow. */
  onChipsWheel(event: WheelEvent): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    }
  }

  resolveValue(pill: ActiveFilterPill): string {
    if (pill.value !== undefined) return pill.value;
    if (this.compactValues) {
      const idx = pill.label.indexOf(': ');
      if (idx !== -1 && idx + 2 < pill.label.length) {
        return pill.label.slice(idx + 2);
      }
    }
    return pill.label;
  }

  resolveIcon(pill: ActiveFilterPill): IconName {
    if (pill.icon) return pill.icon as IconName;
    return DEFAULT_ICON_BY_KEY[pill.key] || 'tag';
  }

  getToneClasses(tone?: ActiveFilterPill['tone']) {
    return TONE_CLASSES[tone || 'sky'];
  }
}