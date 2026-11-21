import type { ReactElement } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import render from '../../../test-utils/render';
import logger from '../../../services/logger';
import { useCurrentPatient } from '../../../hooks/useGlobalData';
import { usePatientPermissions } from '../../../hooks/usePatientPermissions';
import {
  executeImport,
  getImportFormats,
  InvalidImportSectionsError,
  previewImport,
} from '../../../services/healthRecordImportService';
import HealthRecordImportPanel from '../HealthRecordImportPanel';

vi.mock('../../../services/healthRecordImportService', () => ({
  getImportFormats: vi.fn(),
  previewImport: vi.fn(),
  executeImport: vi.fn(),
  InvalidImportSectionsError: class InvalidImportSectionsError extends Error {
    readonly code = 'IMPORT_SECTIONS_INVALID';
    constructor(message: string) {
      super(message);
      this.name = 'InvalidImportSectionsError';
    }
  },
}));
vi.mock('../../../hooks/useGlobalData', () => ({
  useCurrentPatient: vi.fn(),
}));
vi.mock('../../../hooks/usePatientPermissions', () => ({
  usePatientPermissions: vi.fn(),
}));
vi.mock('../../../hooks/useDateFormat', () => ({
  useDateFormat: () => ({ formatDate: (value: string) => `fmt:${value}` }),
}));
vi.mock('../../../services/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../contexts/UserPreferencesContext', () => ({
  useUserPreferences: () => ({ unitSystem: 'imperial' }),
  UserPreferencesProvider: ({ children }: { children: unknown }) => children,
}));

const mockFormats = vi.mocked(getImportFormats);
const mockPreview = vi.mocked(previewImport);
const mockExecute = vi.mocked(executeImport);
const mockUsePatient = vi.mocked(useCurrentPatient);
const mockPermissions = vi.mocked(usePatientPermissions);
const mockLogError = vi.mocked(logger.error);

const WIKI_URL =
  'https://github.com/afairgiant/MediKeep/wiki/Health-Record-Import';

const FHIR = { key: 'fhir_bundle', name: 'FHIR Bundle', extensions: ['json'] };
const CCDA = {
  key: 'ccda',
  name: 'C-CDA / MyChart',
  extensions: ['xml', 'zip'],
};
const FORMATS_BOTH = {
  formats: [FHIR, CCDA],
  max_file_size_bytes: 50 * 1024 * 1024,
};
const FORMATS_FHIR = {
  formats: [FHIR],
  max_file_size_bytes: 50 * 1024 * 1024,
};

const PATIENT = {
  id: 7,
  first_name: 'Quinn',
  last_name: 'Testfield',
  birth_date: '1990-01-01',
};

const PREVIEW = {
  source: 'fhir',
  format_key: 'fhir_bundle',
  total_resources: 6,
  counts: {
    condition: { new: 2, duplicate: 1, changed: 1, edited: 1 },
    allergy: { new: 1, duplicate: 0, changed: 0, edited: 0 },
  },
  unsupported: { Observation: 3 },
  patient: {
    full_name: 'Jamie Example',
    birth_date: '1980-02-03',
    gender: 'female',
  },
  warnings: ['The name in the file differs from the selected patient.'],
};

const EXECUTED = {
  source: 'fhir',
  format_key: 'fhir_bundle',
  import_batch_id: 'batch-123',
  counts: {
    condition: {
      created: 2,
      updated: 1,
      skipped_duplicate: 1,
      skipped_edited: 0,
    },
    allergy: {
      created: 1,
      updated: 0,
      skipped_duplicate: 0,
      skipped_edited: 0,
    },
    device: { created: 4, updated: 0, skipped_duplicate: 0, skipped_edited: 0 },
  },
  unsupported: {},
  warnings: ['Repeated on the result screen.'],
};

const apiError = (status: number | undefined, data?: unknown) =>
  Object.assign(new Error('request failed'), { status, data });

const makeFile = (name = 'record.json', body = '{"resourceType":"Bundle"}') =>
  new File([body], name, { type: 'application/json' });

const patientHook = (overrides: Record<string, unknown> = {}) => ({
  patient: PATIENT,
  loading: false,
  error: null,
  refresh: vi.fn(),
  hasData: true,
  ...overrides,
});

const fileInputOf = (container: HTMLElement) =>
  container.querySelector('input[type=file]') as HTMLInputElement;

const deferred = <T,>() => {
  let resolve!: (_value: T) => void;
  let reject!: (_reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const user = () => userEvent.setup({ applyAccept: false });

async function renderReady(
  props: { onBusyChange?: (_busy: boolean) => void } = {}
) {
  const view = render(<HealthRecordImportPanel {...props} />);
  await waitFor(() =>
    expect(screen.getByLabelText('File to import')).toBeEnabled()
  );
  return { ...view, user: user() };
}

async function choose(
  setup: ReturnType<typeof userEvent.setup>,
  container: HTMLElement,
  file: File = makeFile()
) {
  await setup.upload(fileInputOf(container), file);
  return file;
}

async function previewReady() {
  const view = await renderReady();
  const file = await choose(view.user, view.container);
  await view.user.click(screen.getByRole('button', { name: 'Preview' }));
  await screen.findByRole('heading', { name: 'Review before importing' });
  return { ...view, file };
}

const importButton = () => screen.getByRole('button', { name: 'Import' });

beforeEach(() => {
  // clearAllMocks keeps the global ResizeObserver/matchMedia mocks from
  // setupTests.js intact; only this file's own mocks are reset.
  vi.clearAllMocks();
  [
    mockFormats,
    mockPreview,
    mockExecute,
    mockUsePatient,
    mockPermissions,
    mockLogError,
  ].forEach(mock => mock.mockReset());
  window.history.pushState({}, '', '/');
  mockFormats.mockResolvedValue(FORMATS_BOTH);
  mockPreview.mockResolvedValue(PREVIEW);
  mockExecute.mockResolvedValue(EXECUTED);
  mockUsePatient.mockReturnValue(patientHook());
  mockPermissions.mockReturnValue({ isViewOnly: false } as ReturnType<
    typeof usePatientPermissions
  >);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const LOG_MESSAGE = 'Health record import request failed';

describe('HealthRecordImportPanel patient states', () => {
  it('shows the loader, not the no-patient note, while the hook is idle', () => {
    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    render(<HealthRecordImportPanel />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByText('No patient selected')).not.toBeInTheDocument();
  });

  it('shows the no-patient note only after loading went false, true, false', async () => {
    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    const view = render(<HealthRecordImportPanel />);
    expect(screen.queryByText('No patient selected')).not.toBeInTheDocument();

    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, loading: true })
    );
    view.rerender(<HealthRecordImportPanel />);
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByText('No patient selected')).not.toBeInTheDocument();

    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    view.rerender(<HealthRecordImportPanel />);
    expect(await screen.findByText('No patient selected')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const setup = user();
    await setup.click(screen.getByRole('button', { name: 'Go to Dashboard' }));
    expect(window.location.pathname).toBe('/dashboard');
  });

  it('ends loading when the first render is already loading and then finishes', async () => {
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, loading: true })
    );
    const view = render(<HealthRecordImportPanel />);
    expect(screen.getByText('Loading...')).toBeInTheDocument();

    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    view.rerender(<HealthRecordImportPanel />);

    expect(await screen.findByText('No patient selected')).toBeInTheDocument();
  });

  it('shows an alert with Retry for a patient error, and Retry calls refresh', async () => {
    const refresh = vi.fn();
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, error: 'boom', refresh })
    );
    render(<HealthRecordImportPanel />);

    const alert = screen.getByRole('alert');
    expect(
      within(alert).getByText('Could not load the patient')
    ).toBeInTheDocument();
    const setup = user();
    await setup.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows the loader, not the stale error, when a fetch starts again', async () => {
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, error: 'stale' })
    );
    const view = render(<HealthRecordImportPanel />);
    expect(screen.getByRole('alert')).toBeInTheDocument();

    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, error: 'stale', loading: true })
    );
    view.rerender(<HealthRecordImportPanel />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not show view-only while the patient is still loading', () => {
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, loading: true })
    );
    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    render(<HealthRecordImportPanel />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.queryByText('View-only access')).not.toBeInTheDocument();
  });

  it('disables the file input for a view-only patient', async () => {
    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    const { container } = render(<HealthRecordImportPanel />);

    expect(await screen.findByText('View-only access')).toBeInTheDocument();
    // Anchor: the formats have loaded, so only view-only keeps the input off.
    expect(
      await screen.findByText('Maximum file size: 50 MB')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('File to import')).toBeDisabled();
    expect(fileInputOf(container)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('shows the selected patient name and formatted birth date', async () => {
    await renderReady();
    expect(
      screen.getByText(
        'Records will be added to Quinn Testfield, born fmt:1990-01-01'
      )
    ).toBeInTheDocument();
  });
});

describe('HealthRecordImportPanel patient intro and status text', () => {
  it('leaves the date out when the patient has no birth date', async () => {
    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, birth_date: null } })
    );
    await renderReady();
    expect(
      screen.getByText('Records will be added to Quinn Testfield')
    ).toBeInTheDocument();
  });

  it('shows an empty name rather than "null" when the names are missing', async () => {
    mockUsePatient.mockReturnValue(
      patientHook({
        patient: { id: 7, first_name: null, last_name: null, birth_date: null },
      })
    );
    const { container } = await renderReady();
    expect(container.textContent).not.toMatch(/null|undefined/);
    expect(screen.getByText('Records will be added to')).toBeInTheDocument();
  });

  it('keeps the status text for no patient', async () => {
    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    const view = render(<HealthRecordImportPanel />);
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, loading: true })
    );
    view.rerender(<HealthRecordImportPanel />);
    mockUsePatient.mockReturnValue(patientHook({ patient: null }));
    view.rerender(<HealthRecordImportPanel />);

    await screen.findByText('No patient selected');
    expect(screen.getByRole('status')).toHaveTextContent(
      'No patient is selected.'
    );
  });

  it('keeps the status text while the preview is read', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const { user: setup, container } = await renderReady();
    await choose(setup, container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    expect(screen.getByRole('status')).toHaveTextContent(
      'Reading the file and preparing the preview.'
    );
    await act(async () => pending.resolve(PREVIEW));
  });

  it('keeps the status text when the file has nothing to import', async () => {
    mockPreview.mockResolvedValue({ ...PREVIEW, counts: {}, warnings: [] });
    await previewReady();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preview ready. There is nothing to import.'
    );
  });

  it('lets an execute alert win over "Preview ready" in the status text', async () => {
    mockExecute.mockRejectedValue(apiError(500));
    const view = await previewReady();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preview ready. Review'
    );

    await view.user.click(importButton());
    await screen.findByText('The import did not complete');

    expect(screen.getByRole('status')).toHaveTextContent(
      'Something needs your attention.'
    );
  });
});

describe('HealthRecordImportPanel formats', () => {
  it('keeps the file input disabled until the formats arrive', async () => {
    const pending = deferred<typeof FORMATS_BOTH>();
    mockFormats.mockReturnValue(pending.promise);
    const { container } = render(<HealthRecordImportPanel />);

    expect(screen.getByLabelText('File to import')).toBeDisabled();
    expect(fileInputOf(container)).toBeDisabled();

    await act(async () => pending.resolve(FORMATS_BOTH));
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    expect(fileInputOf(container)).toBeEnabled();
    expect(fileInputOf(container)).toHaveAttribute('accept', '.json,.xml,.zip');
    expect(screen.getByText('Maximum file size: 50 MB')).toBeInTheDocument();
    expect(
      screen.getByText('C-CDA / MyChart (.xml, .zip)')
    ).toBeInTheDocument();
  });

  it('passes an abort signal to the formats request and aborts it on unmount', async () => {
    const pending = deferred<typeof FORMATS_BOTH>();
    mockFormats.mockReturnValue(pending.promise);
    const view = render(<HealthRecordImportPanel />);

    const signal = mockFormats.mock.calls[0]![0] as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.reject(
        Object.assign(new Error('aborted'), { name: 'AbortError' })
      );
    });
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it('shows an alert with Retry when the formats request fails, and Retry loads them', async () => {
    mockFormats.mockRejectedValueOnce(apiError(500));
    render(<HealthRecordImportPanel />);

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('Could not load the import options')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('File to import')).toBeDisabled();

    const setup = user();
    await setup.click(within(alert).getByRole('button', { name: 'Retry' }));

    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockFormats).toHaveBeenCalledTimes(2);
    expect(mockLogError.mock.calls).toStrictEqual([
      [
        LOG_MESSAGE,
        {
          component: 'HealthRecordImportPanel',
          step: 'formats',
          status: 500,
          errorCode: undefined,
        },
      ],
    ]);
  });

  it('shows the same alert with Retry when the formats request has no status', async () => {
    mockFormats.mockRejectedValueOnce(apiError(undefined));
    render(<HealthRecordImportPanel />);

    const title = await screen.findByText('Could not load the import options');
    const alert = title.closest('[role="alert"]') as HTMLElement;
    expect(alert).not.toBeNull();
    expect(
      within(alert).getByRole('button', { name: 'Retry' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('File to import')).toBeDisabled();
  });

  it.each([
    ['a 401', apiError(401)],
    ['an abort', Object.assign(new Error('aborted'), { name: 'AbortError' })],
  ])(
    'shows nothing when the formats request ends with %s',
    async (_label, error) => {
      const pending = deferred<typeof FORMATS_BOTH>();
      mockFormats.mockReturnValue(pending.promise);
      render(<HealthRecordImportPanel />);

      // The request is in flight: the loader is up.
      expect(screen.getByText('Loading...')).toBeInTheDocument();
      await act(async () => pending.reject(error));
      // The request ended: the loader is gone, the input stays disabled, and
      // there is no alert and no retry.
      await waitFor(() =>
        expect(screen.queryByText('Loading...')).not.toBeInTheDocument()
      );
      expect(
        screen.getByText(
          'Records will be added to Quinn Testfield, born fmt:1990-01-01'
        )
      ).toBeInTheDocument();
      expect(screen.getByLabelText('File to import')).toBeDisabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Retry' })
      ).not.toBeInTheDocument();
    }
  );

  it('shows the C-CDA note, whose button opens the wiki page, when ccda is absent', async () => {
    mockFormats.mockResolvedValue(FORMATS_FHIR);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await renderReady();

    expect(
      screen.getByText('C-CDA is not available on this server')
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const setup = user();
    await setup.click(screen.getByRole('button', { name: 'How to enable it' }));
    expect(open).toHaveBeenCalledWith(
      WIKI_URL,
      '_blank',
      'noopener,noreferrer'
    );
  });

  it('does not show the C-CDA note when ccda is available', async () => {
    await renderReady();
    expect(
      screen.getByText('C-CDA / MyChart (.xml, .zip)')
    ).toBeInTheDocument();
    expect(
      screen.queryByText('C-CDA is not available on this server')
    ).not.toBeInTheDocument();
  });
});

describe('HealthRecordImportPanel file checks', () => {
  it('rejects a file with an unlisted extension without calling the service', async () => {
    const { user: setup, container } = await renderReady();
    await choose(setup, container, makeFile('record.exe'));

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('This file type is not supported')
    ).toBeInTheDocument();
    expect(within(alert).getByText(/\.json, \.xml, \.zip/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('rejects a file over the size limit without calling the service', async () => {
    const { user: setup, container } = await renderReady();
    const big = makeFile('record.json');
    Object.defineProperty(big, 'size', { value: 50 * 1024 * 1024 + 1 });
    await choose(setup, container, big);

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('This file is too large')
    ).toBeInTheDocument();
    expect(
      within(alert).getByText('The size limit is 50 MB.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('makes no request when the file cannot be read', async () => {
    const { user: setup, container } = await renderReady();
    const file = makeFile();
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('unreadable'));
    await choose(setup, container, file);
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
    await setup.click(screen.getByRole('button', { name: 'Preview' }));

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('The file could not be read')
    ).toBeInTheDocument();
    expect(
      within(alert).getByText('Choose the file again.')
    ).toBeInTheDocument();
    expect(within(alert).queryByRole('button')).toBeNull();
    // Nothing keeps the unreadable file: it is dropped from the input so that
    // choosing it again fires a change event, and Preview is off until then.
    expect(fileInputOf(container).files).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockLogError.mock.calls).toStrictEqual([
      [
        LOG_MESSAGE,
        {
          component: 'HealthRecordImportPanel',
          step: 'preview',
          status: undefined,
          errorCode: undefined,
        },
      ],
    ]);
    expect(JSON.stringify(mockLogError.mock.calls)).not.toContain(
      'record.json'
    );
  });

  it('clears the alert and re-enables Preview when a valid file follows a rejected one', async () => {
    const { user: setup, container } = await renderReady();
    await choose(setup, container, makeFile('record.exe'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await choose(setup, container, makeFile('record.json'));

    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
    expect(screen.getByText('record.json')).toBeInTheDocument();
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
  });

  it('accepts the same rejected file chosen again, showing the alert again', async () => {
    const { user: setup, container } = await renderReady();
    const bad = makeFile('record.exe');
    await choose(setup, container, bad);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    // The rejected file must not stay selected in the hidden input, or a real
    // browser would not fire a change event when it is picked again.
    expect(fileInputOf(container).files).toHaveLength(0);
    await choose(setup, container, makeFile('record.json'));
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    );

    await choose(setup, container, bad);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(mockPreview).not.toHaveBeenCalled();
  });
});

describe('HealthRecordImportPanel preview', () => {
  it('shows the table with named checkboxes and header scopes', async () => {
    await previewReady();

    const table = screen.getByRole('table');
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map(h => h.textContent)).toEqual([
      'Record type',
      'New',
      'Duplicate',
      'Changed',
      'Edited in MediKeep',
      'Include',
    ]);
    headers.forEach(h => expect(h).toHaveAttribute('scope', 'col'));
    const rowHeader = within(table).getByRole('rowheader', {
      name: 'Conditions',
    });
    expect(rowHeader).toHaveAttribute('scope', 'row');
    const conditionRow = rowHeader.closest('tr') as HTMLElement;
    expect(
      within(conditionRow)
        .getAllByRole('cell')
        .map(c => c.textContent)
    ).toEqual(['2', '1', '1', '1', '']);
    const checkbox = screen.getByRole('checkbox', { name: /conditions/i });
    expect(checkbox).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Import Allergies' })
    ).toBeChecked();
  });

  it('shows unsupported types, the patient in the file with a formatted date, and warnings', async () => {
    await previewReady();

    expect(screen.getByText('Observation: 3')).toBeInTheDocument();
    expect(screen.getByText('Patient in file')).toBeInTheDocument();
    expect(screen.getByText('Name: Jamie Example')).toBeInTheDocument();
    expect(screen.getByText('Born: fmt:1980-02-03')).toBeInTheDocument();
    expect(screen.getByText('Gender: female')).toBeInTheDocument();
    const warnings = screen
      .getAllByRole('alert')
      .find(a => within(a).queryByText('Warnings')) as HTMLElement;
    expect(
      within(warnings).getByText(
        'The name in the file differs from the selected patient.'
      )
    ).toBeInTheDocument();
    // The warnings sit directly above the Import button: the next sibling is
    // the row that holds it.
    expect(warnings.nextElementSibling).toContainElement(importButton());
  });

  it('shows a patient block for a patient with gender only', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      patient: { gender: 'male' },
      warnings: [],
    });
    await previewReady();

    expect(screen.getByText('Patient in file')).toBeInTheDocument();
    expect(screen.getByText('Gender: male')).toBeInTheDocument();
    expect(screen.queryByText(/^Name:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Born:/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'The file gives no full name or birth date to show here.'
      )
    ).not.toBeInTheDocument();
  });

  it('shows a neutral note, not an alert, when the file has no patient', async () => {
    mockPreview.mockResolvedValue({ ...PREVIEW, patient: null, warnings: [] });
    await previewReady();

    expect(
      screen.getByText(
        'The file gives no full name or birth date to show here.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('disables the button, the hidden input and Preview while the preview runs, and has no clear button', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const { user: setup, container } = await renderReady();
    await choose(setup, container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));

    expect(mockPreview).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('File to import')).toBeDisabled();
    expect(fileInputOf(container)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    // Positive check first: the chosen file is shown, so a clear button would
    // be rendered if the input were clearable. Mantine's CloseButton has no
    // accessible name, so look for its class and count the buttons.
    expect(screen.getByText('record.json')).toBeInTheDocument();
    expect(container.querySelector('.mantine-CloseButton-root')).toBeNull();
    expect(
      screen.getAllByRole('button').map(button => button.textContent)
    ).toEqual(['record.json', 'Preview']);

    await act(async () => pending.resolve(PREVIEW));
    await screen.findByRole('heading', { name: 'Review before importing' });
    expect(screen.getByText('record.json')).toBeInTheDocument();
    expect(container.querySelector('.mantine-CloseButton-root')).toBeNull();
    expect(
      screen.getAllByRole('button').map(button => button.textContent)
    ).toEqual(['record.json', 'Import']);
  });

  it('does not start a second preview when Preview is clicked twice in the same tick', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const { user: setup, container } = await renderReady();
    await choose(setup, container);

    const button = screen.getByRole('button', { name: 'Preview' });
    await act(async () => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(mockPreview).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    await act(async () => pending.resolve(PREVIEW));
    await screen.findByRole('heading', { name: 'Review before importing' });
    expect(mockPreview).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no counts', { source: 'fhir', format_key: 'fhir_bundle' }],
    ['null counts', { source: 'fhir', counts: null }],
    ['array counts', { source: 'fhir', counts: [] }],
    ['a null body', null],
    ['a string body', 'OK'],
  ])(
    'shows the generic preview failure, logs once and keeps Preview usable for a 200 with %s',
    async (_label, body) => {
      mockPreview.mockResolvedValue(body as unknown as typeof PREVIEW);
      const view = await renderReady();
      await choose(view.user, view.container);
      await view.user.click(screen.getByRole('button', { name: 'Preview' }));

      expect(await screen.findByText('The preview failed')).toBeInTheDocument();
      expect(
        screen.queryByText('Could not reach the server')
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Review before importing' })
      ).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
      expect(mockLogError.mock.calls).toStrictEqual([
        [
          LOG_MESSAGE,
          {
            component: 'HealthRecordImportPanel',
            step: 'preview',
            status: undefined,
            errorCode: undefined,
          },
        ],
      ]);
    }
  );

  it('shows the preview when unsupported and warnings are missing from the reply', async () => {
    mockPreview.mockResolvedValue({
      source: 'fhir',
      format_key: 'fhir_bundle',
      total_resources: 1,
      counts: PREVIEW.counts,
      patient: null,
    } as unknown as typeof PREVIEW);
    await previewReady();

    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByText('Warnings')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Not imported (unsupported types)')
    ).not.toBeInTheDocument();
  });

  it('shows an unknown record type raw, with a checkbox named after it', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: { device: { new: 1, duplicate: 0, changed: 0, edited: 0 } },
    });
    await previewReady();

    expect(
      within(screen.getByRole('table')).getByRole('rowheader', {
        name: 'device',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Import device' })
    ).toBeChecked();
    expect(importButton()).toBeEnabled();
  });

  it('imports the copy that was previewed', async () => {
    const view = await renderReady();
    const original = makeFile('chart.json');
    const arrayBuffer = vi.spyOn(original, 'arrayBuffer');
    await choose(view.user, view.container, original);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await view.user.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });

    expect(arrayBuffer).toHaveBeenCalledTimes(1);
    const previewed = mockPreview.mock.calls[0]![1];
    const executed = mockExecute.mock.calls[0]![1];
    expect(previewed).toBe(executed);
    expect(previewed).not.toBe(original);
    expect(previewed.name).toBe('chart.json');
    expect(previewed.type).toBe('application/json');
    expect(await previewed.text()).toBe('{"resourceType":"Bundle"}');
    expect(mockPreview.mock.calls[0]![0]).toBe(7);
    expect(mockPreview.mock.calls[0]![2]).toBeInstanceOf(AbortSignal);
    expect(mockExecute.mock.calls[0]![2]).toEqual({
      sections: ['condition', 'allergy'],
      skipEdited: true,
    });
  });

  it('clears the preview when the file changes', async () => {
    const view = await previewReady();
    expect(screen.getByRole('table')).toBeInTheDocument();

    await choose(view.user, view.container, makeFile('other.json'));

    await waitFor(() =>
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    );
    expect(
      screen.queryByRole('button', { name: 'Import' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
  });

  it('shows a note and disables Import when the file has nothing importable', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: {},
      patient: null,
      warnings: [],
    });
    await previewReady();

    expect(
      screen.getByText('Nothing in this file can be imported.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(importButton()).toBeDisabled();
  });

  it('shows a note and disables Import when nothing is new', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: { condition: { new: 0, duplicate: 3, changed: 0, edited: 0 } },
      warnings: [],
    });
    await previewReady();

    expect(
      screen.getByText('There is nothing new to import from this file.')
    ).toBeInTheDocument();
    expect(importButton()).toBeDisabled();
  });

  it('explains a disabled Import when the ticked types have nothing new', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: {
        condition: { new: 2, duplicate: 0, changed: 0, edited: 0 },
        allergy: { new: 0, duplicate: 3, changed: 0, edited: 0 },
      },
      warnings: [],
    });
    const { user: setup } = await previewReady();
    const message = 'The selected record types have nothing new to import.';
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(importButton()).toBeEnabled();

    await setup.click(screen.getByRole('checkbox', { name: /conditions/i }));

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(importButton()).toBeDisabled();
    expect(
      screen.queryByText('There is nothing new to import from this file.')
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preview ready. There is nothing to import.'
    );

    await setup.click(screen.getByRole('checkbox', { name: /conditions/i }));
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(importButton()).toBeEnabled();
  });

  it('lets the skip-edited checkbox decide whether Import is enabled', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: { condition: { new: 0, duplicate: 0, changed: 1, edited: 1 } },
      warnings: [],
    });
    const { user: setup } = await previewReady();
    expect(
      screen.getByText('There is nothing new to import from this file.')
    ).toBeInTheDocument();
    expect(importButton()).toBeDisabled();

    await setup.click(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    );

    expect(
      screen.queryByText('There is nothing new to import from this file.')
    ).not.toBeInTheDocument();
    expect(importButton()).toBeEnabled();
  });
});

describe('HealthRecordImportPanel options and import', () => {
  it('disables Import when no section is checked', async () => {
    const { user: setup } = await previewReady();
    expect(importButton()).toBeEnabled();

    await setup.click(screen.getByRole('checkbox', { name: /conditions/i }));
    await setup.click(screen.getByRole('checkbox', { name: /allergies/i }));

    expect(importButton()).toBeDisabled();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('shows the warning when skip edited is turned off and sends the chosen options', async () => {
    const { user: setup } = await previewReady();
    const skip = screen.getByRole('checkbox', {
      name: 'Skip records I edited in MediKeep',
    });
    expect(skip).toBeChecked();
    const message =
      'Records you edited in MediKeep will be updated from the file. Your notes and tags are kept.';
    expect(screen.queryByText(message)).not.toBeInTheDocument();

    await setup.click(skip);
    expect(screen.getByText(message)).toBeInTheDocument();
    await setup.click(screen.getByRole('checkbox', { name: /allergies/i }));
    await setup.click(importButton());

    await screen.findByRole('heading', { name: 'Import results' });
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const [patientId, , options] = mockExecute.mock.calls[0]!;
    expect(patientId).toBe(7);
    expect(options).toEqual({ sections: ['condition'], skipEdited: false });
  });

  it('sends one execute request when Import is clicked twice', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const { user: setup } = await previewReady();

    const button = importButton();
    await setup.dblClick(button);

    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(importButton()).toBeDisabled();
    await act(async () => pending.resolve(EXECUTED));
    await screen.findByRole('heading', { name: 'Import results' });
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('sends one execute request when Import is clicked twice in the same tick', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    await previewReady();

    const button = importButton();
    await act(async () => {
      button.click();
      button.click();
    });

    expect(mockExecute).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(EXECUTED));
    await screen.findByRole('heading', { name: 'Import results' });
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('disables every control while an execute runs', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const { user: setup, container } = await previewReady();

    await setup.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());

    expect(screen.getByLabelText('File to import')).toBeDisabled();
    expect(fileInputOf(container)).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: /conditions/i })
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    ).toBeDisabled();
    expect(importButton()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Importing records. Please wait.'
    );
    await act(async () => pending.resolve(EXECUTED));
    await screen.findByRole('heading', { name: 'Import results' });
  });

  it('resets skip-edited to checked for every new preview', async () => {
    const view = await previewReady();
    const skip = () =>
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      });
    const warning =
      'Records you edited in MediKeep will be updated from the file. Your notes and tags are kept.';
    await view.user.click(skip());
    expect(skip()).not.toBeChecked();
    expect(screen.getByText(warning)).toBeInTheDocument();

    await choose(view.user, view.container, makeFile('second.json'));
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });

    expect(skip()).toBeChecked();
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });

  it('resets skip-edited to checked after Import another file', async () => {
    const view = await previewReady();
    await view.user.click(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    );
    await view.user.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    await view.user.click(
      screen.getByRole('button', { name: 'Import another file' })
    );

    await choose(view.user, view.container, makeFile('third.json'));
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });

    expect(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    ).toBeChecked();
    expect(mockExecute.mock.calls[0]![2]).toEqual({
      sections: ['condition', 'allergy'],
      skipEdited: false,
    });
  });

  it('calls the latest onBusyChange, not the one from the first render', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = render(<HealthRecordImportPanel onBusyChange={first} />);
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    const setup = user();
    await choose(setup, view.container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    view.rerender(<HealthRecordImportPanel onBusyChange={second} />);

    await setup.click(importButton());
    await act(async () => pending.resolve(EXECUTED));
    await screen.findByRole('heading', { name: 'Import results' });

    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls.map(c => c[0])).toEqual([true, false]);
  });

  it('resets to the file step when the patient id changes, and posts nothing to the old id', async () => {
    const view = await previewReady();

    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel />);

    await waitFor(() =>
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    );
    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Import' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    // The reset also empties the hidden input, not only the panel's state.
    expect(fileInputOf(view.container).files).toHaveLength(0);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('discards a preview reply that arrives after the patient changed', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel />);
    await act(async () => pending.resolve(PREVIEW));

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Review before importing' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
  });

  it('shows no alert for a preview failure that arrives after the patient changed', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel />);
    await act(async () => pending.reject(apiError(500)));

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('The preview failed')).not.toBeInTheDocument();
    // The failure is still logged, once, even though nothing is shown.
    expect(mockLogError.mock.calls).toStrictEqual([
      [
        LOG_MESSAGE,
        {
          component: 'HealthRecordImportPanel',
          step: 'preview',
          status: 500,
          errorCode: undefined,
        },
      ],
    ]);
  });

  const startPendingExecute = async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel />);
    return { ...view, pending };
  };

  it('does not show the result of an execute that finishes after the patient changed, and says so', async () => {
    const onBusyChange = vi.fn();
    mockUsePatient.mockReturnValue(patientHook());
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = render(
      <HealthRecordImportPanel onBusyChange={onBusyChange} />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    const setup = user();
    await choose(setup, view.container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await setup.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel onBusyChange={onBusyChange} />);

    await act(async () => pending.resolve(EXECUTED));

    expect(
      screen.queryByRole('heading', { name: 'Import results' })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Batch ID: batch-123')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('An import for the previous record has finished')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'It was started before you switched records. Check that record to see what was imported.'
      )
    ).toBeInTheDocument();
    // A neutral note, not an alert, and no names or ids in it.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onBusyChange.mock.calls.map(c => c[0])).toEqual([true, false]);
  });

  it('does not show an execute alert for a failure that arrives after the patient changed, and says so', async () => {
    const { pending } = await startPendingExecute();

    await act(async () => pending.reject(apiError(500)));

    expect(
      screen.queryByText('The import did not complete')
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'An import for the previous record did not report a result'
      )
    ).toBeInTheDocument();
    expect(mockLogError.mock.calls).toHaveLength(1);
  });

  it('shows nothing about the previous record when its execute ends with a 401', async () => {
    const { pending } = await startPendingExecute();

    await act(async () => pending.reject(apiError(401)));

    await waitFor(() => expect(mockLogError).toHaveBeenCalledTimes(1));
    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/An import for the previous record/)
    ).not.toBeInTheDocument();
  });

  it('shows counts, the batch id, repeated warnings and links for known types only', async () => {
    const { user: setup } = await previewReady();
    await setup.click(importButton());

    await screen.findByRole('heading', { name: 'Import results' });
    expect(screen.getByText('Batch ID: batch-123')).toBeInTheDocument();
    const table = screen.getByRole('table');
    const conditionRow = within(table)
      .getByRole('rowheader', { name: 'Conditions' })
      .closest('tr') as HTMLElement;
    expect(
      within(conditionRow)
        .getAllByRole('cell')
        .map(c => c.textContent)
    ).toEqual(['2', '1', '1', '0']);
    expect(
      within(table).getByRole('rowheader', { name: 'device' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('Repeated on the result screen.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'View Conditions' })
    ).toHaveAttribute('href', '/conditions');
    expect(
      screen.getByRole('link', { name: 'View Allergies' })
    ).toHaveAttribute('href', '/allergies');
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('returns to the file step from the result with Import another file', async () => {
    const { user: setup } = await previewReady();
    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });

    await setup.click(
      screen.getByRole('button', { name: 'Import another file' })
    );

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('File to import')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
  });

  it('moves focus to the file-step heading after Import another file', async () => {
    const { user: setup } = await previewReady();
    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });

    await setup.click(
      screen.getByRole('button', { name: 'Import another file' })
    );

    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Choose a file' })
      ).toHaveFocus()
    );
  });

  it('moves focus to the file-step heading after a patient change reset', async () => {
    const view = await previewReady();

    mockUsePatient.mockReturnValue(
      patientHook({ patient: { ...PATIENT, id: 8 } })
    );
    view.rerender(<HealthRecordImportPanel />);

    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Choose a file' })
      ).toHaveFocus()
    );
  });

  it('does not move focus on first mount or on an ordinary re-render', async () => {
    const view = await renderReady();
    const heading = screen.getByRole('heading', { name: 'Choose a file' });
    expect(heading).not.toHaveFocus();

    mockUsePatient.mockReturnValue(patientHook({ patient: { ...PATIENT } }));
    view.rerender(<HealthRecordImportPanel />);

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });
});

describe('HealthRecordImportPanel errors', () => {
  const alertText = async (title: string, body?: string | RegExp) => {
    const heading = await screen.findByText(title);
    const alert = heading.closest('[role="alert"]') as HTMLElement | null;
    expect(alert).not.toBeNull();
    if (body) expect(within(alert!).getByText(body)).toBeInTheDocument();
    return alert!;
  };

  describe('preview', () => {
    const run = async (error: unknown) => {
      mockPreview.mockRejectedValue(error);
      const view = await renderReady();
      await choose(view.user, view.container);
      await view.user.click(screen.getByRole('button', { name: 'Preview' }));
      await waitFor(() => expect(mockPreview).toHaveBeenCalled());
      return view;
    };

    it.each([
      [
        403,
        'You do not have edit access to this patient',
        'Ask the owner of this patient record for edit access.',
        false,
      ],
      [
        404,
        'This patient no longer exists',
        'This patient record could not be found. Reload the page and try again.',
        false,
      ],
      [
        413,
        'This file is too large for the server',
        'Choose a smaller file.',
        false,
      ],
      [
        409,
        'These records are already being imported',
        'Wait a moment, then run the preview again.',
        true,
      ],
      [500, 'The preview failed', 'Something went wrong. Try again.', false],
      [418, 'The preview failed', 'Something went wrong. Try again.', false],
      [503, 'The preview failed', 'Something went wrong. Try again.', false],
    ])(
      'shows the translated message for a %i',
      async (status, title, body, hasAction) => {
        await run(apiError(status, { message: 'SERVER TEXT MUST NOT SHOW' }));

        const alert = await alertText(title, body);
        if (hasAction) {
          expect(within(alert).getAllByRole('button')).toHaveLength(1);
        } else {
          expect(within(alert).queryByRole('button')).toBeNull();
        }
        expect(
          screen.queryByText('SERVER TEXT MUST NOT SHOW')
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole('heading', { name: 'Review before importing' })
        ).not.toBeInTheDocument();
      }
    );

    it('shows the server message verbatim under the heading for a 400', async () => {
      await run(
        apiError(400, { message: 'Unsupported file layout (3 parts)' })
      );
      const alert = await alertText(
        'The file could not be imported',
        'Unsupported file layout (3 parts)'
      );
      expect(alert).toBeInTheDocument();
    });

    it('shows data.message for a 422 whose detail is a list', async () => {
      const error = Object.assign(new Error('[{"loc":["body","file"]}]'), {
        status: 422,
        data: {
          message: 'Validation failed for the upload',
          detail: [{ loc: ['body', 'file'] }],
        },
      });
      await run(error);
      await alertText(
        'The file could not be imported',
        'Validation failed for the upload'
      );
      expect(screen.queryByText(/loc/)).not.toBeInTheDocument();
    });

    it('shows the heading alone for a plain-text error body', async () => {
      await run(apiError(422, 'Unprocessable <b>text</b>'));
      const alert = await alertText('The file could not be imported');
      expect(
        within(alert).queryByText(/Unprocessable/)
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/Unprocessable/)).not.toBeInTheDocument();
    });

    it('shows a network message with Retry that previews again', async () => {
      await run(apiError(undefined));
      const alert = await alertText(
        'Could not reach the server',
        'Nothing was changed.'
      );
      mockPreview.mockResolvedValue(PREVIEW);
      const setup = user();
      await setup.click(within(alert).getByRole('button', { name: 'Retry' }));
      await screen.findByRole('heading', { name: 'Review before importing' });
      expect(mockPreview).toHaveBeenCalledTimes(2);
      expect(
        screen.queryByText('Could not reach the server')
      ).not.toBeInTheDocument();
    });

    it('offers a working Run preview again after a 409 on the preview', async () => {
      const view = await run(apiError(409, { message: 'dup' }));
      const alert = await alertText('These records are already being imported');
      const again = within(alert).getByRole('button', {
        name: 'Run preview again',
      });
      expect(again).toBeEnabled();

      mockPreview.mockResolvedValue(PREVIEW);
      await view.user.click(again);

      await screen.findByRole('heading', { name: 'Review before importing' });
      expect(mockPreview).toHaveBeenCalledTimes(2);
      expect(
        screen.queryByText('These records are already being imported')
      ).not.toBeInTheDocument();
    });

    it.each([
      ['a 401', apiError(401)],
      ['an abort', Object.assign(new Error('aborted'), { name: 'AbortError' })],
    ])('shows nothing for %s', async (_label, error) => {
      await run(error);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled()
      );
      expect(mockPreview).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('logs only component, step, status and error code for a failed preview', async () => {
      await run(
        apiError(500, { message: 'SECRET MESSAGE', error_code: 'SRV-500' })
      );
      await alertText('The preview failed');

      expect(mockLogError.mock.calls).toStrictEqual([
        [
          LOG_MESSAGE,
          {
            component: 'HealthRecordImportPanel',
            step: 'preview',
            status: 500,
            errorCode: 'SRV-500',
          },
        ],
      ]);
      expect(JSON.stringify(mockLogError.mock.calls)).not.toContain('SECRET');
      expect(JSON.stringify(mockLogError.mock.calls)).not.toContain(
        'record.json'
      );
    });

    it('does not log for an abort', async () => {
      await run(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled()
      );
      expect(mockLogError).not.toHaveBeenCalled();
    });
  });

  describe('execute', () => {
    const run = async (error: unknown) => {
      mockExecute.mockRejectedValue(error);
      const view = await previewReady();
      await view.user.click(importButton());
      await waitFor(() => expect(mockExecute).toHaveBeenCalled());
      return view;
    };

    it.each([
      [
        403,
        'You do not have edit access to this patient',
        'Ask the owner of this patient record for edit access.',
        false,
      ],
      [
        404,
        'This patient no longer exists',
        'This patient record could not be found. Reload the page and try again.',
        false,
      ],
      [
        413,
        'This file is too large for the server',
        'Choose a smaller file.',
        false,
      ],
      [
        500,
        'The import did not complete',
        'Something went wrong. Run the preview again to see what was imported.',
        true,
      ],
      [
        418,
        'The import did not complete',
        'Something went wrong. Run the preview again to see what was imported.',
        true,
      ],
    ])(
      'keeps the preview with an alert above Import for a %i',
      async (status, title, body, hasAction) => {
        await run(apiError(status, { message: 'SERVER TEXT MUST NOT SHOW' }));

        const alert = await alertText(title, body);
        if (hasAction) {
          expect(within(alert).getAllByRole('button')).toHaveLength(1);
        } else {
          expect(within(alert).queryByRole('button')).toBeNull();
        }
        expect(
          screen.queryByText('SERVER TEXT MUST NOT SHOW')
        ).not.toBeInTheDocument();
        expect(screen.getByRole('table')).toBeInTheDocument();
        expect(importButton()).toBeEnabled();
        // The alert is directly above the row that holds Import.
        expect(alert.nextElementSibling).toContainElement(importButton());
      }
    );

    it('says what to do after a generic execute failure without claiming an outcome', async () => {
      await run(apiError(500));
      await alertText(
        'The import did not complete',
        'Something went wrong. Run the preview again to see what was imported.'
      );
    });

    it.each([
      ['a 500', apiError(500)],
      ['a 418', apiError(418)],
    ])(
      'offers Run preview again after %s on execute, and it previews again',
      async (_label, error) => {
        const view = await run(error);
        const alert = await alertText('The import did not complete');
        const again = within(alert).getByRole('button', {
          name: 'Run preview again',
        });
        expect(again).toBeEnabled();

        mockPreview.mockClear();
        await view.user.click(again);

        await waitFor(() => expect(mockPreview).toHaveBeenCalledTimes(1));
        await screen.findByRole('heading', { name: 'Review before importing' });
        expect(
          screen.queryByText('The import did not complete')
        ).not.toBeInTheDocument();
      }
    );

    it('shows the server message verbatim for a 400', async () => {
      await run(
        apiError(400, { message: 'Nothing can be imported from this file' })
      );
      await alertText(
        'The file could not be imported',
        'Nothing can be imported from this file'
      );
      expect(importButton()).toBeEnabled();
    });

    it('keeps Import disabled after a 409 and offers Run preview again', async () => {
      const view = await run(apiError(409, { message: 'dup' }));
      const alert = await alertText('These records are already being imported');
      expect(importButton()).toBeDisabled();

      mockPreview.mockClear();
      await view.user.click(
        within(alert).getByRole('button', { name: 'Run preview again' })
      );

      await waitFor(() => expect(mockPreview).toHaveBeenCalledTimes(1));
      await screen.findByRole('heading', { name: 'Review before importing' });
      expect(
        screen.queryByText('These records are already being imported')
      ).not.toBeInTheDocument();
      expect(importButton()).toBeEnabled();
    });

    it.each([
      ['a 504', apiError(504)],
      ['a 502', apiError(502)],
      ['a 503', apiError(503)],
      ['a lost connection', apiError(undefined)],
    ])(
      'says the import may have finished and returns to the file step for %s',
      async (_label, error) => {
        await run(error);

        await alertText(
          'The import may have finished',
          'The connection was lost. The import may have finished. Run the preview again: records already imported show as duplicates.'
        );
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        expect(
          screen.getByRole('heading', { name: 'Choose a file' })
        ).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
      }
    );

    it('shows a translated message and stays on the preview when no section reaches the service', async () => {
      await run(
        new InvalidImportSectionsError(
          'executeImport requires at least one section'
        )
      );
      await alertText(
        'No record type selected',
        'Choose at least one record type to import.'
      );
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(
        screen.queryByText('The import may have finished')
      ).not.toBeInTheDocument();
    });

    it('shows nothing for a 401 and clears busy', async () => {
      const onBusyChange = vi.fn();
      mockExecute.mockRejectedValue(apiError(401));
      const view = render(
        <HealthRecordImportPanel onBusyChange={onBusyChange} />
      );
      await waitFor(() =>
        expect(screen.getByLabelText('File to import')).toBeEnabled()
      );
      const setup = user();
      await choose(setup, view.container);
      await setup.click(screen.getByRole('button', { name: 'Preview' }));
      await screen.findByRole('heading', { name: 'Review before importing' });
      await setup.click(importButton());

      await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
      expect(onBusyChange.mock.calls.map(c => c[0])).toEqual([true, false]);
      // Only the warnings block is an alert; there is no error alert.
      const alerts = screen.getAllByRole('alert');
      expect(alerts).toHaveLength(1);
      expect(within(alerts[0]!).getByText('Warnings')).toBeInTheDocument();
      expect(
        screen.queryByText('The import did not complete')
      ).not.toBeInTheDocument();
      expect(importButton()).toBeEnabled();
    });

    it('logs execute failures with component, step, status and error code only', async () => {
      await run(apiError(500, { message: 'SECRET', error_code: 'SRV-500' }));
      await alertText('The import did not complete');

      expect(mockLogError.mock.calls).toStrictEqual([
        [
          LOG_MESSAGE,
          {
            component: 'HealthRecordImportPanel',
            step: 'execute',
            status: 500,
            errorCode: 'SRV-500',
          },
        ],
      ]);
      expect(JSON.stringify(mockLogError.mock.calls)).not.toContain('SECRET');
    });
  });
});

describe('HealthRecordImportPanel while an import runs', () => {
  it('warns before unload only while executing', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const { user: setup } = await previewReady();

    const idle = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    await setup.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    const busy = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(busy);
    expect(busy.defaultPrevented).toBe(true);

    await act(async () => pending.resolve(EXECUTED));
    await screen.findByRole('heading', { name: 'Import results' });
    const done = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(done);
    expect(done.defaultPrevented).toBe(false);
  });

  it('reports busy true then false around an execute and posts no abort signal', async () => {
    const onBusyChange = vi.fn();
    const view = render(
      <HealthRecordImportPanel onBusyChange={onBusyChange} />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    const setup = user();
    await choose(setup, view.container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    expect(onBusyChange).not.toHaveBeenCalled();

    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });

    expect(onBusyChange.mock.calls.map(c => c[0])).toEqual([true, false]);
    expect(mockExecute.mock.calls[0]).toHaveLength(3);
  });

  it('does not abort an execute on unmount and catches a rejection that arrives later', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const onBusyChange = vi.fn();
    const view = render(
      <HealthRecordImportPanel onBusyChange={onBusyChange} />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    const setup = user();
    await choose(setup, view.container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await setup.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());

    view.unmount();
    // The execute call takes no signal, so there is nothing the unmount could abort.
    expect(mockExecute.mock.calls[0]).toHaveLength(3);
    expect(onBusyChange.mock.calls.map(c => c[0])).toEqual([true, false]);

    // The rejection arrives after unmount. The panel's own catch handles it
    // (proved by its log entry); an unhandled one would fail this test run.
    await act(async () => {
      pending.reject(apiError(504));
    });
    await waitFor(() => expect(mockLogError).toHaveBeenCalledTimes(1));
    expect(onBusyChange.mock.calls.map(c => c[0])).toEqual([true, false]);
  });

  it('aborts the preview request on unmount', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const { user: setup, container, unmount } = await renderReady();
    await choose(setup, container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    const signal = mockPreview.mock.calls[0]![2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.reject(
        Object.assign(new Error('aborted'), { name: 'AbortError' })
      );
    });
    expect(mockLogError).not.toHaveBeenCalled();
  });
});

describe('HealthRecordImportPanel security', () => {
  it('renders warnings as text, not markup', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      warnings: ['<img src=x onerror=alert(1)>'],
    });
    const { container } = await previewReady();

    expect(
      screen.getByText('<img src=x onerror=alert(1)>')
    ).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(document.body.querySelector('img')).toBeNull();
  });

  it('renders file-derived names and server messages as text', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      unsupported: { '<script>x</script>': 2 },
      patient: { full_name: '<b>Bold Name</b>', gender: '<i>g</i>' },
    });
    const { container } = await previewReady();

    expect(screen.getByText('Name: <b>Bold Name</b>')).toBeInTheDocument();
    expect(screen.getByText('Gender: <i>g</i>')).toBeInTheDocument();
    expect(screen.getByText('<script>x</script>: 2')).toBeInTheDocument();
    expect(container.querySelector('b, i, script')).toBeNull();
  });

  it('renders a server message as text', async () => {
    mockPreview.mockRejectedValue(
      apiError(400, { message: '<img src=x onerror=alert(1)>' })
    );
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));

    expect(
      await screen.findByText('<img src=x onerror=alert(1)>')
    ).toBeInTheDocument();
    expect(document.body.querySelector('img')).toBeNull();
  });

  it('caps warnings and unsupported types until expanded', async () => {
    const warnings = Array.from(
      { length: 70 },
      (_, i) => `warning number ${i}`
    );
    const unsupported = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`Type${i}`, 1])
    );
    mockPreview.mockResolvedValue({ ...PREVIEW, warnings, unsupported });
    const { user: setup } = await previewReady();

    expect(screen.getAllByText(/^warning number \d+$/)).toHaveLength(10);
    expect(screen.getAllByText(/^Type\d+: 1$/)).toHaveLength(10);
    const buttons = screen.getAllByRole('button', { name: /^Show all/ });
    expect(buttons.map(b => b.textContent)).toEqual([
      'Show all (500)',
      'Show all (70)',
    ]);

    await setup.click(screen.getByRole('button', { name: 'Show all (70)' }));
    expect(screen.getAllByText(/^warning number \d+$/)).toHaveLength(70);
    expect(screen.getAllByText(/^Type\d+: 1$/)).toHaveLength(10);
    await setup.click(screen.getByRole('button', { name: 'Show all (500)' }));
    expect(screen.getAllByText(/^Type\d+: 1$/)).toHaveLength(500);
  });

  it('never writes to browser storage', async () => {
    const { user: setup } = await previewReady();
    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });

    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(sessionStorage.setItem).not.toHaveBeenCalled();
  });
});

describe('HealthRecordImportPanel storage on failure paths', () => {
  it('never writes to browser storage when the preview or the import fails', async () => {
    mockPreview.mockRejectedValueOnce(apiError(500, { message: 'x' }));
    mockExecute.mockRejectedValue(apiError(500, { message: 'x' }));
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByText('The preview failed');
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await view.user.click(importButton());
    await screen.findByText('The import did not complete');

    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(sessionStorage.setItem).not.toHaveBeenCalled();
  });
});

describe('HealthRecordImportPanel accessibility', () => {
  it('keeps one status element whose text changes with each state', async () => {
    const pending = deferred<typeof FORMATS_BOTH>();
    mockFormats.mockReturnValue(pending.promise);
    const { container } = render(<HealthRecordImportPanel />);

    expect(screen.getAllByRole('status')).toHaveLength(1);
    const status = screen.getByRole('status');
    const seen = [status.textContent];

    await act(async () => pending.resolve(FORMATS_BOTH));
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    seen.push(status.textContent);
    const setup = user();
    await choose(setup, container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    seen.push(status.textContent);
    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    seen.push(status.textContent);

    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toBe(status);
    expect(seen.every(text => text && text.length > 0)).toBe(true);
    expect(new Set(seen).size).toBe(4);
  });

  it('does not make neutral notes alerts', async () => {
    mockFormats.mockResolvedValue(FORMATS_FHIR);
    mockPreview.mockResolvedValue({ ...PREVIEW, patient: null, warnings: [] });
    await previewReady();

    expect(
      screen.getByText('C-CDA is not available on this server')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The file gives no full name or birth date to show here.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('moves focus to the step heading after the preview and the result', async () => {
    const { user: setup } = await previewReady();
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Review before importing' })
      ).toHaveFocus()
    );

    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Import results' })
      ).toHaveFocus()
    );
  });

  it('moves focus to the alert after a failure', async () => {
    mockPreview.mockRejectedValue(apiError(500));
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
  });
});

describe('HealthRecordImportPanel second review round', () => {
  const rerenderPatient = (
    view: { rerender: (_ui: ReactElement) => void },
    patient: Record<string, unknown> | null,
    extra: Record<string, unknown> = {}
  ) => {
    mockUsePatient.mockReturnValue(patientHook({ patient, ...extra }));
    view.rerender(<HealthRecordImportPanel />);
  };
  const patient = (id: number) => ({ ...PATIENT, id });

  describe('execute replies without usable counts', () => {
    it.each([
      ['no counts', { import_batch_id: 'b' }],
      ['null counts', { import_batch_id: 'b', counts: null }],
      ['array counts', { import_batch_id: 'b', counts: [] }],
      ['a string body', 'OK'],
      ['a null body', null],
      ['an empty string body', ''],
    ])(
      'tells the user the import may have finished, logs once and offers Preview for %s',
      async (_label, body) => {
        mockExecute.mockResolvedValue(body as unknown as typeof EXECUTED);
        const view = await previewReady();
        await view.user.click(importButton());

        const heading = await screen.findByText('The import may have finished');
        const alert = heading.closest('[role="alert"]') as HTMLElement;
        expect(alert).not.toBeNull();
        expect(
          within(alert).getByText(
            'The connection was lost. The import may have finished. Run the preview again: records already imported show as duplicates.'
          )
        ).toBeInTheDocument();
        expect(
          screen.queryByRole('heading', { name: 'Import results' })
        ).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
        expect(mockLogError.mock.calls).toStrictEqual([
          [
            LOG_MESSAGE,
            {
              component: 'HealthRecordImportPanel',
              step: 'execute',
              status: undefined,
              errorCode: undefined,
            },
          ],
        ]);
        expect(screen.getByRole('status')).toHaveTextContent(
          'Something needs your attention.'
        );
      }
    );
  });

  it('does not move focus when the patient arrives after mount', async () => {
    mockUsePatient.mockReturnValue(
      patientHook({ patient: null, loading: true })
    );
    const view = render(
      <>
        <button type="button">outside</button>
        <HealthRecordImportPanel />
      </>
    );
    const outside = screen.getByRole('button', { name: 'outside' });
    outside.focus();
    expect(outside).toHaveFocus();

    mockUsePatient.mockReturnValue(patientHook());
    view.rerender(
      <>
        <button type="button">outside</button>
        <HealthRecordImportPanel />
      </>
    );

    await screen.findByRole('heading', { name: 'Choose a file' });
    expect(outside).toHaveFocus();
  });

  it('replies to a preview after 7 to 8 to 7 as stale', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    rerenderPatient(view, patient(8));
    rerenderPatient(view, patient(7));
    await act(async () => pending.resolve(PREVIEW));

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Review before importing' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
  });

  it('replies to an execute failure after 7 to 8 to 7 as stale, with the note and no dead button', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());

    rerenderPatient(view, patient(8));
    rerenderPatient(view, patient(7));
    await act(async () => pending.reject(apiError(500)));

    expect(
      screen.queryByText('The import did not complete')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Run preview again' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'An import for the previous record did not report a result'
      )
    ).toBeInTheDocument();
  });

  it('keeps the previous-record note, with its own status text, when the patient is briefly null as the reply lands', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());

    rerenderPatient(view, null);
    await act(async () => pending.resolve(EXECUTED));
    rerenderPatient(view, patient(8));

    expect(
      await screen.findByText('An import for the previous record has finished')
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'An import for the previous record ended while you were away. Check that record.'
    );
    expect(screen.queryByText('Batch ID: batch-123')).not.toBeInTheDocument();
  });

  it('shows the finished body, then removes the note when a file is chosen', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    rerenderPatient(view, patient(8));
    await act(async () => pending.resolve(EXECUTED));
    expect(
      screen.getByText(
        'It was started before you switched records. Check that record to see what was imported.'
      )
    ).toBeInTheDocument();

    await choose(view.user, view.container, makeFile('next.json'));

    expect(
      screen.queryByText('An import for the previous record has finished')
    ).not.toBeInTheDocument();
  });

  it('shows the unknown body, then removes the note on a further patient change', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockReturnValue(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    rerenderPatient(view, patient(8));
    await act(async () => pending.reject(apiError(500)));
    expect(
      screen.getByText(
        'It was started before you switched records. Check that record to see whether anything was imported.'
      )
    ).toBeInTheDocument();

    rerenderPatient(view, patient(9));

    await waitFor(() =>
      expect(
        screen.queryByText(/An import for the previous record/)
      ).not.toBeInTheDocument()
    );
  });

  it('shows a note and status text when every row is unticked', async () => {
    const { user: setup } = await previewReady();
    await setup.click(screen.getByRole('checkbox', { name: /conditions/i }));
    await setup.click(screen.getByRole('checkbox', { name: /allergies/i }));

    expect(importButton()).toBeDisabled();
    expect(screen.getByText('No record type selected')).toBeInTheDocument();
    expect(
      screen.getByText('Choose at least one record type to import.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: /No record type/ })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'No record type is selected.'
    );
  });

  it('gives the 404 message no instruction the user cannot follow', async () => {
    mockPreview.mockRejectedValue(apiError(404));
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));

    await screen.findByText('This patient no longer exists');
    expect(screen.queryByText(/Dashboard/)).not.toBeInTheDocument();
  });

  it('gives accurate status text when the input is disabled', async () => {
    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    const view = render(<HealthRecordImportPanel />);
    await screen.findByText('Maximum file size: 50 MB');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Import is not available with view-only access.'
    );
    view.unmount();

    mockPermissions.mockReturnValue({ isViewOnly: false } as ReturnType<
      typeof usePatientPermissions
    >);
    mockFormats.mockRejectedValue(apiError(401));
    render(<HealthRecordImportPanel />);
    await waitFor(() =>
      expect(screen.queryByText('Loading...')).not.toBeInTheDocument()
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'The import options could not be loaded.'
    );
  });

  it('collapses an expanded warnings list on the result screen and for the next preview', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `note ${i}`);
    mockPreview.mockResolvedValue({ ...PREVIEW, warnings: many });
    mockExecute.mockResolvedValue({ ...EXECUTED, warnings: many });
    const view = await previewReady();
    await view.user.click(
      screen.getByRole('button', { name: 'Show all (30)' })
    );
    expect(screen.getAllByText(/^note \d+$/)).toHaveLength(30);

    await view.user.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    expect(screen.getAllByText(/^note \d+$/)).toHaveLength(10);

    await view.user.click(
      screen.getByRole('button', { name: 'Import another file' })
    );
    await choose(view.user, view.container, makeFile('again.json'));
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    expect(screen.getAllByText(/^note \d+$/)).toHaveLength(10);
  });

  it('resets skip-edited and the ticked rows when Run preview again re-previews', async () => {
    mockExecute.mockRejectedValueOnce(apiError(500));
    mockExecute.mockResolvedValueOnce(EXECUTED);
    const view = await previewReady();
    await view.user.click(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    );
    await view.user.click(screen.getByRole('checkbox', { name: /allergies/i }));
    await view.user.click(importButton());
    await view.user.click(
      await screen.findByRole('button', { name: 'Run preview again' })
    );
    await screen.findByRole('heading', { name: 'Review before importing' });

    expect(
      screen.getByRole('checkbox', {
        name: 'Skip records I edited in MediKeep',
      })
    ).toBeChecked();
    expect(
      screen.queryByText('Edited records will change')
    ).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /allergies/i })).toBeChecked();
    await view.user.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    expect(mockExecute.mock.calls[1]![2]).toEqual({
      sections: ['condition', 'allergy'],
      skipEdited: true,
    });
  });

  it('clears the result on a patient change, and an alert on a patient change', async () => {
    const view = await previewReady();
    await view.user.click(importButton());
    await screen.findByText('Batch ID: batch-123');
    rerenderPatient(view, patient(8));
    await screen.findByRole('heading', { name: 'Choose a file' });
    expect(screen.queryByText('Batch ID: batch-123')).not.toBeInTheDocument();
    view.unmount();
  });

  it('clears a preview alert on a patient change', async () => {
    mockPreview.mockRejectedValue(apiError(403));
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByText('You do not have edit access to this patient');

    rerenderPatient(view, patient(8));

    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    );
  });

  it('removes the execute alert while a new execute runs', async () => {
    const pending = deferred<typeof EXECUTED>();
    mockExecute.mockRejectedValueOnce(apiError(500));
    mockExecute.mockReturnValueOnce(pending.promise);
    const view = await previewReady();
    await view.user.click(importButton());
    await screen.findByText('The import did not complete');

    await view.user.click(importButton());
    await waitFor(() => expect(mockExecute).toHaveBeenCalledTimes(2));

    expect(
      screen.queryByText('The import did not complete')
    ).not.toBeInTheDocument();
    await act(async () => pending.resolve(EXECUTED));
  });

  describe('cross guards between preview and import in the same tick', () => {
    const failFirst = async () => {
      mockExecute.mockRejectedValueOnce(apiError(500));
      const view = await previewReady();
      await view.user.click(importButton());
      await screen.findByText('The import did not complete');
      return view;
    };

    it('starts no preview when Run preview again follows Import in one tick', async () => {
      await failFirst();
      const pending = deferred<typeof EXECUTED>();
      mockExecute.mockReturnValue(pending.promise);
      mockPreview.mockClear();
      const again = screen.getByRole('button', { name: 'Run preview again' });
      const importNow = importButton();

      await act(async () => {
        importNow.click();
        again.click();
      });

      expect(mockExecute).toHaveBeenCalledTimes(2);
      expect(mockPreview).not.toHaveBeenCalled();
      await act(async () => pending.resolve(EXECUTED));
    });

    it('starts no import when Import follows Run preview again in one tick', async () => {
      await failFirst();
      const pendingPreview = deferred<typeof PREVIEW>();
      mockPreview.mockReturnValue(pendingPreview.promise);
      mockPreview.mockClear();
      const again = screen.getByRole('button', { name: 'Run preview again' });
      const importNow = importButton();

      await act(async () => {
        again.click();
        importNow.click();
      });

      await waitFor(() => expect(mockPreview).toHaveBeenCalledTimes(1));
      expect(mockExecute).toHaveBeenCalledTimes(1);
      await act(async () => pendingPreview.resolve(PREVIEW));
    });
  });

  it('clears the file and the preview when the selection is emptied', async () => {
    const view = await previewReady();
    await view.user.upload(fileInputOf(view.container), []);

    await waitFor(() =>
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
  });

  it('logs only a string error code and a numeric status', async () => {
    mockPreview.mockRejectedValue(
      apiError('500' as unknown as number, { error_code: { note: 'SECRET' } })
    );
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByText('Could not reach the server');

    expect(mockLogError.mock.calls).toStrictEqual([
      [
        LOG_MESSAGE,
        {
          component: 'HealthRecordImportPanel',
          step: 'preview',
          status: undefined,
          errorCode: undefined,
        },
      ],
    ]);
    expect(JSON.stringify(mockLogError.mock.calls)).not.toContain('SECRET');
  });

  it('shows exact status text for loading, ready and finished', async () => {
    const pending = deferred<typeof FORMATS_BOTH>();
    mockFormats.mockReturnValue(pending.promise);
    const view = render(<HealthRecordImportPanel />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Please wait while the import options load.'
    );
    await act(async () => pending.resolve(FORMATS_BOTH));
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );
    expect(screen.getByRole('status')).toHaveTextContent('Ready for a file.');
    const setup = user();
    await choose(setup, view.container);
    await setup.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await setup.click(importButton());
    await screen.findByRole('heading', { name: 'Import results' });
    expect(screen.getByRole('status')).toHaveTextContent(
      'The import has finished.'
    );
  });
});

describe('HealthRecordImportPanel third review round', () => {
  const rerenderPatient = (
    view: { rerender: (_ui: ReactElement) => void },
    next: Record<string, unknown> | null
  ) => {
    mockUsePatient.mockReturnValue(patientHook({ patient: next }));
    view.rerender(<HealthRecordImportPanel />);
  };
  const patient = (id: number) => ({ ...PATIENT, id });
  const standardLog = (step: string, status?: number) => [
    [
      LOG_MESSAGE,
      {
        component: 'HealthRecordImportPanel',
        step,
        status,
        errorCode: undefined,
      },
    ],
  ];

  describe('a read that is still pending when the patient changes', () => {
    const startRead = async () => {
      const read = deferred<ArrayBuffer>();
      const view = await renderReady();
      const file = makeFile();
      vi.spyOn(file, 'arrayBuffer').mockReturnValue(read.promise);
      await choose(view.user, view.container, file);
      await view.user.click(screen.getByRole('button', { name: 'Preview' }));
      rerenderPatient(view, patient(8));
      return { ...view, read };
    };

    it('shows no unreadable alert under the new patient when the read fails', async () => {
      const { read } = await startRead();
      await act(async () => read.reject(new Error('unreadable')));

      expect(
        screen.getByRole('heading', { name: 'Choose a file' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByText('The file could not be read')
      ).not.toBeInTheDocument();
      expect(mockPreview).not.toHaveBeenCalled();
      expect(mockLogError.mock.calls).toStrictEqual(standardLog('preview'));
    });

    it('sends no preview for the old patient when the read succeeds', async () => {
      const { read } = await startRead();
      await act(async () => read.resolve(new ArrayBuffer(4)));

      expect(mockPreview).not.toHaveBeenCalled();
      expect(
        screen.getByRole('heading', { name: 'Choose a file' })
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    });
  });

  describe('focus on a patient reset', () => {
    it('leaves focus on a control outside the panel', async () => {
      // A new element each time: the same element would skip the re-render.
      const ui = () => (
        <>
          <button type="button">outside</button>
          <HealthRecordImportPanel />
        </>
      );
      const view = render(ui());
      await waitFor(() =>
        expect(screen.getByLabelText('File to import')).toBeEnabled()
      );
      const outside = screen.getByRole('button', { name: 'outside' });
      outside.focus();

      mockUsePatient.mockReturnValue(patientHook({ patient: patient(8) }));
      view.rerender(ui());

      await waitFor(() => expect(screen.getByText(/born/)).toBeInTheDocument());
      expect(outside).toHaveFocus();
    });

    it('moves focus to the heading when it was inside the panel', async () => {
      const view = await renderReady();
      screen.getByLabelText('File to import').focus();

      rerenderPatient(view, patient(8));

      await waitFor(() =>
        expect(
          screen.getByRole('heading', { name: 'Choose a file' })
        ).toHaveFocus()
      );
    });

    it('moves focus to the heading when nothing had focus', async () => {
      const view = await renderReady();
      expect(document.body).toHaveFocus();

      rerenderPatient(view, patient(8));

      await waitFor(() =>
        expect(
          screen.getByRole('heading', { name: 'Choose a file' })
        ).toHaveFocus()
      );
    });
  });

  it('moves focus to the step heading while Run preview again is in flight', async () => {
    mockExecute.mockRejectedValueOnce(apiError(500));
    const view = await previewReady();
    await view.user.click(importButton());
    const again = await screen.findByRole('button', {
      name: 'Run preview again',
    });
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);

    await view.user.click(again);

    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Choose a file' })
      ).toHaveFocus()
    );
    await act(async () => pending.resolve(PREVIEW));
  });

  describe('a stale execute', () => {
    const startExecute = async () => {
      const pending = deferred<unknown>();
      mockExecute.mockReturnValue(pending.promise as Promise<typeof EXECUTED>);
      const view = await previewReady();
      await view.user.click(importButton());
      await waitFor(() => expect(mockExecute).toHaveBeenCalled());
      return { ...view, pending };
    };

    it('logs once and shows the unknown note for a stale 200 without counts', async () => {
      const view = await startExecute();
      rerenderPatient(view, patient(8));
      await act(async () => view.pending.resolve({ import_batch_id: 'b' }));

      expect(
        screen.getByText(
          'An import for the previous record did not report a result'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText('An import for the previous record has finished')
      ).not.toBeInTheDocument();
      expect(mockLogError.mock.calls).toStrictEqual(standardLog('execute'));
    });

    it('shows the finished note, not the result, for a success after 7 to 8 to 7', async () => {
      const view = await startExecute();
      rerenderPatient(view, patient(8));
      rerenderPatient(view, patient(7));
      await act(async () => view.pending.resolve(EXECUTED));

      expect(
        screen.getByText('An import for the previous record has finished')
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Import results' })
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Batch ID: batch-123')).not.toBeInTheDocument();
    });
  });

  it('shows no alert for a failed preview after 7 to 8 to 7', async () => {
    const pending = deferred<typeof PREVIEW>();
    mockPreview.mockReturnValue(pending.promise);
    const view = await renderReady();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockPreview).toHaveBeenCalled());

    rerenderPatient(view, patient(8));
    rerenderPatient(view, patient(7));
    await act(async () => pending.reject(apiError(500)));

    expect(
      screen.getByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('The preview failed')).not.toBeInTheDocument();
  });

  it('collapses an expanded list when Run preview again re-previews the same file', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `note ${i}`);
    mockPreview.mockResolvedValue({ ...PREVIEW, warnings: many });
    mockExecute.mockRejectedValueOnce(apiError(500));
    const view = await previewReady();
    await view.user.click(
      screen.getByRole('button', { name: 'Show all (30)' })
    );
    expect(screen.getAllByText(/^note \d+$/)).toHaveLength(30);
    await view.user.click(importButton());

    await view.user.click(
      await screen.findByRole('button', { name: 'Run preview again' })
    );
    await screen.findByRole('heading', { name: 'Review before importing' });

    expect(screen.getAllByText(/^note \d+$/)).toHaveLength(10);
  });

  it('disables Import when the patient becomes view-only while a preview is shown', async () => {
    const view = await previewReady();
    expect(importButton()).toBeEnabled();

    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    view.rerender(<HealthRecordImportPanel />);

    expect(importButton()).toBeDisabled();
    expect(mockExecute).not.toHaveBeenCalled();
  });
});

describe('HealthRecordImportPanel fourth review round', () => {
  it('collapses an expanded unsupported list for the next preview', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`Type${i}`, i + 1])
    );
    mockPreview.mockResolvedValue({ ...PREVIEW, unsupported: many });
    mockExecute.mockRejectedValueOnce(apiError(500));
    const view = await previewReady();
    await view.user.click(
      screen.getByRole('button', { name: 'Show all (30)' })
    );
    expect(screen.getAllByText(/^Type\d+: \d+$/)).toHaveLength(30);
    await view.user.click(importButton());

    await view.user.click(
      await screen.findByRole('button', { name: 'Run preview again' })
    );
    await screen.findByRole('heading', { name: 'Review before importing' });

    expect(screen.getAllByText(/^Type\d+: \d+$/)).toHaveLength(10);
    expect(
      screen.getByRole('button', { name: 'Show all (30)' })
    ).toBeInTheDocument();
  });

  describe('list fields that are not the documented shape', () => {
    it.each([
      ['a string', 'plain text'],
      ['an object', { a: 'b' }],
      ['a number', 5],
    ])(
      'previews with warnings that are %s, showing no warnings',
      async (_label, warnings) => {
        mockPreview.mockResolvedValue({
          ...PREVIEW,
          warnings,
        } as unknown as typeof PREVIEW);
        await previewReady();

        expect(screen.getByRole('table')).toBeInTheDocument();
        expect(screen.queryByText('Warnings')).not.toBeInTheDocument();
        expect(screen.queryByText('plain text')).not.toBeInTheDocument();
      }
    );

    it.each([
      ['a string', 'abc'],
      ['an array', ['Observation']],
      ['a number', 5],
    ])(
      'previews with unsupported that is %s, showing no unsupported list',
      async (_label, unsupported) => {
        mockPreview.mockResolvedValue({
          ...PREVIEW,
          unsupported,
        } as unknown as typeof PREVIEW);
        await previewReady();

        expect(screen.getByRole('table')).toBeInTheDocument();
        expect(
          screen.queryByText('Not imported (unsupported types)')
        ).not.toBeInTheDocument();
        expect(screen.queryByText(/^0: /)).not.toBeInTheDocument();
      }
    );

    it.each([
      ['a string', 'plain text'],
      ['an object', { a: 'b' }],
    ])(
      'shows the result screen when the reply carries warnings that are %s',
      async (_label, warnings) => {
        mockExecute.mockResolvedValue({
          ...EXECUTED,
          warnings,
        } as unknown as typeof EXECUTED);
        const view = await previewReady();
        await view.user.click(importButton());

        await screen.findByRole('heading', { name: 'Import results' });
        expect(screen.getByText('Batch ID: batch-123')).toBeInTheDocument();
        expect(screen.queryByText('Warnings')).not.toBeInTheDocument();
      }
    );
  });

  it('uses level 2 headings for the file, preview and result steps', async () => {
    const view = await renderReady();
    expect(
      screen.getByRole('heading', { name: 'Choose a file', level: 2 })
    ).toBeInTheDocument();
    await choose(view.user, view.container);
    await view.user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(
      await screen.findByRole('heading', {
        name: 'Review before importing',
        level: 2,
      })
    ).toBeInTheDocument();
    await view.user.click(importButton());
    expect(
      await screen.findByRole('heading', { name: 'Import results', level: 2 })
    ).toBeInTheDocument();
  });

  it('keeps only string warnings from a mixed array', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      warnings: [{ msg: 'x' }, 'real', null, 4],
    } as unknown as typeof PREVIEW);
    await previewReady();

    expect(screen.getByText('real')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('keeps only string warnings from a mixed array on the result screen', async () => {
    mockExecute.mockResolvedValue({
      ...EXECUTED,
      warnings: [{ msg: 'x' }, 'real result warning'],
    } as unknown as typeof EXECUTED);
    const view = await previewReady();
    await view.user.click(importButton());

    await screen.findByRole('heading', { name: 'Import results' });
    expect(screen.getByText('real result warning')).toBeInTheDocument();
  });

  it('renders a count cell that is not a number as 0 in the preview', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      counts: {
        condition: { new: { a: 1 }, duplicate: 1, changed: 0, edited: 0 },
      },
    } as unknown as typeof PREVIEW);
    await previewReady();

    const row = screen.getByRole('row', { name: /Conditions/ });
    const cells = within(row).getAllByRole('cell');
    expect(cells[0]).toHaveTextContent('0');
    expect(cells[1]).toHaveTextContent('1');
  });

  it('renders a count cell that is not a number as 0 on the result screen', async () => {
    mockExecute.mockResolvedValue({
      ...EXECUTED,
      counts: {
        condition: {
          created: { a: 1 },
          updated: 3,
          skipped_duplicate: null,
          skipped_edited: 'x',
        },
      },
    } as unknown as typeof EXECUTED);
    const view = await previewReady();
    await view.user.click(importButton());

    await screen.findByRole('heading', { name: 'Import results' });
    const row = screen.getByRole('row', { name: /Conditions/ });
    const cells = within(row).getAllByRole('cell');
    expect(cells.map(cell => cell.textContent)).toEqual(['0', '3', '0', '0']);
  });

  it('disables Run preview again when the patient becomes view-only after a 500', async () => {
    mockExecute.mockRejectedValueOnce(apiError(500));
    const view = await previewReady();
    await view.user.click(importButton());
    const again = await screen.findByRole('button', {
      name: 'Run preview again',
    });
    expect(again).toBeEnabled();

    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    view.rerender(<HealthRecordImportPanel />);

    expect(
      screen.getByRole('button', { name: 'Run preview again' })
    ).toBeDisabled();
  });

  it('disables Run preview again when the patient becomes view-only after a 409', async () => {
    mockExecute.mockRejectedValueOnce(apiError(409));
    const view = await previewReady();
    await view.user.click(importButton());
    await screen.findByText('These records are already being imported');
    expect(
      screen.getByRole('button', { name: 'Run preview again' })
    ).toBeEnabled();

    mockPermissions.mockReturnValue({ isViewOnly: true } as ReturnType<
      typeof usePatientPermissions
    >);
    view.rerender(<HealthRecordImportPanel />);

    expect(
      screen.getByRole('button', { name: 'Run preview again' })
    ).toBeDisabled();
  });
});
