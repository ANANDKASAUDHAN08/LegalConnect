import { Component, Input, Output, EventEmitter, signal, computed, ChangeDetectionStrategy, ChangeDetectorRef, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AdminIconComponent } from '../../../shared/components/icon/icon.component';
import { TooltipDirective } from '../../../shared/directives/tooltip.directive';
import { AdminApiService } from '../../../core/admin-api.service';
import { ToastService } from '../../../shared/services/toast.service';
import { HttpErrorResponse } from '@angular/common/http';

/**
 * Bulk JSON batch import modal with drag-and-drop file ingestion, live schema validation,
 * upsert/skip-existing strategy toggle, and downloadable schema template.
 */
@Component({
  selector: 'practice-area-import-modal',
  standalone: true,
  imports: [CommonModule, FormsModule, AdminIconComponent, TooltipDirective],
  templateUrl: './import-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ImportModalComponent implements OnDestroy {
  @Input() isOpen = false;

  @Output() closed = new EventEmitter<void>();
  @Output() imported = new EventEmitter<void>();

  private destroy$ = new Subject<void>();
  private activeReader: FileReader | null = null;

  importJsonText = signal('');
  importError = signal('');
  isImporting = signal(false);
  isDemoPayload = signal(false);
  importTab = signal<'file' | 'paste'>('file');
  importStrategy = signal<'upsert' | 'skip_existing'>('upsert');
  importFileName = signal<string>('');
  importFileSize = signal<string>('');
  isDraggingFile = signal<boolean>(false);

  /**
   * Parses raw JSON input and normalizes root arrays, `{ data: [...] }`, or single area objects.
   */
  private extractImportItems(raw: string): { items: Record<string, unknown>[] | null; error: string } {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return { items: parsed as Record<string, unknown>[], error: '' };
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj['data'])) {
          return { items: obj['data'] as Record<string, unknown>[], error: '' };
        }
        if (obj['id'] || obj['name']) {
          return { items: [obj], error: '' };
        }
      }
      return {
        items: null,
        error: 'JSON root must be an array of objects or contain a { data: [...] } array.'
      };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : '';
      return {
        items: null,
        error: 'JSON Syntax Error: ' + (message || 'Check for missing commas, brackets, or unescaped quotes.')
      };
    }
  }

  // Real-time JSON parsing, validation, and preview stats
  importParsedStats = computed(() => {
    const raw = this.importJsonText().trim();
    if (!raw) {
      return {
        hasData: false,
        valid: false,
        totalCount: 0,
        validCount: 0,
        invalidCount: 0,
        previewNames: [] as string[],
        invalidDetails: [] as string[],
        error: ''
      };
    }
    const { items, error } = this.extractImportItems(raw);
    if (!items) {
      return {
        hasData: true,
        valid: false,
        totalCount: 0,
        validCount: 0,
        invalidCount: 0,
        previewNames: [] as string[],
        invalidDetails: [] as string[],
        error
      };
    }

    let validCount = 0;
    let invalidCount = 0;
    const previewNames: string[] = [];
    const invalidDetails: string[] = [];

    items.forEach((item, idx) => {
      const isObj = Boolean(item && typeof item === 'object');
      const hasName = Boolean(isObj && String(item['name'] || '').trim());
      const hasCategory = Boolean(isObj && String(item['category'] || '').trim());
      if (hasName && hasCategory) {
        validCount++;
        if (previewNames.length < 5) {
          previewNames.push(String(item['name']).trim());
        }
      } else {
        invalidCount++;
        if (invalidDetails.length < 5) {
          if (!isObj) invalidDetails.push(`Record #${idx + 1}: expected a JSON object`);
          else if (!hasName && !hasCategory) invalidDetails.push(`Record #${idx + 1}: missing "name" and "category"`);
          else if (!hasName) invalidDetails.push(`Record #${idx + 1}: missing "name"`);
          else invalidDetails.push(`Record #${idx + 1}: missing "category"`);
        }
      }
    });

    return {
      hasData: true,
      valid: validCount > 0,
      totalCount: items.length,
      validCount,
      invalidCount,
      previewNames,
      invalidDetails,
      error: validCount === 0 ? 'No valid practice areas detected. Each record requires both "name" and "category".' : ''
    };
  });

  constructor(
    private api: AdminApiService,
    private toast: ToastService,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnDestroy(): void {
    this.activeReader?.abort();
    this.activeReader = null;
    this.destroy$.next();
    this.destroy$.complete();
  }

  close(): void {
    if (this.isImporting()) return;
    this.importJsonText.set('');
    this.importError.set('');
    this.importFileName.set('');
    this.importFileSize.set('');
    this.isDraggingFile.set(false);
    this.isDemoPayload.set(false);
    this.closed.emit();
  }

  handleFileUpload(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    this.processSelectedFile(input.files[0]);
    input.value = '';
  }

  /** Validates `.json` extension and 5 MB ceiling before reading file into the import buffer. */
  processSelectedFile(file: File): void {
    if (!file.name.toLowerCase().endsWith('.json')) {
      this.importError.set('Please select a valid .json file.');
      return;
    }
    const maxFileBytes = 5 * 1024 * 1024;
    if (file.size > maxFileBytes) {
      this.importError.set('File exceeds 5 MB limit. Split large catalogs into smaller JSON batches.');
      return;
    }
    this.importFileName.set(file.name);
    this.importFileSize.set((file.size / 1024).toFixed(1) + ' KB');
    this.activeReader?.abort();
    const reader = new FileReader();
    this.activeReader = reader;
    reader.onload = () => {
      this.activeReader = null;
      this.importJsonText.set(typeof reader.result === 'string' ? reader.result : '');
      this.importError.set('');
      this.isDemoPayload.set(false);
      this.toast.info(`Loaded "${file.name}" into import buffer.`);
      this.cdr.markForCheck();
    };
    reader.onerror = () => {
      this.activeReader = null;
      this.importError.set('Failed to read the selected file.');
      this.cdr.markForCheck();
    };
    reader.readAsText(file);
  }

  onFileDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDraggingFile.set(false);
    if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
      this.processSelectedFile(event.dataTransfer.files[0]);
    }
  }

  onFileDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDraggingFile.set(true);
  }

  onFileDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDraggingFile.set(false);
  }

  loadSampleJson(): void {
    const sample = [
      {
        id: 'cyber-crime-data-protection',
        name: 'Cyber Crime & Data Protection',
        name_hi: 'साइबर अपराध एवं डेटा सुरक्षा',
        category: 'Technology & IP',
        tagline: 'Defending digital rights under IT Act 2000 and DPDP Act 2023',
        description: 'Specialized statutory defense across electronic financial fraud, cyber stalking, unauthorized access, and algorithmic privacy disputes under the Digital Personal Data Protection Act.',
        icon: 'shield',
        isPublished: true,
        popular: true,
        isFeatured: true,
        sortOrder: 1,
        relevantActs: [
          'Information Technology Act, 2000',
          'Digital Personal Data Protection Act, 2023',
          'Bharatiya Nyaya Sanhita, 2023'
        ],
        typicalForums: [
          'Cyber Appellate Tribunal (TDSAT)',
          'High Court of Judicature',
          'Adjudicating Officer (IT Act)'
        ],
        subfields: [
          'Electronic Evidence Admissibility',
          'Online Banking & UPI Frauds',
          'Data Breach Statutory Notifications'
        ],
        aliases: ['cyber law', 'hacking', 'crypto fraud', 'data protection']
      },
      {
        id: 'corporate-mergers-acquisitions',
        name: 'Corporate & M&A Governance',
        name_hi: 'कॉर्पोरेट एवं विलय-अधिग्रहण',
        category: 'Corporate & Commercial',
        tagline: 'Cross-border transactional advisory and regulatory restructuring',
        description: 'Advising corporate enterprises on schemes of arrangement, demergers, amalgamation approvals, and antitrust clearance under the Competition Commission of India.',
        icon: 'briefcase',
        isPublished: true,
        popular: true,
        isFeatured: false,
        sortOrder: 2,
        relevantActs: [
          'Companies Act, 2013',
          'Competition Act, 2002',
          'Insolvency and Bankruptcy Code, 2016'
        ],
        typicalForums: [
          'National Company Law Tribunal (NCLT)',
          'NCLAT',
          'Securities Appellate Tribunal (SAT)'
        ],
        subfields: [
          'Schemes of Arrangement',
          'Antitrust Merger Filings',
          'Cross-Border Due Diligence'
        ],
        aliases: ['m&a', 'company law', 'nclt merger', 'corporate restructuring']
      }
    ];
    const json = JSON.stringify(sample, null, 2);
    const bytes = new Blob([json]).size;
    this.importJsonText.set(json);
    this.importFileName.set('sample_practice_areas.json');
    this.importFileSize.set((bytes / 1024).toFixed(1) + ' KB');
    this.importTab.set('paste');
    this.importError.set('');
    this.isDemoPayload.set(true);
    this.toast.info('Loaded sample JSON structure for inspection. Replace with real data before importing.');
  }

  /** Downloads a starter JSON schema template file for offline catalog authoring. */
  downloadSampleTemplate(): void {
    const template = [
      {
        id: 'sample-slug',
        name: 'Sample Legal Discipline',
        name_hi: 'कानूनी अनुशासन उदाहरण',
        category: 'Civil Law',
        tagline: 'Statutory rights advocacy and judicial representation',
        description: 'Comprehensive statutory overview with procedural forums and related bare acts.',
        icon: 'scale',
        isPublished: true,
        popular: false,
        isFeatured: false,
        sortOrder: 1,
        relevantActs: ['Civil Procedure Code, 1908', 'Specific Relief Act, 1963'],
        typicalForums: ['District Court', 'High Court'],
        subfields: ['Declaratory Injunctions', 'Specific Performance'],
        aliases: ['civil disputes', 'injunction suits']
      }
    ];
    const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'practice_areas_template.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.toast.success('Downloaded practice areas JSON schema template.');
  }

  onJsonTextChange(value: string): void {
    this.importJsonText.set(value);
    this.isDemoPayload.set(false);
  }

  formatImportJson(): void {
    const text = this.importJsonText().trim();
    if (!text) return;
    try {
      const parsed = JSON.parse(text);
      this.importJsonText.set(JSON.stringify(parsed, null, 2));
      this.importError.set('');
      this.toast.info('JSON formatted with clean indentation.');
    } catch {
      this.importError.set('Cannot format: Invalid JSON syntax.');
    }
  }

  clearImportData(): void {
    this.importJsonText.set('');
    this.importFileName.set('');
    this.importFileSize.set('');
    this.importError.set('');
    this.isDemoPayload.set(false);
    this.toast.info('Cleared import buffer.');
  }

  /** Submits validated JSON records to the bulk import endpoint and emits refresh signal. */
  executeImport(): void {
    const stats = this.importParsedStats();
    if (!stats.hasData) {
      this.importError.set('Please provide JSON data or select a JSON file.');
      return;
    }
    if (!stats.valid) {
      this.importError.set(stats.error || 'Please correct JSON syntax before importing.');
      return;
    }

    const { items, error } = this.extractImportItems(this.importJsonText().trim());
    if (!items || items.length === 0) {
      this.importError.set(error || 'JSON must contain a non-empty array of practice areas.');
      return;
    }

    this.isImporting.set(true);
    this.api.importPracticeAreas(items, this.importStrategy()).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        const msg = res.message || `Successfully imported ${items.length} practice areas`;
        if (res.upserted === 0 && res.skipped > 0) this.toast.info(msg);
        else this.toast.success(msg);
        this.isImporting.set(false);
        this.imported.emit();
        this.close();
      },
      error: (err: HttpErrorResponse) => {
        this.importError.set(err?.error?.message || 'Failed to import practice areas');
        this.isImporting.set(false);
      }
    });
  }
}