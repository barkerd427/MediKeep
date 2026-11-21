import { vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { MantineProvider } from '@mantine/core';
import ExportPage from './ExportPage';
import { exportService } from '../services/exportService';
import {
  executeImport,
  getImportFormats,
  previewImport,
} from '../services/healthRecordImportService';

// The real panel inside the real page. ExportPage.test.jsx mocks the panel, so
// it cannot catch a wrong prop name or a wrong import; this file can.

vi.mock('../services/exportService', () => ({
  exportService: {
    getSummary: vi.fn(),
    getSupportedFormats: vi.fn(),
    downloadExport: vi.fn(),
    downloadBulkExport: vi.fn(),
    validateExportParams: vi.fn(() => ({ isValid: true, errors: [] })),
  },
}));
vi.mock('../services/healthRecordImportService', () => ({
  getImportFormats: vi.fn(),
  previewImport: vi.fn(),
  executeImport: vi.fn(),
}));
vi.mock('../hooks/useGlobalData', () => ({
  useCurrentPatient: () => ({
    patient: {
      id: 7,
      first_name: 'Quinn',
      last_name: 'Testfield',
      birth_date: '1990-01-01',
    },
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock('../hooks/usePatientPermissions', () => ({
  usePatientPermissions: () => ({ isViewOnly: false }),
}));
vi.mock('../hooks/useDateFormat', () => ({
  useDateFormat: () => ({ formatDate: value => `fmt:${value}` }),
}));
vi.mock('../contexts/UserPreferencesContext', () => ({
  useUserPreferences: () => ({ unitSystem: 'imperial' }),
}));
vi.mock('../services/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock('../components', () => ({
  PageHeader: ({ title }) => <div data-testid="page-header">{title}</div>,
}));

const PREVIEW = {
  source: 'fhir',
  format_key: 'fhir_bundle',
  total_resources: 3,
  counts: { condition: { new: 2, duplicate: 0, changed: 0, edited: 0 } },
  unsupported: {},
  patient: null,
  warnings: [],
};
const EXECUTED = {
  source: 'fhir',
  format_key: 'fhir_bundle',
  import_batch_id: 'batch-9',
  counts: {
    condition: {
      created: 2,
      updated: 0,
      skipped_duplicate: 0,
      skipped_edited: 0,
    },
  },
  unsupported: {},
  warnings: [],
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <MantineProvider>
        <ExportPage />
      </MantineProvider>
    </MemoryRouter>
  );

describe('ExportPage with the real import panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exportService.getSummary.mockResolvedValue({ data: { counts: {} } });
    exportService.getSupportedFormats.mockResolvedValue({
      formats: [{ value: 'json', label: 'JSON', description: 'JSON export' }],
      scopes: [],
    });
    getImportFormats.mockResolvedValue({
      formats: [
        { key: 'fhir_bundle', name: 'FHIR Bundle', extensions: ['json'] },
      ],
      max_file_size_bytes: 50 * 1024 * 1024,
    });
    previewImport.mockResolvedValue(PREVIEW);
  });

  it('mounts the panel only on the Import tab and locks the tabs during an import', async () => {
    let finish;
    executeImport.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const user = userEvent.setup({ applyAccept: false });
    const { container } = renderPage();

    // Export tab: no formats request, no panel.
    await screen.findByRole('tablist');
    await waitFor(() => expect(exportService.getSummary).toHaveBeenCalled());
    expect(getImportFormats).not.toHaveBeenCalled();
    expect(screen.queryByTestId('health-record-import-panel')).toBeNull();

    // Import tab: formats requested, file step shown.
    await user.click(screen.getByRole('tab', { name: 'Import' }));
    expect(
      await screen.findByRole('heading', { name: 'Choose a file' })
    ).toBeInTheDocument();
    expect(getImportFormats).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText('File to import')).toBeEnabled()
    );

    // Start an import that does not finish.
    await user.upload(
      container.querySelector('input[type=file]'),
      new File(['{"resourceType":"Bundle"}'], 'record.json', {
        type: 'application/json',
      })
    );
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Review before importing' });
    await user.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(executeImport).toHaveBeenCalledTimes(1));

    const exportTab = screen.getByRole('tab', { name: 'Export' });
    const importTab = screen.getByRole('tab', { name: 'Import' });
    expect(exportTab).toBeDisabled();
    expect(importTab).toBeDisabled();
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      fireEvent.keyDown(importTab, { key });
      fireEvent.keyDown(exportTab, { key });
    }
    expect(importTab).toHaveAttribute('aria-selected', 'true');
    expect(exportTab).toHaveAttribute('aria-selected', 'false');
    expect(
      screen.getByTestId('health-record-import-panel')
    ).toBeInTheDocument();

    // The result re-enables the tabs.
    finish(EXECUTED);
    await screen.findByRole('heading', { name: 'Import results' });
    await waitFor(() => expect(importTab).toBeEnabled());
    expect(exportTab).toBeEnabled();

    // Back to Export: the panel is gone.
    await user.click(exportTab);
    expect(
      await screen.findByPlaceholderText(
        'export.configuration.dataToExport.placeholder'
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('health-record-import-panel')).toBeNull();
  });
});
