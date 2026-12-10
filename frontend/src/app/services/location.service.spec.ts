import { TestBed } from '@angular/core/testing';
import { LocationService } from './location.service';

describe('LocationService', () => {
  let service: LocationService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(LocationService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('refines coarse ISP geolocation on bare district centroids to the urban city center', () => {
    const coarse = service.refineDetectedCoordinates('Ayodhya, Uttar Pradesh', {
      lat: 26.645,
      lng: 82.049,
      accuracy: 22000
    });

    expect(coarse.refined).toBeTrue();
    expect(coarse.lat).toBeGreaterThan(26.75);
    expect(coarse.lng).toBeGreaterThan(82.15);
  });

  it('preserves high-accuracy device GPS coordinates outside city centers', () => {
    const precise = service.refineDetectedCoordinates('Milkipur, Ayodhya, Uttar Pradesh', {
      lat: 26.5942,
      lng: 81.9091,
      accuracy: 25
    });

    expect(precise.refined).toBeFalse();
    expect(precise.lat).toBeCloseTo(26.5942, 4);
    expect(precise.lng).toBeCloseTo(81.9091, 4);
  });

  it('heals legacy saved NH330A district coordinates automatically via setLocation', () => {
    service.setLocation('Ayodhya, Uttar Pradesh', false, { lat: 26.6382763, lng: 82.0585034 });
    const stored = service.getCoordinates();
    expect(stored).not.toBeNull();
    expect(stored!.lat).toBeCloseTo(26.7991, 3);
    expect(stored!.lng).toBeCloseTo(82.2052, 3);
  });

  it('resolves formatted city-state strings cleanly in getCentroid and heals coarse polygon midpoint', () => {
    const centroid = service.getCentroid('Ayodhya, Uttar Pradesh');
    expect(centroid[0]).toBeCloseTo(26.7991, 3);
    expect(centroid[1]).toBeCloseTo(82.2052, 3);

    const coarseDistrict = service.refineDetectedCoordinates('Bikapur, Ayodhya, Uttar Pradesh', {
      lat: 26.6382763,
      lng: 82.0585034,
      accuracy: 18000
    });
    expect(coarseDistrict.refined).toBeTrue();
    expect(coarseDistrict.lat).toBeCloseTo(26.7991, 3);

    const preciseTown = service.refineDetectedCoordinates('Bikapur, Ayodhya, Uttar Pradesh', {
      lat: 26.5972,
      lng: 82.1376,
      accuracy: 35
    });
    expect(preciseTown.refined).toBeFalse();
  });
});