import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import LegalResource from '../models/LegalResource';
import { buildSlsaAuthorityDocuments } from '../data/slsaAuthoritiesSeed';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function seedSlsaData() {
  try {
    await mongoose.connect(process.env.MONGODB_URI as string);
    console.log('✅ Connected to MongoDB');

    const deleted = await LegalResource.deleteMany({
      $or: [{ isStateAuthority: true }, { isNationalAuthority: true }]
    });
    console.log(`🗑️  Deleted ${deleted.deletedCount} old SLSA/NALSA HQ entries`);

    const docs = buildSlsaAuthorityDocuments();
    const result = await LegalResource.insertMany(docs);
    console.log(`🎉 Seeded ${result.length} SLSA entries successfully!`);

    await mongoose.disconnect();
    console.log('🔌 Disconnected from MongoDB');
    process.exit(0);
  } catch (err) {
    console.error('❌ Seeding failed:', err);
    process.exit(1);
  }
}

seedSlsaData();