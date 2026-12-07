import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ViewChild, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { takeUntil } from 'rxjs/operators';
import { AdminIconComponent } from '../../shared/components/icon/icon.component';
import { TooltipDirective } from '../../shared/directives/tooltip.directive';
import { DialogService } from '../../shared/services/dialog.service';
import { ActionMenuComponent } from '../../shared/components/action-menu/action-menu.component';
import { SelectComponent } from '../../shared/components/select/select.component';
import { ExportModalComponent } from '../../shared/components/export-modal/export-modal.component';
import { PreviewDrawerComponent } from './preview-drawer/preview-drawer.component';
import { EditorDrawerComponent } from './editor-drawer/editor-drawer.component';
import { ImportModalComponent } from './import-modal/import-modal.component';
import { PracticeAreasAnalyticsComponent } from './practice-areas-analytics/practice-areas-analytics.component';
import { AliasMapperModalComponent } from './alias-mapper-modal/alias-mapper-modal.component';
import { AuditHistoryModalComponent } from './audit-history-modal/audit-history-modal.component';
import { PracticeAreasCardsComponent } from './practice-areas-cards/practice-areas-cards.component';
import { PracticeAreasTableComponent } from './practice-areas-table/practice-areas-table.component';
import { AdminSearchInputComponent, AdminEmptyStateComponent } from '../../shared/components/data-table/data-table-helpers.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { ColumnCustomizerComponent } from '../../shared/components/column-customizer/column-customizer.component';
import { AdminActiveFiltersBarComponent } from '../../shared/components/active-filters-bar/active-filters-bar.component';
import { PracticeAreasStore, PreviewDrawerTab } from './practice-areas.store';
import { PracticeAreaAdminItem, PracticeAreaPresetFilter } from './practice-areas.models';

/** Structural handle to the deferred editor drawer so @ViewChild does not force eager bundling. */
interface EditorDrawerHandle {
  iconPickerOpen: { (): boolean; set(val: boolean): void };
  requestClose(): void;
}

/**
 * Admin Practice Areas Command Center.
 * Coordinates list/table/analytics views, URL deep-linking, keyboard shortcuts, and deferred overlays.
 */
@Component({
  selector: 'admin-practice-areas',
  standalone: true,
  imports: [
    CommonModule,
    AdminIconComponent,
    TooltipDirective,
    ActionMenuComponent,
    SelectComponent,
    ExportModalComponent,
    PreviewDrawerComponent,
    EditorDrawerComponent,
    ImportModalComponent,
    PracticeAreasAnalyticsComponent,
    AliasMapperModalComponent,
    AuditHistoryModalComponent,
    PracticeAreasCardsComponent,
    PracticeAreasTableComponent,
    AdminSearchInputComponent,
    AdminEmptyStateComponent,
    SkeletonComponent,
    ColumnCustomizerComponent,
    AdminActiveFiltersBarComponent
  ],
  providers: [PracticeAreasStore],
  templateUrl: './practice-areas.component.html',
  styleUrls: ['./practice-areas.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PracticeAreasAdminComponent implements OnInit, OnDestroy {
  @ViewChild('actionMenu') actionMenuRef!: ActionMenuComponent;
  @ViewChild(AdminSearchInputComponent) searchInputComp?: AdminSearchInputComponent;
  @ViewChild('editorDrawerRef') editorDrawerComp?: EditorDrawerHandle;

  private clickTimer: ReturnType<typeof setTimeout> | null = null;

  readonly previewDrawerOpen = this.store.previewDrawerOpen;
  readonly editorOpen = this.store.editorOpen;
  readonly activePreset = this.store.activePreset;
  readonly filterAdvocates = this.store.filterAdvocates;

  constructor(
    private dialog: DialogService,
    private route: ActivatedRoute,
    readonly store: PracticeAreasStore
  ) { }

  /** Handles '/' search focus and stacked Escape dismissal (highest overlay closes first). */
  @HostListener('window:keydown', ['$event'])
  handleKeyboardShortcut(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const isEditing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (event.key === '/' && !isEditing) {
      event.preventDefault();
      this.searchInputComp?.focus();
    } else if (event.key === 'Escape') {
      if (event.defaultPrevented || this.dialog.activeDialog) return;
      if (this.store.openActionMenuArea()) { this.store.closeActionMenu(); return; }
      if (isEditing && target.closest('admin-search-input')) { this.store.clearSearch(); return; }
      if (this.store.historyModalOpen()) this.store.closeHistory();
      else if (this.store.selectedAliasToMap()) this.store.cancelMapAlias();
      else if (this.store.isExportModalOpen()) this.store.isExportModalOpen.set(false);
      else if (this.store.importModalOpen()) this.store.closeImportModal();
      else if (this.store.editorOpen()) {
        if (this.editorDrawerComp?.iconPickerOpen()) this.editorDrawerComp.iconPickerOpen.set(false);
        else if (this.editorDrawerComp) this.editorDrawerComp.requestClose();
        else this.store.closeEditor();
      } else if (this.store.previewDrawerOpen()) {
        this.store.closePreview();
      }
    }
  }

  ngOnInit(): void {
    this.route.queryParams.pipe(takeUntil(this.store.destroy$)).subscribe(params => {
      const viewParam = params['view'];
      if (viewParam === 'table') { this.store.activeTab.set('list'); this.store.viewMode.set('table'); }
      else if (viewParam === 'analytics') {
        this.store.activeTab.set('analytics');
        this.store.loadDemandGapsIfNeeded();
      } else if (viewParam === 'cards') { this.store.activeTab.set('list'); this.store.viewMode.set('cards'); }
      else if (!viewParam && (this.store.viewMode() === 'table' || this.store.activeTab() === 'analytics')) {
        this.store.activeTab.set('list'); this.store.viewMode.set('cards');
      }

      const areaParam = params['area'] || params['inspect'] || params['id'];
      if (areaParam) {
        const clean = String(areaParam).trim();
        if (this.store.areas().length > 0) {
          this.store.openAreaFromRoute(clean);
        } else {
          this.store.cancelRouteAreaResolution();
          this.store.pendingAreaId = clean;
        }
      } else {
        this.store.cancelRouteAreaResolution();
        if (this.store.previewDrawerOpen()) this.store.closePreview(false);
      }
    });

    this.store.loadAreas();
    this.store.loadAnalytics();
  }

  ngOnDestroy(): void {
    if (this.clickTimer) {
      clearTimeout(this.clickTimer);
      this.clickTimer = null;
    }
  }

  applyPreset(preset: PracticeAreaPresetFilter): void { this.store.applyPreset(preset); }
  openPreview(area: PracticeAreaAdminItem, updateUrl = true, tab: PreviewDrawerTab = 'overview'): void { this.store.openPreview(area, updateUrl, tab); }
  openEdit(area: PracticeAreaAdminItem): void { this.store.openEdit(area); }

  /** Delays single-click selection 250ms so double-clicking a row opens the preview drawer cleanly. */
  onRowClick(id: string): void {
    if (this.clickTimer) { clearTimeout(this.clickTimer); this.clickTimer = null; return; }
    this.clickTimer = setTimeout(() => { this.store.toggleSelect(id); this.clickTimer = null; }, 250);
  }

  onRowDblClick(area: PracticeAreaAdminItem): void {
    if (this.clickTimer) { clearTimeout(this.clickTimer); this.clickTimer = null; }
    this.store.openPreview(area);
  }

  toggleActionMenu(area: PracticeAreaAdminItem, buttonTarget: EventTarget | null, event: Event): void {
    event.stopPropagation();
    if (!(buttonTarget instanceof HTMLElement)) return;
    if (this.store.openActionMenuArea()?.id === area.id) { this.store.closeActionMenu(); return; }
    this.store.openActionMenuArea.set(area);
    this.actionMenuRef?.openAt(buttonTarget);
  }

  onDragStart(event: DragEvent, index: number): void {
    if (!this.store.canReorder()) { event.preventDefault(); return; }
    this.store.draggedIndex.set(index);
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', index.toString()); }
  }

  onDragOver(event: DragEvent): void {
    if (!this.store.canReorder()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  onDrop(event: DragEvent, targetIndex: number): void {
    if (!this.store.canReorder()) return;
    event.preventDefault();
    this.store.applyDrop(targetIndex);
  }
}