import mongoose from 'mongoose';

const schedulerLockSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    ownerId: {
      type: String,
      default: null,
      trim: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockExpiresAt: {
      type: Date,
      default: null,
    },
    heartbeatAt: {
      type: Date,
      default: null,
    },
    lastCycleAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

export const SchedulerLock = mongoose.model('SchedulerLock', schedulerLockSchema);
export default SchedulerLock;
