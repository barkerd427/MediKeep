import { apiClient } from './apiClient';

export interface ImportFormat {
  key: string;
  name: string;
  extensions: string[];
}

export interface ImportFormatsResponse {
  formats: ImportFormat[];
  max_file_size_bytes: number;
}

export interface PreviewCounts {
  new: number;
  duplicate: number;
  changed: number;
  edited: number;
}

export interface FilePatient {
  full_name?: string | null;
  birth_date?: string | null;
  gender?: string | null;
}

export interface ImportPreviewResponse {
  source: string;
  format_key: string;
  total_resources: number;
  counts: Record<string, PreviewCounts>;
  unsupported: Record<string, number>;
  patient: FilePatient | null;
  warnings: string[];
}

export interface ExecuteCounts {
  created: number;
  updated: number;
  skipped_duplicate: number;
  skipped_edited: number;
}

export interface ImportExecuteResponse {
  source: string;
  format_key: string;
  import_batch_id: string;
  counts: Record<string, ExecuteCounts>;
  unsupported: Record<string, number>;
  warnings: string[];
}

export interface ExecuteOptions {
  sections: string[];
  skipEdited: boolean;
}

export const IMPORT_SECTIONS_INVALID = 'IMPORT_SECTIONS_INVALID';
export const IMPORT_OPTIONS_INVALID = 'IMPORT_OPTIONS_INVALID';

/**
 * Thrown before any request when the section list cannot be sent safely.
 * A network failure also has no `status`, so callers must tell this apart by
 * the class or its `code`.
 */
export class InvalidImportSectionsError extends Error {
  readonly code = IMPORT_SECTIONS_INVALID;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidImportSectionsError';
  }
}

/**
 * The server splits `sections` on commas and treats an empty value as
 * "import everything", so normalise first and refuse anything ambiguous.
 */
function normaliseSections(sections: unknown): string[] {
  if (
    !Array.isArray(sections) ||
    !sections.every((entry): entry is string => typeof entry === 'string')
  ) {
    throw new InvalidImportSectionsError(
      'executeImport sections must be an array of strings'
    );
  }
  if (sections.some(section => section.includes(','))) {
    throw new InvalidImportSectionsError(
      'executeImport sections must not contain commas'
    );
  }
  const chosen = [
    ...new Set(sections.map(section => section.trim()).filter(Boolean)),
  ];
  if (chosen.length === 0) {
    throw new InvalidImportSectionsError(
      'executeImport requires at least one section'
    );
  }
  return chosen;
}

const BASE = '/health-records';

/**
 * List the import formats the server accepts and its upload size limit.
 */
export async function getImportFormats(
  signal?: AbortSignal
): Promise<ImportFormatsResponse> {
  const response = await apiClient.get(`${BASE}/import/formats`, {
    options: { signal },
  });
  return response.data as ImportFormatsResponse;
}

/**
 * Upload a file and get back what an import would do, without writing.
 */
export async function previewImport(
  patientId: number,
  file: File,
  signal?: AbortSignal
): Promise<ImportPreviewResponse> {
  const formData = new FormData();
  formData.append('file', file);
  const response = await apiClient.postForm(
    `${BASE}/patient/${patientId}/import/preview`,
    formData,
    { options: { signal } }
  );
  return response.data as ImportPreviewResponse;
}

/**
 * Import the chosen record types. Deliberately takes no abort signal: an
 * execute that has started must not be cancelled from the browser, because
 * the server commits at the end and the outcome would be unknown.
 */
export async function executeImport(
  patientId: number,
  file: File,
  options: ExecuteOptions
): Promise<ImportExecuteResponse> {
  const chosen = normaliseSections(options?.sections);
  if (typeof options.skipEdited !== 'boolean') {
    // Tagged so callers can tell this pre-request failure from a lost
    // connection: nothing was sent.
    throw Object.assign(new TypeError('skipEdited must be a boolean'), {
      code: IMPORT_OPTIONS_INVALID,
    });
  }
  const formData = new FormData();
  formData.append('file', file);
  formData.append('sections', chosen.join(','));
  formData.append('skip_edited', String(options.skipEdited));
  const response = await apiClient.postForm(
    `${BASE}/patient/${patientId}/import/execute`,
    formData
  );
  return response.data as ImportExecuteResponse;
}
