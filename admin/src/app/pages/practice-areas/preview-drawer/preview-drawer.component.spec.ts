import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { PreviewDrawerComponent } from './preview-drawer.component';
import { AdminApiService } from '../../../core/admin-api.service';
import { ToastService } from '../../../shared/services/toast.service';
import { PracticeAreaAdminItem, PracticeAreaHistoryResponse } from '../practice-areas.models';

describe('PreviewDrawerComponent', () => {
  let apiSpy: jasmine.SpyObj<AdminApiService>;
  let toastSpy: jasmine.SpyObj<ToastService>;

  const makeArea = (id: string, name: string): PracticeAreaAdminItem => ({
    id,
    name,
    icon: 'scale',
    category: 'Civil Law',
    description: `${name} statutory description`,
    subfields: [],
    relevantActs: ['CPC 1908'],
    typicalForums: ['High Court'],
    aliases: [],
    faqs: [],
    forumJourney: [],
    documentsChecklist: [],
    popular: false,
    isPublished: true,
    version: 1
  });

  beforeEach(async () => {
    apiSpy = jasmine.createSpyObj('AdminApiService', ['getPracticeArea', 'getPracticeAreaHistory']);
    toastSpy = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'warning']);

    await TestBed.configureTestingModule({
      imports: [PreviewDrawerComponent],
      providers: [
        { provide: AdminApiService, useValue: apiSpy },
        { provide: ToastService, useValue: toastSpy }
      ]
    }).compileComponents();
  });

  it('prevents stale slow history responses from overwriting newer area history on rapid switch', () => {
    const areaA = makeArea('area-a', 'Area A');
    const areaB = makeArea('area-b', 'Area B');

    const historyA$ = new Subject<PracticeAreaHistoryResponse>();
    const historyB$ = new Subject<PracticeAreaHistoryResponse>();

    apiSpy.getPracticeArea.and.callFake((id: string) =>
      of({ success: true, data: id === 'area-a' ? areaA : areaB })
    );
    apiSpy.getPracticeAreaHistory.and.callFake((id: string) =>
      id === 'area-a' ? historyA$.asObservable() : historyB$.asObservable()
    );

    const fixture = TestBed.createComponent(PreviewDrawerComponent);
    const component = fixture.componentInstance;

    // Open Area A
    component.isOpen = true;
    component.area = areaA;
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, areaA, true)
    });

    // Switch rapidly to Area B before Area A history arrives
    component.area = areaB;
    component.ngOnChanges({
      area: new SimpleChange(areaA, areaB, false)
    });

    // Emit Area B history first, then delayed Area A history
    historyB$.next({
      success: true,
      total: 1,
      data: [{ fieldChanged: 'tagline', previousValue: 'Old B', newValue: 'New B', version: 2 }]
    });
    historyA$.next({
      success: true,
      total: 1,
      data: [{ fieldChanged: 'tagline', previousValue: 'Old A', newValue: 'Stale A', version: 2 }]
    });

    expect(component.historyLogs().length).toBe(1);
    expect(component.historyLogs()[0].newValue).toBe('New B');
  });

  it('wraps relevantActs strings into typed PracticeAreaResolvedAct entries when resolvedActs is absent', () => {
    apiSpy.getPracticeArea.and.returnValue(of({ success: true, data: makeArea('area-c', 'Area C') }));
    apiSpy.getPracticeAreaHistory.and.returnValue(of({ success: true, total: 0, data: [] }));

    const fixture = TestBed.createComponent(PreviewDrawerComponent);
    const component = fixture.componentInstance;
    component.isOpen = true;
    component.area = makeArea('area-c', 'Area C');
    component.ngOnChanges({
      isOpen: new SimpleChange(false, true, true),
      area: new SimpleChange(null, component.area, true)
    });

    expect(component.previewResolvedActs).toEqual([
      {
        name: 'CPC 1908',
        shortName: null,
        year: null,
        sectionCount: 0,
        deepLink: null,
        isResolved: false
      }
    ]);
  });
});