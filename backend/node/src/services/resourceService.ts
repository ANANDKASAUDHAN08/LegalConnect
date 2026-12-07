import { QueryFilter } from 'mongoose';
import LegalResource, { ILegalResource } from '../models/LegalResource';
import HelpHelpline from '../models/HelpHelpline';
import { escapeRegex, sanitizeTextSearchQuery } from '../utils/escapeRegex';

export interface ResourceFilter {
  type?: string;
  city?: string;
  category?: string;
  status?: string;
}

export async function getResources(filter: ResourceFilter = {}) {
  const mongoFilter: QueryFilter<ILegalResource> = {};
  if (filter.type) mongoFilter.type = filter.type as ILegalResource['type'];
  if (filter.city) mongoFilter.city = new RegExp(`^${escapeRegex(filter.city.trim())}`, 'i');
  if (filter.category) mongoFilter.categories = filter.category;
  if (filter.status) mongoFilter.status = filter.status as ILegalResource['status'];

  return await LegalResource.find(mongoFilter).sort({ createdAt: -1 }).limit(200).lean();
}

export async function getHelpNearMe(category?: string, location?: string) {
  const baseFilter: QueryFilter<ILegalResource> = {};
  if (category) baseFilter.categories = category;

  const trimmedLoc = location?.trim() || '';
  const safeTextLoc = sanitizeTextSearchQuery(trimmedLoc);
  const useTextSearch = safeTextLoc.length >= 3 && /[a-zA-Z\u0900-\u097F]{3,}/.test(safeTextLoc);

  let resources: any[] = [];
  if (useTextSearch) {
    try {
      resources = await LegalResource.find(
        { ...baseFilter, $text: { $search: safeTextLoc } },
        { score: { $meta: 'textScore' }, __v: 0 }
      )
        .sort({ score: { $meta: 'textScore' } } as Record<string, 1 | -1 | { $meta: 'textScore' }>)
        .limit(100)
        .lean();
    } catch {
      resources = [];
    }
  }

  if (resources.length === 0) {
    const fallbackFilter: QueryFilter<ILegalResource> = { ...baseFilter };
    if (trimmedLoc) {
      const rx = new RegExp(escapeRegex(trimmedLoc), 'i');
      fallbackFilter.$or = [
        { city: rx },
        { district: rx },
        { state: rx }
      ];
    }
    resources = await LegalResource.find(fallbackFilter, { __v: 0 }).sort({ createdAt: -1 }).limit(100).lean();
  }

  const helplines = await HelpHelpline.find().lean();

  return {
    resources,
    helplines,
    totalFound: resources.length + helplines.length
  };
}

export async function createResource(data: any) {
  const resource = new LegalResource(data);
  return await resource.save();
}

export async function updateResource(id: string, data: any) {
  return await LegalResource.findByIdAndUpdate(id, data, { returnDocument: 'after' });
}

export async function deleteResource(id: string) {
  return await LegalResource.findByIdAndDelete(id);
}