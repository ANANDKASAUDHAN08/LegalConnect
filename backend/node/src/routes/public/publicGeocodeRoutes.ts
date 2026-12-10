import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler';
import { getCache, setCache, incrRateLimitKey } from '../../services/statsService';
import { getVerifiedServerGoogleKey } from '../../services/mapConfigService';
import { GEO_CENTROIDS } from '../../utils/geoUtils';

const router = Router();

const INDIA_PHOTON_BBOX = '68.1,6.5,97.4,37.1';
const UPSTREAM_TIMEOUT_MS = 3800;
const USER_AGENT = 'LegalConnect-GIS-Proxy/1.0 (+https://legalconnect.co)';
const SEARCH_CACHE_TTL_SEC = 6 * 60 * 60;       // 6 hours
const FORWARD_CACHE_TTL_SEC = 24 * 60 * 60;     // 24 hours
const REVERSE_CACHE_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

export interface ProxyPlacePrediction {
  displayName: string;
  primaryText: string;
  secondaryText: string;
  lat: number;
  lng: number;
  source: 'google' | 'photon' | 'nominatim' | 'centroid';
  city?: string;
  district?: string;
  state?: string;
  postcode?: string;
}

const inFlightRequests = new Map<string, Promise<any>>();
let lastNominatimCallTs = 0;

function sanitizeQuery(raw: unknown, maxLen = 160): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, maxLen);
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : (fwd || req.ip || req.socket.remoteAddress || 'anon');
  return String(raw).split(',')[0].trim();
}

async function fetchJsonWithTimeout(url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json',
        'Accept-Language': 'en'
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getPhotonFeaturePriority(props: any): number {
  const key = String(props?.osm_key || '').toLowerCase();
  const val = String(props?.osm_value || '').toLowerCase();
  const type = String(props?.type || '').toLowerCase();

  if (key === 'place') {
    if (val === 'city' || val === 'town') return 0;
    if (val === 'suburb' || val === 'neighbourhood' || val === 'locality') return 1;
    if (val === 'village' || val === 'hamlet') return 2;
    return 3;
  }
  if (key === 'boundary' || type === 'county' || val === 'administrative') {
    return 8;
  }
  return 4;
}

async function queryPhoton(
  query: string,
  limit: number,
  biasLat?: number,
  biasLng?: number
): Promise<ProxyPlacePrediction[]> {
  const fetchLimit = Math.max(limit * 2, 8);
  const params = new URLSearchParams({
    q: query,
    limit: String(fetchLimit),
    lang: 'en',
    bbox: INDIA_PHOTON_BBOX
  });
  if (Number.isFinite(biasLat) && Number.isFinite(biasLng)) {
    params.set('lat', String(biasLat));
    params.set('lon', String(biasLng));
  }

  const data = await fetchJsonWithTimeout(`https://photon.komoot.io/api/?${params.toString()}`);
  const features = Array.isArray(data?.features) ? data.features : [];
  const ranked: Array<{ priority: number; item: ProxyPlacePrediction }> = [];

  for (const f of features) {
    const coords = f?.geometry?.coordinates;
    const props = f?.properties || {};
    if (!Array.isArray(coords) || coords.length < 2) continue;

    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    let primaryText =
      props.name || props.street || props.locality || props.district || props.city || props.state || query;
    const isAdminBoundary =
      props.osm_key === 'boundary' &&
      props.type !== 'state' &&
      props.osm_value !== 'state' &&
      !/\b(district|division|tehsil|taluk)\b/i.test(primaryText);
    if (isAdminBoundary) {
      primaryText = `${primaryText} District`;
    }

    const secParts = [
      props.street && props.street !== primaryText ? props.street : '',
      props.district && props.district !== primaryText ? props.district : '',
      props.city && props.city !== primaryText ? props.city : '',
      props.state && props.state !== primaryText ? props.state : '',
      props.postcode || ''
    ].filter(Boolean);
    const secondaryText = Array.from(new Set(secParts)).join(', ') || 'India';
    const displayName = secondaryText && secondaryText !== 'India' ? `${primaryText}, ${secondaryText}` : primaryText;

    ranked.push({
      priority: getPhotonFeaturePriority(props),
      item: {
        displayName,
        primaryText,
        secondaryText,
        lat,
        lng,
        source: 'photon',
        city: props.city || props.district || primaryText,
        district: props.district || props.city,
        state: props.state,
        postcode: props.postcode
      }
    });
  }

  ranked.sort((a, b) => a.priority - b.priority);
  return ranked.map((r) => r.item).slice(0, limit);
}

async function waitForNominatimSlot(): Promise<void> {
  const elapsed = Date.now() - lastNominatimCallTs;
  if (elapsed < 1050) {
    await new Promise((r) => setTimeout(r, 1050 - elapsed));
  }
  lastNominatimCallTs = Date.now();
}

async function queryNominatimSearch(query: string, limit: number): Promise<ProxyPlacePrediction[]> {
  await waitForNominatimSlot();
  const params = new URLSearchParams({
    format: 'json',
    q: query,
    countrycodes: 'in',
    limit: String(limit),
    addressdetails: '1'
  });

  const data = await fetchJsonWithTimeout(`https://nominatim.openstreetmap.org/search?${params.toString()}`);
  if (!Array.isArray(data)) return [];

  return data
    .map((item: any): ProxyPlacePrediction | null => {
      const lat = parseFloat(item.lat);
      const lng = parseFloat(item.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

      const addr = item.address || {};
      const fullName: string = item.display_name || '';
      const parts = fullName.split(',').map((p: string) => p.trim()).filter(Boolean);
      const primaryText = parts[0] || addr.city || addr.town || addr.village || query;
      const secondaryText = parts.slice(1, 4).join(', ') || addr.state || 'India';

      return {
        displayName: fullName || `${primaryText}, ${secondaryText}`,
        primaryText,
        secondaryText,
        lat,
        lng,
        source: 'nominatim',
        city: addr.city || addr.town || addr.state_district,
        district: addr.state_district || addr.city,
        state: addr.state,
        postcode: addr.postcode
      };
    })
    .filter((x): x is ProxyPlacePrediction => x !== null);
}

function searchCentroids(query: string, limit: number): ProxyPlacePrediction[] {
  const q = query.toLowerCase().trim();
  const hits: ProxyPlacePrediction[] = [];
  for (const [key, coords] of Object.entries(GEO_CENTROIDS)) {
    if (key.startsWith(q) || key.includes(q)) {
      const title = key.replace(/\b\w/g, (c) => c.toUpperCase());
      hits.push({
        displayName: `${title}, India`,
        primaryText: title,
        secondaryText: 'India',
        lat: coords.lat,
        lng: coords.lng,
        source: 'centroid',
        city: title
      });
    }
  }
  return hits.slice(0, limit);
}

function findNearestCentroid(lat: number, lng: number): { name: string; lat: number; lng: number } {
  let nearestName = 'New Delhi';
  let nearestCoords = GEO_CENTROIDS['new delhi'] || { lat: 28.6139, lng: 77.2090 };
  let minDist = Infinity;

  for (const [key, coords] of Object.entries(GEO_CENTROIDS)) {
    const d = Math.hypot(lat - coords.lat, lng - coords.lng);
    if (d < minDist) {
      minDist = d;
      nearestName = key.replace(/\b\w/g, (c) => c.toUpperCase());
      nearestCoords = coords;
    }
  }
  return { name: nearestName, ...nearestCoords };
}

async function queryGoogleForward(query: string): Promise<ProxyPlacePrediction | null> {
  const apiKey = await getVerifiedServerGoogleKey();
  if (!apiKey) return null;

  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&components=country:IN&key=${encodeURIComponent(apiKey)}`;
  const data = await fetchJsonWithTimeout(url);
  if (!data || data.status !== 'OK' || !Array.isArray(data.results) || !data.results[0]) {
    return null;
  }

  const top = data.results[0];
  const loc = top.geometry?.location;
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return null;

  const components = Array.isArray(top.address_components) ? top.address_components : [];
  const findComp = (type: string) =>
    components.find((c: any) => Array.isArray(c.types) && c.types.includes(type))?.long_name;

  const city = findComp('locality') || findComp('administrative_area_level_2') || '';
  const state = findComp('administrative_area_level_1') || '';
  const postcode = findComp('postal_code');
  const formatted = top.formatted_address || query;
  const parts = formatted.split(',').map((p: string) => p.trim()).filter(Boolean);

  return {
    displayName: formatted,
    primaryText: parts[0] || city || query,
    secondaryText: parts.slice(1).join(', ') || state || 'India',
    lat: Number(loc.lat),
    lng: Number(loc.lng),
    source: 'google',
    city: city || undefined,
    district: findComp('administrative_area_level_2') || undefined,
    state: state || undefined,
    postcode
  };
}

async function queryGoogleReverse(lat: number, lng: number): Promise<Record<string, any> | null> {
  const apiKey = await getVerifiedServerGoogleKey();
  if (!apiKey) return null;

  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${encodeURIComponent(apiKey)}`;
  const data = await fetchJsonWithTimeout(url);
  if (!data || data.status !== 'OK' || !Array.isArray(data.results) || !data.results[0]) {
    return null;
  }

  const top = data.results[0];
  const components = Array.isArray(top.address_components) ? top.address_components : [];
  const findComp = (type: string) =>
    components.find((c: any) => Array.isArray(c.types) && c.types.includes(type))?.long_name;

  const sublocality = findComp('sublocality_level_1') || findComp('sublocality') || findComp('neighborhood') || '';
  const city = findComp('locality') || findComp('administrative_area_level_2') || '';
  const state = findComp('administrative_area_level_1') || '';
  const shortParts = Array.from(new Set([sublocality, city, state].filter(Boolean)));

  return {
    address: top.formatted_address,
    shortAddress: shortParts.join(', ') || top.formatted_address,
    city,
    district: findComp('administrative_area_level_2') || city,
    state,
    postcode: findComp('postal_code'),
    source: 'google'
  };
}

async function runDeduplicated<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key);
  if (existing) return existing;
  const promise = fn().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}

async function checkMissRateLimit(req: Request, res: Response): Promise<boolean> {
  const ip = getClientIp(req);
  const { count } = await incrRateLimitKey(`rate:geocode:${ip}`, 60);
  if (count > 80) {
    res.status(429).json({
      success: false,
      message: 'Geocoding rate limit exceeded cleanly. Please retry in a few seconds.'
    });
    return false;
  }
  return true;
}

// GET /api/legal/geocode/search?q=...&limit=6&lat=...&lng=...
router.get('/geocode/search', asyncHandler(async (req: Request, res: Response) => {
  const q = sanitizeQuery(req.query.q);
  if (q.length < 2) {
    return res.json({ success: true, data: [], cached: false });
  }

  const limit = Math.min(10, Math.max(1, Number(req.query.limit) || 6));
  const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
  const lng = req.query.lng !== undefined ? Number(req.query.lng) : undefined;
  const biasKey = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat!.toFixed(1)},${lng!.toFixed(1)}` : 'in';
  const cacheKey = `geocode:search:v3:${q.toLowerCase()}:${biasKey}:${limit}`;

  const cached = await getCache(cacheKey);
  if (cached) {
    res.set('Cache-Control', 'public, max-age=1800');
    return res.json({ success: true, cached: true, data: cached });
  }

  if (!(await checkMissRateLimit(req, res))) return;

  const results = await runDeduplicated(cacheKey, async () => {
    let remote = await queryPhoton(q, Math.max(limit * 2, 8), lat, lng);
    if (remote.length > limit) {
      remote = remote.slice(0, limit);
    }
    if (remote.length === 0) {
      remote = await queryNominatimSearch(q, limit);
    }
    if (remote.length > 0) {
      await setCache(cacheKey, remote, SEARCH_CACHE_TTL_SEC);
      return remote;
    }
    return searchCentroids(q, limit);
  });

  res.set('Cache-Control', 'public, max-age=1800');
  return res.json({ success: true, cached: false, data: results });
}));

// GET /api/legal/geocode/forward?q=...
router.get('/geocode/forward', asyncHandler(async (req: Request, res: Response) => {
  const q = sanitizeQuery(req.query.q, 220);
  if (!q) {
    return res.json({ success: true, data: null, cached: false });
  }

  const cacheKey = `geocode:forward:v3:${q.toLowerCase()}`;
  const cached = await getCache(cacheKey);
  if (cached) {
    res.set('Cache-Control', 'public, max-age=3600');
    return res.json({ success: true, cached: true, data: cached });
  }

  if (!(await checkMissRateLimit(req, res))) return;

  const result = await runDeduplicated(cacheKey, async () => {
    const googleHit = await queryGoogleForward(q);
    if (googleHit) {
      await setCache(cacheKey, googleHit, FORWARD_CACHE_TTL_SEC);
      return googleHit;
    }
    const photonHits = await queryPhoton(q, 5);
    if (photonHits.length > 0) {
      const hit = photonHits[0];
      await setCache(cacheKey, hit, FORWARD_CACHE_TTL_SEC);
      return hit;
    }
    const nomHits = await queryNominatimSearch(q, 1);
    if (nomHits.length > 0) {
      const hit = nomHits[0];
      await setCache(cacheKey, hit, FORWARD_CACHE_TTL_SEC);
      return hit;
    }
    const centroidHits = searchCentroids(q, 1);
    return centroidHits.length > 0 ? centroidHits[0] : null;
  });

  res.set('Cache-Control', 'public, max-age=3600');
  return res.json({ success: true, cached: false, data: result });
}));

// GET /api/legal/geocode/reverse?lat=...&lng=...
router.get('/geocode/reverse', asyncHandler(async (req: Request, res: Response) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ success: false, message: 'Valid lat and lng query parameters are required.' });
  }

  const gridKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cacheKey = `geocode:reverse:v3:${gridKey}`;
  const cached = await getCache(cacheKey);
  if (cached) {
    res.set('Cache-Control', 'public, max-age=3600');
    return res.json({ success: true, cached: true, data: cached });
  }

  if (!(await checkMissRateLimit(req, res))) return;

  const result = await runDeduplicated(cacheKey, async () => {
    // 0. Verified Google Geocoder (when billing-enabled key is active on server)
    const googlePayload = await queryGoogleReverse(lat, lng);
    if (googlePayload) {
      await setCache(cacheKey, googlePayload, REVERSE_CACHE_TTL_SEC);
      return googlePayload;
    }

    // 1. Nominatim Reverse (zoom=18 for landmark/street/neighbourhood precision in India)
    await waitForNominatimSlot();
    const nomData = await fetchJsonWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`
    );
    if (nomData?.display_name) {
      const addr = nomData.address || {};
      const landmark =
        addr.amenity ||
        addr.building ||
        addr.tourism ||
        addr.historic ||
        addr.leisure ||
        addr.shop ||
        addr.office ||
        '';
      const locality =
        addr.neighbourhood ||
        addr.suburb ||
        addr.quarter ||
        addr.residential ||
        addr.road ||
        addr.hamlet ||
        addr.village ||
        addr.isolated_dwelling ||
        addr.locality ||
        addr.town ||
        addr.county ||
        '';
      const city = addr.city || addr.town || addr.state_district || addr.county || '';
      const state = addr.state || '';
      const shortParts = Array.from(
        new Set([landmark, locality, city, state].filter((p) => typeof p === 'string' && p.trim().length > 0))
      );
      const payload = {
        address: nomData.display_name,
        shortAddress: shortParts.slice(0, 3).join(', ') || nomData.display_name,
        city,
        district: addr.state_district || addr.district || city,
        state,
        postcode: addr.postcode,
        source: 'nominatim'
      };
      await setCache(cacheKey, payload, REVERSE_CACHE_TTL_SEC);
      return payload;
    }

    // 2. Photon Reverse
    const photonData = await fetchJsonWithTimeout(
      `https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&lang=en`
    );
    const props = photonData?.features?.[0]?.properties;
    if (props) {
      const primaryLocal =
        props.name || props.street || props.locality || props.district || props.county || '';
      const parts = [
        primaryLocal,
        props.city || props.district,
        props.state,
        props.postcode
      ].filter(Boolean);
      const address = Array.from(new Set(parts)).join(', ');
      if (address) {
        const payload = {
          address,
          shortAddress: address,
          city: props.city || props.district || '',
          district: props.district || props.city || '',
          state: props.state || '',
          postcode: props.postcode,
          source: 'photon'
        };
        await setCache(cacheKey, payload, REVERSE_CACHE_TTL_SEC);
        return payload;
      }
    }

    // 3. Nearest Offline Centroid
    const nearest = findNearestCentroid(lat, lng);
    return {
      address: nearest.name,
      shortAddress: nearest.name,
      city: nearest.name,
      district: nearest.name,
      state: '',
      source: 'centroid'
    };
  });

  res.set('Cache-Control', 'public, max-age=3600');
  return res.json({ success: true, cached: false, data: result });
}));

// GET /api/legal/geocode/ip-locate — coarse city hint from CDN/proxy GeoIP headers
router.get('/geocode/ip-locate', asyncHandler(async (req: Request, res: Response) => {
  const headerCity = sanitizeQuery(
    req.headers['cf-ipcity'] ||
    req.headers['x-vercel-ip-city'] ||
    req.headers['x-appengine-city'] ||
    req.headers['x-geo-city'],
    80
  );
  const latHdr = Number(req.headers['cf-iplat'] ?? req.headers['x-vercel-ip-latitude']);
  const lngHdr = Number(req.headers['cf-iplong'] ?? req.headers['x-vercel-ip-longitude']);

  if (Number.isFinite(latHdr) && Number.isFinite(lngHdr) && latHdr !== 0 && lngHdr !== 0) {
    const cityLabel = headerCity || findNearestCentroid(latHdr, lngHdr).name;
    return res.json({
      success: true,
      data: { lat: latHdr, lng: lngHdr, address: cityLabel, source: 'ip_header' }
    });
  }

  if (headerCity) {
    const centroid = GEO_CENTROIDS[headerCity.toLowerCase()];
    if (centroid) {
      return res.json({
        success: true,
        data: { lat: centroid.lat, lng: centroid.lng, address: headerCity, source: 'centroid' }
      });
    }
    const hits = await queryPhoton(headerCity, 1);
    if (hits.length > 0) {
      return res.json({
        success: true,
        data: { lat: hits[0].lat, lng: hits[0].lng, address: hits[0].displayName, source: 'photon' }
      });
    }
  }

  return res.json({ success: true, data: null });
}));

export default router;