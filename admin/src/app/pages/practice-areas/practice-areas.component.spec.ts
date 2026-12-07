import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { PracticeAreasAdminComponent } from './practice-areas.component';
import { AdminApiService } from '../../core/admin-api.service';
import { ToastService } from '../../shared/services/toast.service';
import { DialogService } from '../../shared/services/dialog.service';
import { DialogComponent } from '../../shared/components/dialog/dialog.component';
import { PracticeAreaAdminItem } from './practice-areas.models';

describe('PracticeAreasAdminComponent Escape stacking behavior', () => {
  let apiSpy: jasmine.SpyObj<AdminApiService>;
  let toastSpy: jasmine.SpyObj<ToastService>;
  let dialogService: DialogService;
  let routerSpy: jasmine.SpyObj<Router>;
  let queryParams$: BehaviorSubject<Record<string, string>>;

  const sampleArea: PracticeAreaAdminItem = {
    id: 'arbitration-adr',
    name: 'Arbitration & Mediation (ADR)',
    category: 'Corporate & Commercial',
    icon: 'scale',
    description: 'Alternative dispute resolution representation.',
    subfields: ['Domestic Arbitration'],
    relevantActs: ['Arbitration and Conciliation Act, 1996'],
    typicalForums: ['Arbitral Tribunal'],
    aliases: ['ADR'],
    faqs: [{ q: 'How are arbitrators appointed?', a: 'Under Section 11.' }],
    forumJourney: [{ stage: 'Notice', forum: 'Arbitral Tribunal' }],
    documentsChecklist: ['Arbitration Agreement'],
    popular: true,
    isPublished: true,
    version: 1
  };

  beforeEach(async () => {
    queryParams$ = new BehaviorSubject<Record<string, string>>({});

    apiSpy = jasmine.createSpyObj('AdminApiService', [
      'getPracticeAreas',
      'getPracticeAreasLookup',
      'getPracticeAreaAnalytics',
      'getPracticeAreaDemandGaps',
      'getPracticeArea',
      'togglePublishPracticeArea'
    ]);
    apiSpy.getPracticeAreas.and.returnValue(of({
      success: true,
      total: 1,
      page: 1,
      limit: 50,
      totalPages: 1,
      categories: ['All', 'Corporate & Commercial'],
      data: [sampleArea]
    }));
    apiSpy.getPracticeAreasLookup.and.returnValue(of({ success: true, total: 0, data: [] }));
    apiSpy.getPracticeAreaAnalytics.and.returnValue(of({
      success: true,
      data: {
        summary: {
          total: 1,
          published: 1,
          drafts: 0,
          popular: 1,
          featured: 0,
          totalAdvocates: 0
        },
        completeness: {
          avgHealthScore: 80,
          lowHealthCount: 0,
          lowHealthUnder80Count: 0,
          missingHindiCount: 1,
          missingActsCount: 0,
          missingFaqsCount: 0,
          missingSimpleCount: 1
        },
        zeroAdvocatePublishedAreas: [],
        categoryCounts: { 'Corporate & Commercial': 1 },
        lawyerSpecializationCount: 0,
        unmatchedSpecializations: []
      }
    }));
    apiSpy.getPracticeAreaDemandGaps.and.returnValue(of({ success: true, total: 0, data: [] }));
    apiSpy.getPracticeArea.and.returnValue(of({ success: true, data: sampleArea }));
    apiSpy.togglePublishPracticeArea.and.returnValue(of({
      success: true,
      data: { id: 'arbitration-adr', isPublished: false, version: 2 }
    }));

    toastSpy = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'warning']);
    routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    routerSpy.navigate.and.returnValue(Promise.resolve(true));

    await TestBed.configureTestingModule({
      imports: [PracticeAreasAdminComponent, DialogComponent],
      providers: [
        { provide: AdminApiService, useValue: apiSpy },
        { provide: ToastService, useValue: toastSpy },
        { provide: Router, useValue: routerSpy },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } }
      ]
    }).compileComponents();

    dialogService = TestBed.inject(DialogService);
  });

  it('closes editor drawer before preview drawer and preserves URL until preview is closed', () => {
    const fixture = TestBed.createComponent(PracticeAreasAdminComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    component.openPreview(sampleArea);
    expect(component.previewDrawerOpen()).toBeTrue();
    expect(routerSpy.navigate).toHaveBeenCalledTimes(1);

    component.openEdit(sampleArea);
    expect(component.editorOpen()).toBeTrue();
    expect(component.previewDrawerOpen()).toBeTrue();
    routerSpy.navigate.calls.reset();

    // First Escape closes Editor Drawer only, keeping Preview Drawer and ?area= URL active
    component.handleKeyboardShortcut(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.editorOpen()).toBeFalse();
    expect(component.previewDrawerOpen()).toBeTrue();
    expect(routerSpy.navigate).not.toHaveBeenCalled();

    // Second Escape closes Preview Drawer and clears ?area= from URL
    component.handleKeyboardShortcut(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.previewDrawerOpen()).toBeFalse();
    expect(routerSpy.navigate).toHaveBeenCalledTimes(1);
  });

  it('does not close drawers underneath an active confirmation dialog on Escape', () => {
    const pageFixture = TestBed.createComponent(PracticeAreasAdminComponent);
    const pageComponent = pageFixture.componentInstance;
    const dialogFixture = TestBed.createComponent(DialogComponent);
    const dialogComponent = dialogFixture.componentInstance;
    pageFixture.detectChanges();
    dialogFixture.detectChanges();

    pageComponent.openPreview(sampleArea);
    pageComponent.openEdit(sampleArea);
    dialogService.danger('Discard Unsaved Changes?', 'Unsaved changes will be lost.');

    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    spyOn(escEvent, 'stopPropagation').and.callThrough();

    dialogComponent.onEscape(escEvent);
    expect(escEvent.defaultPrevented).toBeTrue();
    expect(escEvent.stopPropagation).toHaveBeenCalled();
    expect(dialogService.activeDialog).toBeNull();

    // If defaultPrevented is already true on the same event, window handler ignores it
    pageComponent.handleKeyboardShortcut(escEvent);
    expect(pageComponent.editorOpen()).toBeTrue();
    expect(pageComponent.previewDrawerOpen()).toBeTrue();
  });

  it('focuses search input on "/" shortcut and applies server-backed metric-pill presets via click or keyboard', () => {
    const fixture = TestBed.createComponent(PracticeAreasAdminComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    const searchSpy = spyOn(component.searchInputComp!, 'focus');
    const slashEvent = new KeyboardEvent('keydown', { key: '/', cancelable: true });
    component.handleKeyboardShortcut(slashEvent);
    expect(slashEvent.defaultPrevented).toBeTrue();
    expect(searchSpy).toHaveBeenCalled();

    apiSpy.getPracticeAreas.calls.reset();
    component.applyPreset('zero-lawyers');
    expect(component.activePreset()).toBe('zero-lawyers');
    expect(component.filterAdvocates()).toBe('zero');
    expect(apiSpy.getPracticeAreas).toHaveBeenCalledWith(
      jasmine.objectContaining({ page: 1, advocates: 'zero' })
    );

    // Toggling the same preset resets back to 'all'
    apiSpy.getPracticeAreas.calls.reset();
    component.applyPreset('zero-lawyers');
    expect(component.activePreset()).toBe('all');
    expect(component.filterAdvocates()).toBe('all');
    expect(apiSpy.getPracticeAreas).toHaveBeenCalledWith(
      jasmine.objectContaining({ page: 1 })
    );

    // Keyboard Enter/Space on rendered .metric-pill DOM elements triggers preset filter
    const pills = fixture.nativeElement.querySelectorAll('.metric-pill') as NodeListOf<HTMLElement>;
    expect(pills.length).toBe(6);
    expect(pills[5].getAttribute('role')).toBe('button');
    expect(pills[5].getAttribute('tabindex')).toBe('0');

    apiSpy.getPracticeAreas.calls.reset();
    pills[5].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(component.activePreset()).toBe('zero-lawyers');
    expect(apiSpy.getPracticeAreas).toHaveBeenCalledWith(
      jasmine.objectContaining({ page: 1, advocates: 'zero' })
    );
  });

  it('cancels stale ?area= detail requests on rapid route switches and locks concurrent row toggles', () => {
    const firstArea$ = new Subject<{ success: boolean; data: PracticeAreaAdminItem }>();
    const secondArea$ = new Subject<{ success: boolean; data: PracticeAreaAdminItem }>();
    apiSpy.getPracticeArea.and.returnValues(firstArea$.asObservable(), secondArea$.asObservable());

    const fixture = TestBed.createComponent(PracticeAreasAdminComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    // Switch query params rapidly twice before either request finishes
    queryParams$.next({ area: 'slow-first-id' });
    queryParams$.next({ area: 'fast-second-id' });

    expect(firstArea$.observed).toBeFalse();
    expect(secondArea$.observed).toBeTrue();

    secondArea$.next({
      success: true,
      data: { ...sampleArea, id: 'fast-second-id', name: 'Fast Second Area' }
    });
    expect(component.store.previewArea()?.id).toBe('fast-second-id');

    // Concurrent toggle clicks are locked while an in-flight toggle is active
    const toggle$ = new Subject<{ success: boolean; data: { id: string; isPublished: boolean; version: number } }>();
    apiSpy.togglePublishPracticeArea.and.returnValue(toggle$.asObservable());

    component.store.togglePublish(sampleArea);
    component.store.togglePublish(sampleArea);
    expect(apiSpy.togglePublishPracticeArea).toHaveBeenCalledTimes(1);
    expect(component.store.isMutating(sampleArea.id)).toBeTrue();

    toggle$.next({ success: true, data: { id: sampleArea.id, isPublished: false, version: 2 } });
    expect(component.store.isMutating(sampleArea.id)).toBeFalse();

    // Multiple specific categories do not force a hardcoded General Practice category on new draft creation
    component.store.categories.set(['Corporate & Commercial', 'Criminal Justice']);
    component.store.createAreaFromGap('data privacy');
    expect(component.store.editingArea()?.category).toBe('');
  });

  it('sets listError on catalog failure and warns before opening Draft areas on citizen portal', () => {
    apiSpy.getPracticeAreas.and.returnValue(throwError(() => new Error('Network down')));
    const fixture = TestBed.createComponent(PracticeAreasAdminComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    expect(component.store.listError()).toBeTrue();
    expect(component.store.isLoading()).toBeFalse();
    expect(toastSpy.error).toHaveBeenCalledWith('Failed to load practice areas');

    component.store.openLivePortal({ ...sampleArea, isPublished: false });
    expect(toastSpy.warning).toHaveBeenCalled();
  });
});
