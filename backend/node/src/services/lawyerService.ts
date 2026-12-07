import Lawyer from '../models/Lawyer';
import PracticeAreaModel from '../models/PracticeArea';
import { deleteCacheKeys, getCache, setCache } from './statsService';
import { invalidatePracticeAreaCache } from './practiceAreaService';
import { escapeRegex, sanitizeTextSearchQuery } from '../utils/escapeRegex';

export async function searchLawyers(params: {
  specialization?: string;
  city?: string;
  q?: string;
  practiceArea?: string;
}) {
  const filter: any = { isVerified: true };

  if (params.practiceArea) {
    const area = await PracticeAreaModel.findOne({
      id: params.practiceArea,
      isPublished: true
    }).lean();
    if (area) {
      const terms = [area.name, ...(area.aliases || [])];
      const escaped = terms.map(t => escapeRegex(t.trim())).filter(t => t.length > 0);
      if (escaped.length > 0) {
        filter.specializations = { $regex: new RegExp(escaped.join('|'), 'i') };
      }
    }
  } else if (params.specialization) {
    filter.specializations = { $regex: new RegExp(escapeRegex(params.specialization), 'i') };
  }

  if (params.city) {
    filter.city = { $regex: new RegExp(`^${escapeRegex(params.city.trim())}`, 'i') };
  }

  const trimmedQ = params.q?.trim() || '';
  const safeTextQ = sanitizeTextSearchQuery(trimmedQ);
  const useTextSearch = safeTextQ.length >= 3 && /[a-zA-Z\u0900-\u097F]{3,}/.test(safeTextQ);
  if (useTextSearch) {
    try {
      const textResults = await Lawyer.find(
        { ...filter, $text: { $search: safeTextQ } },
        { score: { $meta: 'textScore' }, __v: 0 }
      )
        .sort({ score: { $meta: 'textScore' }, rating: -1 } as Record<string, 1 | -1 | { $meta: 'textScore' }>)
        .limit(100)
        .lean();
      if (textResults.length > 0) {
        return textResults;
      }
    } catch {
      // Fallback safely if text index is still building
    }
  }

  if (trimmedQ) {
    const qRegex = new RegExp(escapeRegex(trimmedQ), 'i');
    filter.$or = [
      { name: { $regex: qRegex } },
      { specializations: { $regex: qRegex } },
      { city: { $regex: qRegex } }
    ];
  }

  return await Lawyer.find(filter, { __v: 0 })
    .sort({ rating: -1 })
    .limit(100)
    .lean();
}

export async function getLawyerMeta() {
  const cacheKey = 'legal:lawyers:meta';
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const cities = await Lawyer.distinct('city');
  const specializations = await Lawyer.distinct('specializations');
  const result = {
    cities: cities.sort(),
    specializations: specializations.sort()
  };

  await setCache(cacheKey, result, 600); // 10 minutes cache
  return result;
}

export async function getLawyersByIds(ids: string[]) {
  return await Lawyer.find({ _id: { $in: ids } });
}

export async function getLawyerById(id: string) {
  const cacheKey = `legal:lawyer:${id}`;
  const cached = await getCache(cacheKey);
  if (cached) return cached;

  const lawyer = await Lawyer.findById(id);
  if (lawyer) {
    await setCache(cacheKey, lawyer, 600);
  }
  return lawyer;
}

export async function syncLawyerProfile(email: string, data: any) {
  const safeEmail = escapeRegex(email);
  const updated = await Lawyer.findOneAndUpdate(
    { email: { $regex: new RegExp(`^${safeEmail}$`, 'i') } },
    {
      name: data.name,
      specializations: data.specializations,
      city: data.city,
      experience: Number(data.experience),
      bio: data.bio,
      phone: data.phone,
      email: data.email,
      rating: Number(data.rating || 4.5),
      isVerified: true,
      consultationFee: Number(data.consultationFee || 0),
      inPersonFee: Number(data.inPersonFee || 0),
      casesCompleted: Number(data.casesCompleted || 150),
      successRate: Number(data.successRate || 95),
      officeAddress: data.officeAddress || '',
      education: data.education || '',
      languagesSpoken: data.languagesSpoken || [],
      isAvailable: data.isAvailable !== false,
      avatarUrl: data.avatarUrl || '',
      bannerUrl: data.bannerUrl || '',
      activeCourts: data.activeCourts || [],
      responseTime: data.responseTime || 'Responds within 24 hours',
      workingHours: data.workingHours || { days: 'Mon - Fri', hours: '9:00 AM - 6:00 PM' },
      socialLinks: data.socialLinks || { linkedin: '', website: '', barAssociation: '' },
      faqs: data.faqs || [],
      accolades: data.accolades || [],
      casesList: data.casesList || [],
      availableTimeSlots: data.availableTimeSlots || []
    },
    { returnDocument: 'after', upsert: true }
  );
  if (updated?._id) {
    void deleteCacheKeys([`legal:lawyer:${updated._id}`, 'legal:lawyers:meta']);
  }
  invalidatePracticeAreaCache();
  return updated;
}

export async function deleteSyncedLawyer(email: string) {
  const safeEmail = escapeRegex(email);
  const res = await Lawyer.deleteOne({ email: { $regex: new RegExp(`^${safeEmail}$`, 'i') } });
  void deleteCacheKeys(['legal:lawyers:meta']);
  invalidatePracticeAreaCache();
  return res;
}