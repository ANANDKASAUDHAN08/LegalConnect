/**
 * Data Table Helper Components (AdminSearchInput, AdminEmptyState)
 */
import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, OnChanges, SimpleChanges, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EMPTY, Subject, Subscription, of, timer } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import { TooltipDirective } from '../../directives/tooltip.directive';
import { sanitizeSearchInput } from '../../../core/utils/security-utils';
import { AdminIconComponent } from '../icon/icon.component';

// ---------------------------------------------------------------
// 1. SEARCH INPUT - Debounced search with built-in icon & XSS protection
// ---------------------------------------------------------------
@Component({
  selector: 'admin-search-input',
  standalone: true,
  imports: [CommonModule, FormsModule, TooltipDirective, AdminIconComponent],
  template: `
    <div class="search-box flex-1 relative" [style.min-width]="minWidth" [style.max-width]="maxWidth">
      <admin-icon name="search" [size]="16" [strokeWidth]="2"
        cssClass="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"></admin-icon>
      <input #searchInputEl type="text"
        class="form-input w-full !pl-10 !pr-8 bg-slate-800/80 border-slate-700/80 text-slate-100 placeholder-slate-400 rounded-xl text-xs py-2.5 transition-all focus:border-indigo-500/50"
        [placeholder]="placeholder"
        [value]="value"
        (input)="onInput(searchInputEl.value)"
        [adminTooltip]="tooltip"
        tooltipPosition="top" />
      @if (value) {
        <button type="button"
          (click)="clearSearch()"
          class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 transition-colors p-0.5 rounded-full hover:bg-slate-700/60"
          adminTooltip="Clear search"
          tooltipPosition="top">
          <admin-icon name="x" [size]="14" [strokeWidth]="2"></admin-icon>
        </button>
      }
    </div>
  `
})
export class AdminSearchInputComponent implements OnInit, OnDestroy, OnChanges {
  @Input() placeholder = 'Search...';
  @Input() value = '';
  @Input() tooltip = 'Type to search (debounced 300ms)';
  @Input() minWidth = '250px';
  @Input() maxWidth = 'none';
  @Input() debounceMs = 300;
  @Output() searchChange = new EventEmitter<string>();

  @ViewChild('searchInputEl') private searchInputEl?: ElementRef<HTMLInputElement>;

  private searchSubject$ = new Subject<{ query: string; immediate?: boolean; silent?: boolean }>();
  private subscription?: Subscription;
  private lastEmitted = '';

  /** Focuses the inner search input (e.g. triggered by global keyboard shortcuts). */
  focus(): void {
    this.searchInputEl?.nativeElement?.focus();
  }

  ngOnInit(): void {
    this.lastEmitted = sanitizeSearchInput(this.value);
    this.subscription = this.searchSubject$.pipe(
      switchMap(({ query, immediate, silent }) => {
        if (silent) {
          this.lastEmitted = sanitizeSearchInput(query);
          return EMPTY;
        }
        if (immediate) {
          return of(sanitizeSearchInput(query));
        }
        return timer(this.debounceMs).pipe(map(() => sanitizeSearchInput(query)));
      })
    ).subscribe(sanitized => {
      if (sanitized === this.lastEmitted) return;
      this.lastEmitted = sanitized;
      this.searchChange.emit(sanitized);
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['value'] && !changes['value'].firstChange) {
      const nextVal = changes['value'].currentValue || '';
      this.value = nextVal;
      // Cancel any pending debounced emission and align duplicate check with parent state
      this.searchSubject$.next({ query: nextVal, silent: true });
    }
  }

  onInput(val: string): void {
    this.value = val;
    this.searchSubject$.next({ query: val });
  }

  clearSearch(): void {
    this.value = '';
    this.searchSubject$.next({ query: '', immediate: true });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    this.searchSubject$.complete();
  }
}

// ---------------------------------------------------------------
// 2. EMPTY STATE - Reusable "no data" display
// ---------------------------------------------------------------
@Component({
  selector: 'admin-empty-state',
  standalone: true,
  imports: [CommonModule, AdminIconComponent],
  template: `
    <div class="empty-state-full-wrapper min-h-[360px] py-16 px-4 flex flex-col items-center justify-center text-center my-auto">
      <div class="w-16 h-16 rounded-2xl bg-gradient-to-b from-indigo-500/15 to-slate-800/40 border border-indigo-500/25 text-indigo-400 flex items-center justify-center shadow-lg shadow-indigo-500/5 group hover:scale-105 transition-all duration-300 mb-3">
        <ng-content select="[icon]"></ng-content>
        @if (!hasCustomIcon) {
          <admin-icon name="users" [size]="30" [strokeWidth]="1.8"></admin-icon>
        }
      </div>
      <div class="flex flex-col gap-1 max-w-md">
        <h3 class="text-base font-extrabold text-slate-100 tracking-tight">{{ title }}</h3>
        <p class="text-xs text-slate-400 leading-relaxed">{{ message }}</p>
      </div>
      @if (showAction) {
        <button (click)="action.emit()"
          class="mt-4 btn inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 hover:border-indigo-500/50 transition-all shadow-sm">
          <admin-icon name="refresh" [size]="14" [strokeWidth]="2"></admin-icon>
          <span>{{ actionLabel }}</span>
        </button>
      }
    </div>
  `
})
export class AdminEmptyStateComponent {
  @Input() title = 'No Records Found';
  @Input() message = 'No records match your active search or filter criteria.';
  @Input() showAction = false;
  @Input() actionLabel = 'Reset Filters';
  @Input() hasCustomIcon = false;
  @Output() action = new EventEmitter<void>();
}