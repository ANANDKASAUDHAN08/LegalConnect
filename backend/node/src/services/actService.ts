import { QueryFilter } from 'mongoose';
import HelpCategory from '../models/HelpCategory';
import LegalResource from '../models/LegalResource';
import HelpHelpline from '../models/HelpHelpline';
import BareAct, { ISectionDocument, SectionModel } from '../models/BareAct';
import { getCache, setCache } from './statsService';
import { escapeRegex } from '../utils/escapeRegex';

export async function getHelpCategories() {
  const cacheKey = 'legal:help:categories:v3';
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const [rawCategories, countAgg] = await Promise.all([
    HelpCategory.find().lean(),
    LegalResource.aggregate<{ _id: string; count: number }>([
      { $unwind: '$categories' },
      { $group: { _id: '$categories', count: { $sum: 1 } } }
    ])
  ]);

  const countsByCategory = new Map<string, number>();
  for (const row of countAgg) {
    countsByCategory.set(String(row._id), row.count);
  }

  const result = rawCategories.map(cat => ({
    ...cat,
    resourceCount: countsByCategory.get(String(cat.id)) ?? 0
  }));

  await setCache(cacheKey, result, 600);
  return result;
}

export async function getHelplines() {
  const cacheKey = 'legal:info:helplines';
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const helplines = await HelpHelpline.find().lean();
  await setCache(cacheKey, helplines, 600);
  return helplines;
}

export async function getBareActs() {
  const cacheKey = 'legal:laws:all';
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const acts = await BareAct.find(
    {},
    'actName shortName year description category act_code legacy_short_names hierarchical_id updatedAt'
  ).sort({ actName: 1 }).lean();
  await setCache(cacheKey, acts, 3600);
  return acts;
}

export async function getBareActByShortName(shortName: string) {
  const cleanShortName = shortName.trim().toUpperCase();
  const cacheKey = `legal:laws:act:${cleanShortName}`;
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const act = await BareAct.findOne({ shortName: new RegExp(`^${escapeRegex(shortName.trim())}$`, 'i') }).lean();
  if (act) {
    await setCache(cacheKey, act, 3600);
  }
  return act;
}

export async function getSectionByNumber(actShortName: string, sectionNumber: string) {
  const cleanShortName = actShortName.trim().toUpperCase();
  const cacheKey = `legal:laws:sec:${cleanShortName}:${sectionNumber.trim()}`;
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const section = await SectionModel.findOne({
    actShortName: new RegExp(`^${escapeRegex(actShortName.trim())}$`, 'i'),
    section_number: new RegExp(`^${escapeRegex(sectionNumber.trim())}$`, 'i')
  }).lean();

  if (section) {
    await setCache(cacheKey, section, 3600);
  }
  return section;
}

export async function searchSections(query: string, actShortName?: string) {
  const filter: QueryFilter<ISectionDocument> = {};
  if (actShortName) filter.actShortName = new RegExp(`^${escapeRegex(actShortName.trim())}$`, 'i');
  if (query && query.trim()) {
    const rx = new RegExp(escapeRegex(query.trim()), 'i');
    filter.$or = [
      { title: rx },
      { clean_title: rx },
      { section_number: rx },
      { content: rx }
    ];
  }
  return await SectionModel.find(filter).limit(50).lean();
}