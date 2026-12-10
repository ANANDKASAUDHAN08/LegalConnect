import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { LocationMapModalComponent } from './location-map-modal.component';
import { ThemeService } from '../../services/theme.service';
import { GoogleMapsLoaderService } from '../../services/google-maps-loader.service';
import { FreeMapEngineService, FreeMapController } from '../../services/free-map-engine.service';
import { GeocodingService } from '../../services/geocoding.service';
import { FreePlacesAutocompleteService, FreeAutocompleteOptions } from '../../services/free-places-autocomplete.service';
import { LocationService } from '../../services/location.service';
import { SnackbarService } from '../../services/snackbar.service';

describe('LocationMapModalComponent', () => {
  let fixture: ComponentFixture<LocationMapModalComponent>;
  let component: LocationMapModalComponent;
  let capturedAutocompleteOpts: FreeAutocompleteOptions | null = null;
  let geocodingSpy: jasmine.SpyObj<GeocodingService>;
  let locationSpy: jasmine.SpyObj<LocationService>;

  beforeEach(async () => {
    capturedAutocompleteOpts = null;

    const fakeMarker = {
      setPosition: jasmine.createSpy('setPosition'),
      bounce: jasmine.createSpy('bounce'),
      remove: jasmine.createSpy('remove')
    };

    const fakeController: Partial<FreeMapController> = {
      engine: 'maplibre',
      addMarker: jasmine.createSpy('addMarker').and.returnValue(fakeMarker),
      onClick: jasmine.createSpy('onClick'),
      onReady: jasmine.createSpy('onReady').and.callFake((cb: () => void) => cb()),
      panTo: jasmine.createSpy('panTo'),
      setAccuracyCircle: jasmine.createSpy('setAccuracyCircle'),
      clearAccuracyCircle: jasmine.createSpy('clearAccuracyCircle'),
      destroy: jasmine.createSpy('destroy')
    };

    geocodingSpy = jasmine.createSpyObj<GeocodingService>('GeocodingService', [
      'forwardGeocode',
      'reverseGeocode',
      'locateByIp'
    ]);
    geocodingSpy.reverseGeocode.and.resolveTo('Raisina Hill, New Delhi, Delhi');
    geocodingSpy.forwardGeocode.and.resolveTo({ lat: 28.6139, lng: 77.2090, address: 'New Delhi, Delhi', source: 'nominatim' });
    geocodingSpy.locateByIp.and.resolveTo(null);

    locationSpy = jasmine.createSpyObj<LocationService>('LocationService', [
      'getCoordinates',
      'getCurrentLocation',
      'refineDetectedCoordinates'
    ]);
    locationSpy.getCoordinates.and.returnValue({ lat: 28.6139, lng: 77.2090 });
    locationSpy.getCurrentLocation.and.returnValue('Raisina Hill, New Delhi, Delhi');
    locationSpy.refineDetectedCoordinates.and.callFake((_addr, coords) => ({
      lat: coords.lat,
      lng: coords.lng,
      refined: false
    }));

    const mapsLoaderMock = {
      fallbackTriggered$: new Subject<string>().asObservable(),
      load: jasmine.createSpy('load').and.resolveTo(false),
      canUseGoogle: jasmine.createSpy('canUseGoogle').and.returnValue(false)
    };

    const freeMapEngineMock = {
      createMap: jasmine.createSpy('createMap').and.resolveTo(fakeController),
      buildPinMarkerHtml: jasmine.createSpy('buildPinMarkerHtml').and.returnValue('<div>pin</div>')
    };

    const freeAutocompleteMock = {
      attach: jasmine.createSpy('attach').and.callFake((_el: HTMLInputElement, opts: FreeAutocompleteOptions) => {
        capturedAutocompleteOpts = opts;
        return { destroy: () => { } };
      })
    };

    const themeMock = {
      isDarkMode: () => false,
      registerMap: () => () => { },
      applyMapTheme: () => { }
    };

    const snackbarMock = {
      show: jasmine.createSpy('show')
    };

    await TestBed.configureTestingModule({
      imports: [LocationMapModalComponent],
      providers: [
        { provide: ThemeService, useValue: themeMock },
        { provide: GoogleMapsLoaderService, useValue: mapsLoaderMock },
        { provide: FreeMapEngineService, useValue: freeMapEngineMock },
        { provide: GeocodingService, useValue: geocodingSpy },
        { provide: FreePlacesAutocompleteService, useValue: freeAutocompleteMock },
        { provide: LocationService, useValue: locationSpy },
        { provide: SnackbarService, useValue: snackbarMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(LocationMapModalComponent);
    component = fixture.componentInstance;
    component.initialCity = 'Raisina Hill, New Delhi, Delhi';
    component.initialLat = 28.6139;
    component.initialLng = 77.2090;
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('does not autofill searchQuery with initial current location and hides clear button when empty', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.detectedAddress).toBe('Raisina Hill, New Delhi, Delhi');
    expect(component.searchQuery).toBe('');
    expect(fixture.nativeElement.querySelector('button[aria-label="Clear search field"]')).toBeNull();
  });

  it('does not autofill searchQuery when reverseGeocode runs after map click or drag', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    geocodingSpy.reverseGeocode.and.resolveTo('Connaught Place, New Delhi');
    await component.reverseGeocode(28.6315, 77.2167);
    fixture.detectChanges();

    expect(component.detectedAddress).toBe('Connaught Place, New Delhi');
    expect(component.searchQuery).toBe('');
  });

  it('does not autofill searchQuery when Use My Location updates coordinates', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    geocodingSpy.reverseGeocode.and.resolveTo('Sector 18, Noida, Uttar Pradesh');
    spyOn(navigator.geolocation, 'getCurrentPosition').and.callFake((success) => {
      success({
        coords: { latitude: 28.5706, longitude: 77.3261, accuracy: 50 } as GeolocationCoordinates,
        timestamp: Date.now()
      } as GeolocationPosition);
    });

    component.useMyLocation();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.detectedAddress).toBe('Sector 18, Noida, Uttar Pradesh');
    expect(component.searchQuery).toBe('');
  });

  it('fills searchQuery when user picks from search bar autocomplete and clears it via cross button', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(capturedAutocompleteOpts).not.toBeNull();
    capturedAutocompleteOpts!.onSelect({
      displayName: 'India Gate, New Delhi',
      primaryText: 'India Gate',
      secondaryText: 'New Delhi, Delhi',
      lat: 28.6129,
      lng: 77.2295,
      source: 'photon'
    });
    fixture.detectChanges();

    expect(component.detectedAddress).toBe('India Gate, New Delhi');
    expect(component.searchQuery).toBe('India Gate, New Delhi');

    const clearBtn = fixture.nativeElement.querySelector('button[aria-label="Clear search field"]') as HTMLButtonElement | null;
    expect(clearBtn).not.toBeNull();

    clearBtn!.click();
    fixture.detectChanges();

    expect(component.searchQuery).toBe('');
    expect(fixture.nativeElement.querySelector('button[aria-label="Clear search field"]')).toBeNull();
  });
});