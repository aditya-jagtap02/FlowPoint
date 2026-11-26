import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import User from '../models/User.js';
import { registerSchema } from '../validators/authValidators.js';

const seedAdmin = async () => {
  const adminName = process.env.ADMIN_NAME?.trim() || 'FlowPilot Admin';
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminEmail || !adminPassword) {
    console.error('[seed] ADMIN_EMAIL and ADMIN_PASSWORD environment variables are required.');
    process.exit(1);
  }

  const parsed = registerSchema.safeParse({
    name: adminName,
    email: adminEmail,
    password: adminPassword,
  });

  if (!parsed.success) {
    console.error(`[seed] Invalid admin configuration: ${parsed.error.issues[0]?.message}`);
    process.exit(1);
  }

  try {
    await connectDB(env.MONGODB_URI);

    const existing = await User.findOne({ email: parsed.data.email });
    if (existing) {
      if (existing.role === 'admin') {
        console.info(`[seed] Admin account already exists for ${existing.email}. No changes made.`);
      } else {
        existing.role = 'admin';
        existing.isActive = true;
        existing.isEmailVerified = true;
        await existing.save();
        console.info(`[seed] Existing account ${existing.email} promoted to admin.`);
      }
    } else {
      const admin = await User.create({
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
        role: 'admin',
        isActive: true,
        isEmailVerified: true,
      });
      console.info(`[seed] Created initial admin account: ${admin.email} (id: ${admin._id})`);
    }
  } catch (error) {
    console.error(`[seed] Failed to seed admin account: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await disconnectDB().catch(() => {});
  }
};

seedAdmin();
