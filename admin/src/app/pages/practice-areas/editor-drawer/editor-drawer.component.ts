import {
  Component,
  Input,
  Output,
  EventEmitter,
  signal,
  computed,
  OnChanges,
  SimpleChanges,
  OnDestroy,
  ChangeDetectionStrategy,
  HostListener
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { AdminScrollableTabsComponent } from '../../../shared/components/scrollable-tabs/scrollable-tabs.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { AdminApiService } from '../../../core/admin-api.service';
import { ToastService } from '../../../shared/services/toast.service';
import { DialogService } from '../../../shared/services/dialog.service';
import {
  PracticeAreaAdminItem,
  PracticeAreaForm,
  AVAILABLE_ICONS,
  ACCENT_PALETTE,
  asIconName,
  splitLines,
  slugify
} from '../practice-areas.models';
import {
  EDITOR_TAB_LIST,
  EditorTabId,
  buildEditorFormState,
  buildPracticeAreaSavePayload,
  computeFormCompletenessScore,
  emptyPracticeAreaForm
} from './editor-drawer.utils';

/**
 * Multi-tab Practice Area taxonomy creator and editor drawer.
 * Tracks dirty form snapshots to prevent accidental discard and supports Ctrl/Cmd+S saving.
 */
@Component({
  selector: 'practice-area-editor-drawer',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AdminIconComponent,
    AdminScrollableTabsComponent,
    TooltipDirective
  ],
  templateUrl: './editor-drawer.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EditorDrawerComponent implements OnChanges, OnDestroy {
  @Input() isOpen = false;
  @Input() mode: 'create' | 'edit' = 'create';
  @Input() area: PracticeAreaAdminItem | null = null;
  @Input() categories: string[] = [];

  @Output() closed = new EventEmitter<void>();
  @Output() saved = new EventEmitter<PracticeAreaAdminItem | null>();

  private destroy$ = new Subject<void>();
  private initialSnapshot = '';
  private slugManuallyEdited = false;
  private activeSessionKey: string | null = null;

  readonly availableIcons = AVAILABLE_ICONS;
  readonly accentPalette = ACCENT_PALETTE;
  readonly asIconName = asIconName;
  readonly splitLines = splitLines;
  readonly tabList = EDITOR_TAB_LIST;

  editorActiveTab = signal<EditorTabId>('basic');
  isSaving = signal(false);
  iconPickerOpen = signal(false);
  iconSearchQuery = signal<string>('');

  form: PracticeAreaForm = emptyPracticeAreaForm();

  filteredIcons = computed(() => {
    const q = this.iconSearchQuery().trim().toLowerCase();
    if (!q) return this.availableIcons;
    return this.availableIcons.filter(ic =>
      ic.name.toLowerCase().includes(q) ||
      ic.label.toLowerCase().includes(q) ||
      ic.category.toLowerCase().includes(q)
    );
  });

  get availableCategorySuggestions(): string[] {
    return (this.categories || []).filter(c => c && c !== 'All');
  }

  get selectedAccent() {
    return this.accentPalette.find(a => a.id === this.form.accent) || this.accentPalette[0];
  }

  get currentTabIndex(): number {
    return this.tabList.findIndex(t => t.id === this.editorActiveTab());
  }

  get validFaqsCount(): number {
    return this.form.faqs.filter(f => f.q.trim() && f.a.trim()).length;
  }

  get validStagesCount(): number {
    return this.form.forumJourney.filter(j => j.stage.trim() && j.forum.trim()).length;
  }

  get completenessScore(): number {
    return computeFormCompletenessScore(this.form, this.area?.version ?? 1);
  }

  constructor(
    private api: AdminApiService,
    private toast: ToastService,
    private dialog: DialogService
  ) { }

  @HostListener('window:keydown', ['$event'])
  handleSaveShortcut(event: KeyboardEvent): void {
    if (this.isOpen && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!this.isSaving()) {
        this.saveArea();
      }
    }
  }

  /** Preserves unsaved edits if parent refreshes the same area while drawer remains open. */
  ngOnChanges(changes: SimpleChanges): void {
    if (!this.isOpen) {
      this.activeSessionKey = null;
      return;
    }

    const nextKey = `${this.mode}::${this.area?.id || this.area?._id || '__new__'}`;
    const openedFresh = Boolean(changes['isOpen'] && !changes['isOpen'].previousValue);
    const targetChanged = nextKey !== this.activeSessionKey;

    if (openedFresh || targetChanged || (!this.hasUnsavedChanges() && changes['area'])) {
      this.activeSessionKey = nextKey;
      this.initForm();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private initForm(): void {
    this.editorActiveTab.set('basic');
    this.iconPickerOpen.set(false);
    this.iconSearchQuery.set('');
    this.isSaving.set(false);
    this.slugManuallyEdited = false;
    this.form = buildEditorFormState(this.mode, this.area);
    this.initialSnapshot = JSON.stringify(this.form);
  }

  hasUnsavedChanges(): boolean {
    return this.isOpen && JSON.stringify(this.form) !== this.initialSnapshot;
  }

  /** Prompts before discarding unsaved edits on backdrop click, Cancel, or Esc. */
  requestClose(): void {
    if (this.isSaving()) return;
    if (this.iconPickerOpen()) {
      this.iconPickerOpen.set(false);
      return;
    }
    if (!this.hasUnsavedChanges()) {
      this.close();
      return;
    }

    this.dialog.danger(
      'Discard Unsaved Changes?',
      'You have unsaved edits in this practice area. Closing now will discard those changes.',
      'Discard',
      'Cancel'
    ).then(confirmed => {
      if (confirmed) this.close();
    });
  }

  close(): void {
    this.iconPickerOpen.set(false);
    this.closed.emit();
  }

  nextTab(): void {
    const idx = this.currentTabIndex;
    if (idx < this.tabList.length - 1) {
      this.editorActiveTab.set(this.tabList[idx + 1].id);
    }
  }

  prevTab(): void {
    const idx = this.currentTabIndex;
    if (idx > 0) {
      this.editorActiveTab.set(this.tabList[idx - 1].id);
    }
  }

  onNameChange(val: string): void {
    this.form.name = val;
    if (this.mode === 'create' && !this.slugManuallyEdited) {
      this.form.id = slugify(val);
    }
  }

  onSlugChange(val: string): void {
    this.form.id = val;
    if (this.mode === 'create') {
      this.slugManuallyEdited = val.trim().length > 0 && val.trim() !== slugify(this.form.name);
    }
  }

  selectIcon(icon: string): void {
    this.form.icon = icon;
    this.iconPickerOpen.set(false);
  }

  selectAccent(accent: string): void {
    this.form.accent = accent;
  }

  addFaq(): void {
    this.form.faqs.push({ q: '', a: '', q_hi: '', a_hi: '' });
  }

  removeFaq(index: number): void {
    this.form.faqs.splice(index, 1);
  }

  moveFaq(index: number, direction: 'up' | 'down'): void {
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= this.form.faqs.length) return;
    const temp = this.form.faqs[index];
    this.form.faqs[index] = this.form.faqs[target];
    this.form.faqs[target] = temp;
  }

  duplicateFaq(index: number): void {
    const item = this.form.faqs[index];
    if (!item) return;
    this.form.faqs.splice(index + 1, 0, { ...item });
  }

  addJourneyStage(): void {
    this.form.forumJourney.push({ stage: '', forum: '', note: '' });
  }

  duplicateJourneyStage(index: number): void {
    const item = this.form.forumJourney[index];
    if (!item) return;
    this.form.forumJourney.splice(index + 1, 0, { ...item });
  }

  removeJourneyStage(index: number): void {
    this.form.forumJourney.splice(index, 1);
  }

  moveJourneyStage(index: number, direction: 'up' | 'down'): void {
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= this.form.forumJourney.length) return;
    const temp = this.form.forumJourney[index];
    this.form.forumJourney[index] = this.form.forumJourney[target];
    this.form.forumJourney[target] = temp;
  }

  /** Validates required fields across tabs, jumping to the first incomplete tab before saving. */
  saveArea(): void {
    if (!this.form.name.trim() || !this.form.category.trim()) {
      this.editorActiveTab.set('basic');
      this.toast.error('Practice area name and category are required in Basic Info');
      return;
    }
    if (this.mode === 'create' && !(this.form.id.trim() || slugify(this.form.name))) {
      this.editorActiveTab.set('basic');
      this.toast.error('Provide a valid alphanumeric URL slug or name');
      return;
    }
    if (!this.form.description.trim()) {
      this.editorActiveTab.set('content');
      this.toast.error('Full statutory description is required in Content & Jargon');
      return;
    }

    this.isSaving.set(true);
    const payload = buildPracticeAreaSavePayload(this.form, this.mode);

    const request$ = this.mode === 'create'
      ? this.api.createPracticeArea(payload)
      : this.api.updatePracticeArea(this.area?.id || this.form.id, payload);

    request$.pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.toast.success(
          this.mode === 'create'
            ? 'Practice area created successfully'
            : 'Practice area updated successfully'
        );
        this.isSaving.set(false);
        this.saved.emit(res?.data || null);
        this.close();
      },
      error: (err: HttpErrorResponse) => {
        this.toast.error(
          err?.error?.message ||
            (this.mode === 'create' ? 'Failed to create practice area' : 'Failed to update practice area')
        );
        this.isSaving.set(false);
      }
    });
  }
}
