import mongoose, { Document, Schema } from 'mongoose';

export type RightsTelemetryEventType =
  | 'search'
  | 'view'
  | 'notice_download'
  | 'scenario_view'
  | 'diagnostic_eval';

export interface IRightsTelemetryLog extends Document {
  eventType: RightsTelemetryEventType;
  query: string;
  displayQuery: string;
  category?: string;
  rightId?: string;
  scenario?: string;
  city?: string;
  resultCount: number;
  isZeroResult: boolean;
  createdAt: Date;
}

const RightsTelemetryLogSchema = new Schema<IRightsTelemetryLog>(
  {
    eventType: {
      type: String,
      required: true,
      enum: ['search', 'view', 'notice_download', 'scenario_view', 'diagnostic_eval'],
      index: true
    },
    query: { type: String, default: '', trim: true, lowercase: true, index: true },
    displayQuery: { type: String, default: '', trim: true },
    category: { type: String, default: '', trim: true, index: true },
    rightId: { type: String, default: '', trim: true, index: true },
    scenario: { type: String, default: '', trim: true, index: true },
    city: { type: String, default: '', trim: true, index: true },
    resultCount: { type: Number, default: 0 },
    isZeroResult: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: Date.now }
  },
  {
    versionKey: false
  }
);

RightsTelemetryLogSchema.index({ createdAt: -1, eventType: 1 });
RightsTelemetryLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 15552000 }); // 180-day retention

export const RightsTelemetryLogModel = mongoose.model<IRightsTelemetryLog>(
  'RightsTelemetryLog',
  RightsTelemetryLogSchema
);

export default RightsTelemetryLogModel;