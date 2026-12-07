import { Component, Input, Output, EventEmitter, signal, computed, OnChanges, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { PracticeAreaAdminItem, asIconName } from '../practice-areas.models';

/**
 * Smart Alias Mapper modal allowing admins to attach unmatched advocate tags or
 * citizen demand gaps to any practice area across the entire catalog.
 */
@Component({
  selector: 'admin-alias-mapper-modal',
  standalone: true,
  imports: [CommonModule, FormsModule, AdminIconComponent, SkeletonComponent, TooltipDirective],
  templateUrl: './alias-mapper-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AliasMapperModalComponent implements OnChanges {
  private areasSig = signal<PracticeAreaAdminItem[]>([]);

  @Input() aliasTerm: string | null = null;
  @Input() set targetAreas(val: PracticeAreaAdminItem[]) {
    this.areasSig.set(Array.isArray(val) ? val : []);
  }
  @Input() isMapping = false;
  @Input() isLoading = false;

  @Output() confirmed = new EventEmitter<{ alias: string; areaId: string }>();
  @Output() cancelled = new EventEmitter<void>();

  targetAreaId = signal<string>('');
  searchQuery = signal<string>('');
  isSmartMatch = signal<boolean>(false);

  readonly asIconName = asIconName;

  filteredTargetAreas = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const source = this.areasSig();
    if (!q) return source;
    return source.filter(a =>
      (a.name || '').toLowerCase().includes(q) ||
      (a.category || '').toLowerCase().includes(q) ||
      (a.aliases || []).some(al => al.toLowerCase().includes(q))
    );
  });

  selectedTargetArea = computed(() => {
    const id = this.targetAreaId();
    return this.areasSig().find(a => a.id === id) || null;
  });

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['aliasTerm']) {
      this.searchQuery.set('');
      this.isSmartMatch.set(false);
    }

    if (this.aliasTerm && (changes['aliasTerm'] || (changes['targetAreas'] && !this.targetAreaId()))) {
      this.selectSmartDefaultTarget(this.aliasTerm);
    }

    if (!this.aliasTerm) {
      this.targetAreaId.set('');
      this.searchQuery.set('');
      this.isSmartMatch.set(false);
    }
  }

  /** Scores catalog entries by name/category/alias token overlap and pre-selects the strongest match. */
  private selectSmartDefaultTarget(alias: string): void {
    const candidates = this.areasSig();
    if (candidates.length === 0) return;

    const clean = alias.toLowerCase().trim();
    const words = clean.split(/\s+/).filter(w => w.length > 2);

    let bestMatch: PracticeAreaAdminItem | null = null;
    let highestScore = 0;

    for (const a of candidates) {
      let score = 0;
      const aName = (a.name || '').toLowerCase();
      const aCat = (a.category || '').toLowerCase();
      const aAliases = (a.aliases || []).map(x => x.toLowerCase());

      if (aName === clean) score += 100;
      else if (aName.includes(clean)) score += 50;

      for (const w of words) {
        if (aName.includes(w)) score += 20;
        if (aCat.includes(w)) score += 10;
        if (aAliases.some(al => al.includes(w))) score += 15;
      }

      if (score > highestScore) {
        highestScore = score;
        bestMatch = a;
      }
    }

    if (bestMatch && highestScore >= 15) {
      this.targetAreaId.set(bestMatch.id);
      this.isSmartMatch.set(true);
    } else {
      this.targetAreaId.set(candidates[0].id);
      this.isSmartMatch.set(false);
    }
  }

  confirm(): void {
    const alias = this.aliasTerm;
    const areaId = this.targetAreaId();
    if (!alias || !areaId || this.isMapping) return;
    this.confirmed.emit({ alias, areaId });
  }

  cancel(): void {
    if (this.isMapping) return;
    this.cancelled.emit();
  }
}