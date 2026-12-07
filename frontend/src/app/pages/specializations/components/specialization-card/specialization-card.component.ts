import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { PracticeArea } from '../../../../services/practice-areas.service';
import { CategoryColorTheme } from '../../specializations.component';
import { TooltipDirective } from '../../../../directives/tooltip.directive';
import { IconComponent } from '../../../../components/icon/icon.component';

@Component({
  selector: 'app-specialization-card',
  standalone: true,
  imports: [CommonModule, TooltipDirective, IconComponent],
  templateUrl: './specialization-card.component.html',
  styleUrls: ['./specialization-card.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SpecializationCardComponent {
  @Input({ required: true }) spec!: PracticeArea;
  @Input({ required: true }) theme!: CategoryColorTheme;
  @Input() isPinned = false;
  @Input() isHighlighted = false;
  @Input() isHindi = false;
  @Input() viewMode: 'grid' | 'grouped' = 'grid';

  @Output() cardClick = new EventEmitter<PracticeArea>();
  @Output() pinToggle = new EventEmitter<{ spec: PracticeArea; event: Event }>();
  @Output() printClick = new EventEmitter<{ spec: PracticeArea; event: Event }>();
  @Output() findAdvocatesClick = new EventEmitter<{ spec: PracticeArea; event: Event }>();

  private readonly acronymMap: Record<string, string> = {
    'ndps': 'Narcotic Drugs & Psychotropic Substances Act',
    'bns': 'Bharatiya Nyaya Sanhita (New Criminal Law)',
    'bnss': 'Bharatiya Nagarik Suraksha Sanhita (New Procedural Law)',
    'bsa': 'Bharatiya Sakshya Adhiniyam (New Evidence Law)',
    'nclt': 'National Company Law Tribunal (Corporate Insolvency)',
    'nclat': 'National Company Law Appellate Tribunal',
    'fema': 'Foreign Exchange Management Act',
    'sebi': 'Securities & Exchange Board of India',
    'drts': 'Debt Recovery Tribunals',
    'drt': 'Debt Recovery Tribunal',
    'rera': 'Real Estate Regulatory Authority',
    'it act': 'Information Technology Act',
    'sec 66d': 'Section 66D IT Act: Cyber Fraud & Impersonation',
    'ibc': 'Insolvency and Bankruptcy Code',
    'sarfaesi': 'Securitisation and Asset Reconstruction Act'
  };

  private readonly accentThemes: Record<string, { icon: string; glow: string; borderHover: string }> = {
    blue: {
      icon: 'text-blue-600 dark:text-blue-400 group-hover:bg-blue-500/10 group-hover:border-blue-500/30',
      glow: 'from-blue-500/[0.05] dark:from-blue-400/[0.07]',
      borderHover: 'hover:border-blue-500/50 dark:hover:border-blue-400/40'
    },
    emerald: {
      icon: 'text-emerald-600 dark:text-emerald-400 group-hover:bg-emerald-500/10 group-hover:border-emerald-500/30',
      glow: 'from-emerald-500/[0.05] dark:from-emerald-400/[0.07]',
      borderHover: 'hover:border-emerald-500/50 dark:hover:border-emerald-400/40'
    },
    amber: {
      icon: 'text-amber-600 dark:text-amber-400 group-hover:bg-amber-500/10 group-hover:border-amber-500/30',
      glow: 'from-amber-500/[0.05] dark:from-amber-400/[0.07]',
      borderHover: 'hover:border-amber-500/50 dark:hover:border-amber-400/40'
    },
    purple: {
      icon: 'text-purple-600 dark:text-purple-400 group-hover:bg-purple-500/10 group-hover:border-purple-500/30',
      glow: 'from-purple-500/[0.05] dark:from-purple-400/[0.07]',
      borderHover: 'hover:border-purple-500/50 dark:hover:border-purple-400/40'
    },
    rose: {
      icon: 'text-rose-600 dark:text-rose-400 group-hover:bg-rose-500/10 group-hover:border-rose-500/30',
      glow: 'from-rose-500/[0.05] dark:from-rose-400/[0.07]',
      borderHover: 'hover:border-rose-500/50 dark:hover:border-rose-400/40'
    },
    red: {
      icon: 'text-rose-600 dark:text-rose-400 group-hover:bg-rose-500/10 group-hover:border-rose-500/30',
      glow: 'from-rose-500/[0.05] dark:from-rose-400/[0.07]',
      borderHover: 'hover:border-rose-500/50 dark:hover:border-rose-400/40'
    },
    pink: {
      icon: 'text-pink-600 dark:text-pink-400 group-hover:bg-pink-500/10 group-hover:border-pink-500/30',
      glow: 'from-pink-500/[0.05] dark:from-pink-400/[0.07]',
      borderHover: 'hover:border-pink-500/50 dark:hover:border-pink-400/40'
    },
    cyan: {
      icon: 'text-cyan-600 dark:text-cyan-400 group-hover:bg-cyan-500/10 group-hover:border-cyan-500/30',
      glow: 'from-cyan-500/[0.05] dark:from-cyan-400/[0.07]',
      borderHover: 'hover:border-cyan-500/50 dark:hover:border-cyan-400/40'
    },
    indigo: {
      icon: 'text-indigo-600 dark:text-indigo-400 group-hover:bg-indigo-500/10 group-hover:border-indigo-500/30',
      glow: 'from-indigo-500/[0.05] dark:from-indigo-400/[0.07]',
      borderHover: 'hover:border-indigo-500/50 dark:hover:border-indigo-400/40'
    }
  };

  /** Resolves the admin-configured accent palette with graceful fallback to blue/category default. */
  get accentStyle(): { icon: string; glow: string; borderHover: string } {
    const key = (this.spec?.accent || '').toLowerCase().trim();
    if (key && this.accentThemes[key]) {
      return this.accentThemes[key];
    }
    if (this.theme?.iconTint) {
      return {
        icon: `${this.theme.iconTint} group-hover:bg-blue-500/10 group-hover:border-blue-500/30`,
        glow: 'from-blue-500/[0.04] dark:from-blue-400/[0.06]',
        borderHover: 'hover:border-blue-500/50 dark:hover:border-blue-400/40'
      };
    }
    return this.accentThemes['blue'];
  }

  getDisplayName(): string {
    if (this.isHindi && this.spec.name_hi) return this.spec.name_hi;
    return this.spec.name;
  }

  getDisplayDescription(): string {
    if (this.isHindi && this.spec.description_hi) return this.spec.description_hi;
    return this.spec.description;
  }

  getTopCitiesString(): string {
    if (!this.spec.topCities || this.spec.topCities.length === 0) return '';
    return this.spec.topCities.slice(0, 3).map(c => c.city).join(', ');
  }

  get visibleSubfields(): string[] {
    return (this.spec?.subfields || []).slice(0, 3);
  }

  get remainingSubfieldsCount(): number {
    return Math.max(0, (this.spec?.subfields || []).length - 3);
  }

  getRelevantActsString(): string {
    if (!this.spec.relevantActs || this.spec.relevantActs.length === 0) return '';
    return this.spec.relevantActs.slice(0, 2).join(', ');
  }

  getAcronymTooltip(field: string): string {
    const clean = field.toLowerCase().trim();
    for (const [key, desc] of Object.entries(this.acronymMap)) {
      if (clean.includes(key)) {
        return `${field}: ${desc}`;
      }
    }
    return `Specialized subfield: ${field}`;
  }

  onCardClick(event?: Event) {
    if (event) {
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') {
        return;
      }
      event.preventDefault();
    }
    this.cardClick.emit(this.spec);
  }

  onPinToggle(event: Event) {
    event.stopPropagation();
    this.pinToggle.emit({ spec: this.spec, event });
  }

  onPrintClick(event: Event) {
    event.stopPropagation();
    this.printClick.emit({ spec: this.spec, event });
  }

  onFindAdvocates(event: Event) {
    event.stopPropagation();
    this.findAdvocatesClick.emit({ spec: this.spec, event });
  }

  trackByString(_index: number, item: string): string {
    return item;
  }
}