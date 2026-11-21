import type {
  ImportFormat,
  PreviewCounts,
} from '../services/healthRecordImportService';

export type ImportStep = 'formats' | 'preview' | 'execute';

export type FileCheck = 'ok' | 'wrongType' | 'tooLarge';

export type ImportErrorInfo =
  | { kind: 'aborted' }
  | { kind: 'unauthorized' }
  | { kind: 'invalidSections' }
  | { kind: 'network' }
  | { kind: 'maybeCompleted' }
  | { kind: 'serverMessage'; message?: string }
  | { kind: 'tooLarge' }
  | { kind: 'forbidden' }
  | { kind: 'notFound' }
  | { kind: 'conflict' }
  | { kind: 'server' };

// Count key -> label key and result link. `as const` keeps the label keys as
// literal types so t() can check them against the locale JSON. The links are
// route literals (see src/App.jsx), not buildEntityUrl.
const RECORD_TYPES = {
  condition: {
    labelKey: 'shared:categories.conditions',
    href: '/conditions',
  },
  allergy: {
    labelKey: 'shared:categories.allergies',
    href: '/allergies',
  },
  medication: {
    labelKey: 'shared:categories.medications',
    href: '/medications',
  },
} as const;

export type KnownRecordType = keyof typeof RECORD_TYPES;
export type RecordTypeInfo = (typeof RECORD_TYPES)[KnownRecordType];

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** The `accept` attribute for the file input: every extension with a dot. */
export function acceptAttribute(formats: ImportFormat[]): string {
  return formats
    .flatMap(format => format.extensions)
    .map(extension => `.${extension}`)
    .join(',');
}

/** C-CDA is registered by the server only when its optional package exists. */
export function hasCcda(formats: ImportFormat[]): boolean {
  return formats.some(format => format.key === 'ccda');
}

/** Convenience pre-check before upload; the server stays the authority. */
export function checkFile(
  file: { name: string; size: number },
  formats: ImportFormat[],
  maxBytes: number
): FileCheck {
  const dot = file.name.lastIndexOf('.');
  const extension = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase();
  const allowed = formats.some(format =>
    format.extensions.some(ext => ext.toLowerCase() === extension)
  );
  if (extension === '' || !allowed) {
    return 'wrongType';
  }
  return file.size > maxBytes ? 'tooLarge' : 'ok';
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Records an import would write: new + changed, minus edited when skipped. */
export function writableCount(
  counts: Record<string, PreviewCounts>,
  sections: readonly string[],
  skipEdited: boolean
): number {
  let total = 0;
  for (const section of new Set(sections)) {
    const row = hasOwn(counts, section) ? counts[section] : undefined;
    if (row) {
      total +=
        finiteOrZero(row.new) +
        finiteOrZero(row.changed) -
        (skipEdited ? finiteOrZero(row.edited) : 0);
    }
  }
  return total;
}

/** Label key and link for a known record type; null for an unknown key. */
export function recordTypeInfo(key: string): RecordTypeInfo | null {
  return hasOwn(RECORD_TYPES, key)
    ? RECORD_TYPES[key as KnownRecordType]
    : null;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const { status } = error as { status: unknown };
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

function serverMessageOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const { data } = error as { data: unknown };
    if (typeof data === 'object' && data !== null && 'message' in data) {
      const { message } = data as { message: unknown };
      return typeof message === 'string' && message.trim() !== ''
        ? message
        : undefined;
    }
  }
  return undefined;
}

// The service throws InvalidImportSectionsError before sending anything when
// the section list is empty or ambiguous. Nothing was sent, so it is neither a
// network loss nor a possible import. Matched by name and code so this file
// does not depend on the class itself: the panel tests vi.mock the service
// module, which would replace the class and break an instanceof check.
function isInvalidSections(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (
    name === 'InvalidImportSectionsError' || code === 'IMPORT_SECTIONS_INVALID'
  );
}

// The service refuses a non-boolean skipEdited before any request. Matched by
// code for the same reason as above. Nothing was sent, so it is neither a
// network loss nor a possible import; the generic message makes no claim.
function isInvalidOptions(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'IMPORT_OPTIONS_INVALID'
  );
}

/** Sort a failed import request into the case the panel must show. */
export function classifyImportError(
  error: unknown,
  step: ImportStep
): ImportErrorInfo {
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  ) {
    return { kind: 'aborted' };
  }

  if (isInvalidSections(error)) {
    return { kind: 'invalidSections' };
  }

  if (isInvalidOptions(error)) {
    return { kind: 'server' };
  }

  const status = statusOf(error);
  if (status === undefined) {
    return step === 'execute'
      ? { kind: 'maybeCompleted' }
      : { kind: 'network' };
  }

  switch (status) {
    case 401:
      return { kind: 'unauthorized' };
    case 400:
    case 422: {
      const message = serverMessageOf(error);
      return message === undefined
        ? { kind: 'serverMessage' }
        : { kind: 'serverMessage', message };
    }
    case 413:
      return { kind: 'tooLarge' };
    case 403:
      return { kind: 'forbidden' };
    case 404:
      return { kind: 'notFound' };
    case 409:
      return { kind: 'conflict' };
    case 502:
    case 503:
    case 504:
      return step === 'execute'
        ? { kind: 'maybeCompleted' }
        : { kind: 'server' };
    default:
      return { kind: 'server' };
  }
}
