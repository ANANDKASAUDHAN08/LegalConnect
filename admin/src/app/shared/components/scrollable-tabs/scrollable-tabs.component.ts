import {
  Component,
  Input,
  ViewChild,
  ElementRef,
  signal,
  computed,
  AfterViewInit,
  OnChanges,
  SimpleChanges,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminIconComponent } from '../icon/icon.component';

/**
 * Reusable horizontal scrollable tab rail with dynamic edge fade masks,
 * a right-docked segmented glass stepper (< | >), mouse-wheel horizontal scroll,
 * and active-tab auto-reveal confined strictly to the tab track.
 */
@Component({
  selector: 'admin-scrollable-tabs',
  standalone: true,
  imports: [CommonModule, AdminIconComponent],
  templateUrl: './scrollable-tabs.component.html',
  styleUrls: ['./scrollable-tabs.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminScrollableTabsComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() activeTabKey: string | null = null;
  @Input() ariaLabel = 'Tabs';
  @Input() scrollerClass = 'px-6 py-2 gap-1.5';

  @ViewChild('scroller', { static: true }) scrollerRef!: ElementRef<HTMLElement>;

  canScrollLeft = signal(false);
  canScrollRight = signal(false);
  isScrollable = computed(() => this.canScrollLeft() || this.canScrollRight());

  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private pendingInitRafId: number | null = null;
  private pendingRevealRafId: number | null = null;

  constructor(private cdr: ChangeDetectorRef) { }

  ngAfterViewInit(): void {
    const el = this.scrollerRef.nativeElement;

    this.pendingInitRafId = requestAnimationFrame(() => {
      this.pendingInitRafId = null;
      this.updateScrollState();
      this.revealActiveTab(false);
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.updateScrollState();
      });
      this.resizeObserver.observe(el);
    }

    if (typeof MutationObserver !== 'undefined') {
      this.mutationObserver = new MutationObserver(() => {
        this.updateScrollState();
      });
      this.mutationObserver.observe(el, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['activeTabKey'] && !changes['activeTabKey'].firstChange) {
      if (this.pendingRevealRafId !== null) {
        cancelAnimationFrame(this.pendingRevealRafId);
      }
      this.pendingRevealRafId = requestAnimationFrame(() => {
        this.pendingRevealRafId = null;
        this.revealActiveTab(true);
      });
    }
  }

  ngOnDestroy(): void {
    if (this.pendingInitRafId !== null) {
      cancelAnimationFrame(this.pendingInitRafId);
      this.pendingInitRafId = null;
    }
    if (this.pendingRevealRafId !== null) {
      cancelAnimationFrame(this.pendingRevealRafId);
      this.pendingRevealRafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
  }

  get fadeClass(): string {
    const left = this.canScrollLeft();
    const right = this.canScrollRight();
    if (left && right) return 'fade-both';
    if (left) return 'fade-left';
    if (right) return 'fade-right';
    return '';
  }

  updateScrollState(): void {
    const el = this.scrollerRef?.nativeElement;
    if (!el) return;

    const threshold = 2;
    const left = el.scrollLeft > threshold;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - threshold;

    const changed = left !== this.canScrollLeft() || right !== this.canScrollRight();
    if (changed) {
      this.canScrollLeft.set(left);
      this.canScrollRight.set(right);
      this.cdr.markForCheck();
    }
  }

  scrollByStep(direction: -1 | 1): void {
    const el = this.scrollerRef?.nativeElement;
    if (!el) return;

    const step = Math.max(180, Math.round(el.clientWidth * 0.6));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  }

  onWheel(event: WheelEvent): void {
    const el = this.scrollerRef?.nativeElement;
    if (!el || el.scrollWidth <= el.clientWidth + 2) return;

    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      event.preventDefault();
      el.scrollLeft += event.deltaY;
      this.updateScrollState();
    }
  }

  revealActiveTab(smooth: boolean): void {
    const el = this.scrollerRef?.nativeElement;
    if (!el || !this.activeTabKey) return;

    const nodes = el.querySelectorAll<HTMLElement>('[data-tab-key]');
    let targetTab: HTMLElement | null = null;
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute('data-tab-key') === this.activeTabKey) {
        targetTab = nodes[i];
        break;
      }
    }

    if (!targetTab) return;

    const containerRect = el.getBoundingClientRect();
    const tabRect = targetTab.getBoundingClientRect();
    const edgeBuffer = 24;

    if (tabRect.left < containerRect.left + edgeBuffer) {
      const targetLeft = Math.max(0, el.scrollLeft + (tabRect.left - (containerRect.left + edgeBuffer)));
      el.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
    } else if (tabRect.right > containerRect.right - edgeBuffer) {
      const targetLeft = el.scrollLeft + (tabRect.right - (containerRect.right - edgeBuffer));
      el.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
    }

    this.updateScrollState();
  }
}