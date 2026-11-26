import { useEffect, useState } from 'react';
import { AlertCircle, Globe, Loader2, X } from 'lucide-react';
import {
  createWebsiteRequest,
  updateWebsiteRequest,
} from '../../services/websiteService';
import {
  getFriendlyErrorMessage,
  validateWebsiteFormInputs,
} from '../../utils/formatters';

export function WebsiteFormModal({ isOpen, mode = 'create', initialWebsite = null, onClose, onSaved }) {
  const isEdit = mode === 'edit' && Boolean(initialWebsite);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setName(isEdit ? initialWebsite.name || '' : '');
    setUrl(isEdit ? initialWebsite.url || '' : '');
    setFieldErrors({});
    setSubmitError('');
    setIsSubmitting(false);
  }, [isOpen, isEdit, initialWebsite]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const errors = validateWebsiteFormInputs({ name, url });
    setFieldErrors(errors);
    setSubmitError('');

    if (Object.keys(errors).length > 0) {
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        url: url.trim(),
      };
      const result = isEdit
        ? await updateWebsiteRequest(initialWebsite.id, payload)
        : await createWebsiteRequest(payload);
      await onSaved?.(result.website, isEdit ? 'edit' : 'create');
      onClose();
    } catch (err) {
      setSubmitError(
        getFriendlyErrorMessage(
          err,
          isEdit ? 'Unable to update website settings.' : 'Unable to add website.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="website-modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Globe className="h-4 w-4" />
            </span>
            <div>
              <h2 id="website-modal-title" className="text-base font-semibold text-slate-900">
                {isEdit ? 'Edit Website' : 'Add Website'}
              </h2>
              <p className="text-xs text-slate-500">
                {isEdit
                  ? 'Update the monitored display name or public HTTP/HTTPS target URL.'
                  : 'Register a public HTTP or HTTPS website to begin scheduled and on-demand audits.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4 px-6 py-5">
          {submitError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <div>
            <label htmlFor="website-name-input" className="block text-sm font-medium text-slate-700">
              Website Name
            </label>
            <input
              id="website-name-input"
              type="text"
              required
              maxLength={120}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (fieldErrors.name) {
                  setFieldErrors((prev) => ({ ...prev, name: undefined }));
                }
              }}
              placeholder="e.g. Marketing Site"
              disabled={isSubmitting}
              className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-50 ${
                fieldErrors.name
                  ? 'border-red-300 focus:border-red-500'
                  : 'border-slate-300 focus:border-indigo-500'
              }`}
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label htmlFor="website-url-input" className="block text-sm font-medium text-slate-700">
              Website URL
            </label>
            <input
              id="website-url-input"
              type="url"
              required
              maxLength={2048}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (fieldErrors.url) {
                  setFieldErrors((prev) => ({ ...prev, url: undefined }));
                }
              }}
              placeholder="https://example.com"
              disabled={isSubmitting}
              className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-50 ${
                fieldErrors.url
                  ? 'border-red-300 focus:border-red-500'
                  : 'border-slate-300 focus:border-indigo-500'
              }`}
            />
            {fieldErrors.url ? (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.url}</p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Include <code>http://</code> or <code>https://</code>. Targets are security-validated on the server.
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {isSubmitting
                  ? isEdit
                    ? 'Saving...'
                    : 'Adding...'
                  : isEdit
                    ? 'Save Changes'
                    : 'Add Website'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
