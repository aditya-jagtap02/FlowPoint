export const formatDateTime = (value) => {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const formatShortDate = (value) => {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export const formatDurationMs = (ms) => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(1)} s`;
};

export const formatBytes = (bytes) => {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) {
    return '—';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const getScoreTextClass = (score) => {
  if (score === null || score === undefined) return 'text-slate-500';
  if (score >= 80) return 'text-emerald-700';
  if (score >= 50) return 'text-amber-700';
  return 'text-red-700';
};

export const formatFrequencyMinutes = (minutes) => {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return '—';
  }
  if (minutes < 60) {
    return `Every ${minutes} min${minutes === 1 ? '' : 's'}`;
  }
  const hours = minutes / 60;
  if (Number.isInteger(hours)) {
    return `Every ${hours} hr${hours === 1 ? '' : 's'}`;
  }
  return `Every ${hours.toFixed(1)} hrs`;
};

const PAUSED_REASON_LABELS = {
  user_paused: 'Paused manually',
  plan_downgrade_limit: 'Paused by plan limit',
  subscription_expired: 'Subscription expired',
};

export const getPausedReasonLabel = (reason) => {
  if (!reason) {
    return null;
  }
  return PAUSED_REASON_LABELS[reason] || 'Paused';
};

export const validateWebsiteFormInputs = ({ name, url }) => {
  const errors = {};
  const trimmedName = (name || '').trim();
  const trimmedUrl = (url || '').trim();

  if (!trimmedName) {
    errors.name = 'Website name is required.';
  } else if (trimmedName.length < 2) {
    errors.name = 'Website name must be at least 2 characters.';
  } else if (trimmedName.length > 120) {
    errors.name = 'Website name must not exceed 120 characters.';
  }

  if (!trimmedUrl) {
    errors.url = 'Website URL is required.';
  } else if (trimmedUrl.length > 2048) {
    errors.url = 'Website URL must not exceed 2048 characters.';
  } else {
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.url = 'URL must start with http:// or https://.';
      } else if (!parsed.hostname) {
        errors.url = 'Please enter a valid website domain.';
      }
    } catch {
      errors.url = 'Enter a valid URL including http:// or https:// (e.g. https://example.com).';
    }
  }

  return errors;
};

export const getFriendlyErrorMessage = (err, fallbackMessage = 'Request failed. Please try again.') => {
  if (!err) {
    return fallbackMessage;
  }
  if (!err.status && (err.message === 'Network Error' || err.message?.includes('timeout'))) {
    return 'Unable to reach the FlowPilot server. Please verify the backend is running and try again.';
  }
  return err.message || fallbackMessage;
};
