import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./apiClient', () => ({
  apiClient: {
    get: vi.fn(),
    postForm: vi.fn(),
  },
}));

import { apiClient } from './apiClient';
import {
  type ExecuteOptions,
  executeImport,
  IMPORT_OPTIONS_INVALID,
  IMPORT_SECTIONS_INVALID,
  InvalidImportSectionsError,
  getImportFormats,
  previewImport,
} from './healthRecordImportService';

const mockGet = vi.mocked(apiClient.get);
const mockPostForm = vi.mocked(apiClient.postForm);

// apiClient is untyped JS, so its config parameter is inferred as `{}`.
const signalOf = (config: unknown): AbortSignal | undefined =>
  (config as { options?: { signal?: AbortSignal } } | undefined)?.options
    ?.signal;

const makeFile = () =>
  new File(['{"resourceType":"Bundle"}'], 'record.json', {
    type: 'application/json',
  });

describe('healthRecordImportService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe('getImportFormats', () => {
    it('GETs the formats route with the abort signal and returns the body', async () => {
      const body = {
        formats: [
          { key: 'fhir_bundle', name: 'FHIR Bundle', extensions: ['json'] },
        ],
        max_file_size_bytes: 52428800,
      };
      mockGet.mockResolvedValue({ data: body });
      const controller = new AbortController();

      const result = await getImportFormats(controller.signal);

      expect(mockGet).toHaveBeenCalledTimes(1);
      const [url, config] = mockGet.mock.calls[0]!;
      expect(url).toBe('/health-records/import/formats');
      expect(signalOf(config)).toBe(controller.signal);
      expect(result).toEqual(body);
    });
  });

  describe('previewImport', () => {
    it('sends the file under its own name', async () => {
      const body = { source: 'fhir', counts: {} };
      mockPostForm.mockResolvedValue({ data: body });
      const controller = new AbortController();
      const file = makeFile();

      const result = await previewImport(7, file, controller.signal);

      expect(mockPostForm).toHaveBeenCalledTimes(1);
      const [url, formData, config] = mockPostForm.mock.calls[0]!;
      expect(url).toBe('/health-records/patient/7/import/preview');
      expect(formData).toBeInstanceOf(FormData);
      expect([...formData.keys()]).toEqual(['file']);
      expect((formData.get('file') as File).name).toBe('record.json');
      expect(signalOf(config)).toBe(controller.signal);
      expect(result).toEqual(body);
    });
  });

  describe('executeImport', () => {
    it('sends sections and skip_edited, and passes no abort signal', async () => {
      const body = { source: 'fhir', import_batch_id: 'b1', counts: {} };
      mockPostForm.mockResolvedValue({ data: body });
      const file = makeFile();

      const result = await executeImport(7, file, {
        sections: ['condition', 'allergy'],
        skipEdited: false,
      });

      expect(mockPostForm).toHaveBeenCalledTimes(1);
      const [url, formData, config] = mockPostForm.mock.calls[0]!;
      expect(url).toBe('/health-records/patient/7/import/execute');
      expect((formData.get('file') as File).name).toBe('record.json');
      expect(formData.get('sections')).toBe('condition,allergy');
      expect(formData.get('skip_edited')).toBe('false');
      expect([...formData.keys()]).toEqual(['file', 'sections', 'skip_edited']);
      expect(signalOf(config)).toBeUndefined();
      expect(result).toEqual(body);
    });

    it('sends skip_edited=true when asked to skip edited records', async () => {
      mockPostForm.mockResolvedValue({ data: {} });

      await executeImport(7, makeFile(), {
        sections: ['medication'],
        skipEdited: true,
      });

      const formData = mockPostForm.mock.calls[0]![1] as FormData;
      expect(formData.get('skip_edited')).toBe('true');
    });

    const expectInvalid = async (sections: unknown, message?: string) => {
      const error = await executeImport(7, makeFile(), {
        sections: sections as string[],
        skipEdited: true,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvalidImportSectionsError);
      const invalid = error as InvalidImportSectionsError;
      expect(invalid.name).toBe('InvalidImportSectionsError');
      expect(invalid.code).toBe('IMPORT_SECTIONS_INVALID');
      expect(invalid.code).toBe(IMPORT_SECTIONS_INVALID);
      if (message) expect(invalid.message).toBe(message);
      expect(mockPostForm).not.toHaveBeenCalled();
    };

    it('throws on an empty section list', async () => {
      await expectInvalid([], 'executeImport requires at least one section');
    });

    it.each([[['']], [[' ', '']]])(
      'throws on blank section entries %j and makes no request',
      async sections => {
        await expectInvalid(
          sections,
          'executeImport requires at least one section'
        );
      }
    );

    it('throws on a section containing a comma and makes no request', async () => {
      await expectInvalid(
        ['condition,allergy'],
        'executeImport sections must not contain commas'
      );
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['a string', 'condition'],
      ['[null]', [null]],
      ['[5]', [5]],
      ['[{}]', [{}]],
    ])('throws on malformed sections: %s', async (_label, sections) => {
      await expectInvalid(sections);
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
    ])(
      'throws InvalidImportSectionsError when options is %s and makes no request',
      async (_label, options) => {
        const error = await executeImport(
          7,
          makeFile(),
          options as unknown as ExecuteOptions
        ).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(InvalidImportSectionsError);
        expect(mockPostForm).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['a string', 'false'],
      ['a number', 0],
    ])(
      'throws a TypeError when skipEdited is %s and makes no request',
      async (_label, skipEdited) => {
        const error = await executeImport(7, makeFile(), {
          sections: ['condition'],
          skipEdited: skipEdited as unknown as boolean,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TypeError);
        expect((error as TypeError).message).toBe(
          'skipEdited must be a boolean'
        );
        expect((error as TypeError & { code?: string }).code).toBe(
          'IMPORT_OPTIONS_INVALID'
        );
        expect(IMPORT_OPTIONS_INVALID).toBe('IMPORT_OPTIONS_INVALID');
        expect(mockPostForm).not.toHaveBeenCalled();
      }
    );

    it('checks the sections before skipEdited', async () => {
      const error = await executeImport(7, makeFile(), {
        sections: [],
        skipEdited: undefined as unknown as boolean,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvalidImportSectionsError);
      expect(mockPostForm).not.toHaveBeenCalled();
    });

    it('trims and de-duplicates sections before sending', async () => {
      mockPostForm.mockResolvedValue({ data: {} });

      await executeImport(7, makeFile(), {
        sections: [' condition ', 'condition', 'allergy'],
        skipEdited: true,
      });

      const formData = mockPostForm.mock.calls[0]![1] as FormData;
      expect(formData.get('sections')).toBe('condition,allergy');
    });
  });
});
