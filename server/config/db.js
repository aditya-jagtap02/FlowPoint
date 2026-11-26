import mongoose from 'mongoose';

const READY_STATE_MAP = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let listenersRegistered = false;

export const sanitizeMongoError = (message = '') =>
  String(message).replace(/(mongodb(?:\+srv)?:\/\/)([^:@\s]+):([^@\s]+)@/gi, '$1***:***@');

const registerConnectionListeners = () => {
  if (listenersRegistered) {
    return;
  }
  listenersRegistered = true;

  mongoose.connection.on('connected', () => {
    const host = mongoose.connection.host || 'unknown-host';
    const dbName = mongoose.connection.name || 'default';
    console.info(`[db] MongoDB connected (host: ${host}, db: ${dbName})`);
  });

  mongoose.connection.on('reconnected', () => {
    console.info('[db] MongoDB reconnected');
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[db] MongoDB disconnected');
  });

  mongoose.connection.on('error', (error) => {
    console.error(`[db] MongoDB connection error: ${sanitizeMongoError(error?.message)}`);
  });
};

export const connectDB = async (mongoUri) => {
  if (!mongoUri || typeof mongoUri !== 'string' || mongoUri.trim() === '') {
    throw new Error('MONGODB_URI is not configured in environment variables.');
  }

  registerConnectionListeners();

  try {
    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 10000,
    });

    if (mongoose.connection.readyState !== 1) {
      throw new Error('Mongoose did not reach connected state.');
    }

    return getDatabaseStatus();
  } catch (error) {
    const safeMessage = sanitizeMongoError(error?.message || 'Unknown MongoDB connection error');
    console.error(`[db] Failed to connect to MongoDB: ${safeMessage}`);
    throw new Error(safeMessage);
  }
};

export const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
};

export const getDatabaseStatus = () => {
  const readyState = mongoose.connection.readyState;
  const connected = readyState === 1;

  return {
    status: READY_STATE_MAP[readyState] || 'unknown',
    connected,
    host: connected ? mongoose.connection.host || null : null,
    name: connected ? mongoose.connection.name || null : null,
  };
};
