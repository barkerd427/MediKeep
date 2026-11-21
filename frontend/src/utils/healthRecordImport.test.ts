import { describe, it, expect } from 'vitest';
import {
  acceptAttribute,
  hasCcda,
  checkFile,
  writableCount,
  recordTypeInfo,
  classifyImportError,
} from './healthRecordImport';
import type {
  ImportFormat,
  PreviewCounts,
} from '../services/healthRecordImportService';
import {
  IMPORT_SECTIONS_INVALID,
  InvalidImportSectionsError,
} from '../services/healthRecordImportService';

const fhir: ImportFormat = {
  key: 'fhir_bundle',
  name: 'FHIR Bundle',
  extensions: ['json'],
};
const ccda: ImportFormat = {
  key: 'ccda',
  name: 'C-CDA',
  extensions: ['xml', 'zip'],
};
const MB = 1024 * 1024;

const httpError = (status: number, data?: unknown): Error =>
  Object.assign(new Error(`HTTP ${status}`), { status, data });

describe('acceptAttribute', () => {
  it('adds a dot to every extension, in order', () => {
    expect(acceptAttribute([fhir, ccda])).toBe('.json,.xml,.zip');
  });

  it('returns an empty string for no formats', () => {
    expect(acceptAttribute([])).toBe('');
  });
});

describe('hasCcda', () => {
  it('is true only when the ccda format is listed', () => {
    expect(hasCcda([fhir, ccda])).toBe(true);
    expect(hasCcda([fhir])).toBe(false);
  });
});

describe('checkFile', () => {
  const formats = [fhir, ccda];

  it('returns ok for a listed extension within the limit, case-insensitively', () => {
    expect(checkFile({ name: 'a.json', size: 10 }, formats, 50 * MB)).toBe(
      'ok'
    );
    expect(checkFile({ name: 'A.JSON', size: 10 }, formats, 50 * MB)).toBe(
      'ok'
    );
    expect(
      checkFile({ name: 'x.y.Zip', size: 50 * MB }, formats, 50 * MB)
    ).toBe('ok');
  });

  it('returns wrongType for an unlisted or missing extension', () => {
    expect(checkFile({ name: 'a.pdf', size: 10 }, formats, 50 * MB)).toBe(
      'wrongType'
    );
    expect(checkFile({ name: 'json', size: 10 }, formats, 50 * MB)).toBe(
      'wrongType'
    );
    expect(checkFile({ name: 'a.json.', size: 10 }, formats, 50 * MB)).toBe(
      'wrongType'
    );
  });

  it('matches a format that lists its extension in upper case (no leading dot)', () => {
    const upper: ImportFormat = { key: 'u', name: 'U', extensions: ['JSON'] };
    expect(checkFile({ name: 'a.json', size: 10 }, [upper], 50 * MB)).toBe(
      'ok'
    );
    expect(checkFile({ name: 'A.JSON', size: 10 }, [upper], 50 * MB)).toBe(
      'ok'
    );
  });

  it('never accepts a file with no extension, even if a format lists an empty one', () => {
    const empty: ImportFormat = { key: 'e', name: 'E', extensions: [''] };
    expect(checkFile({ name: 'json', size: 10 }, [empty], 50 * MB)).toBe(
      'wrongType'
    );
    expect(checkFile({ name: 'a.json.', size: 10 }, [empty], 50 * MB)).toBe(
      'wrongType'
    );
  });

  it('returns tooLarge when over the limit', () => {
    expect(
      checkFile({ name: 'a.json', size: 50 * MB + 1 }, formats, 50 * MB)
    ).toBe('tooLarge');
  });

  it('reports wrongType before tooLarge', () => {
    expect(checkFile({ name: 'a.pdf', size: 60 * MB }, formats, 50 * MB)).toBe(
      'wrongType'
    );
  });
});

describe('writableCount', () => {
  const counts: Record<string, PreviewCounts> = {
    condition: { new: 2, duplicate: 5, changed: 3, edited: 1 },
    allergy: { new: 1, duplicate: 0, changed: 2, edited: 2 },
    medication: { new: 4, duplicate: 0, changed: 0, edited: 0 },
  };

  it('sums new + changed over the checked types', () => {
    expect(writableCount(counts, ['condition', 'allergy'], false)).toBe(8);
  });

  it('subtracts edited when skipEdited is on', () => {
    expect(writableCount(counts, ['condition', 'allergy'], true)).toBe(5);
  });

  it('counts a repeated section once', () => {
    expect(writableCount(counts, ['condition', 'condition'], false)).toBe(5);
    expect(writableCount(counts, ['condition', 'condition'], true)).toBe(4);
  });

  it('treats a missing or non-finite count field as 0', () => {
    const partial = {
      condition: { new: 2, changed: 3 },
      allergy: { new: Number.NaN, duplicate: 0, changed: 2, edited: 1 },
      medication: { new: 4, duplicate: 0, changed: Infinity, edited: 0 },
    } as unknown as Record<string, PreviewCounts>;
    expect(writableCount(partial, ['condition'], false)).toBe(5);
    expect(writableCount(partial, ['condition'], true)).toBe(5);
    expect(writableCount(partial, ['allergy'], true)).toBe(1);
    expect(writableCount(partial, ['medication'], false)).toBe(4);
  });

  it('ignores prototype keys used as section names', () => {
    expect(
      writableCount(counts, ['toString', '__proto__', 'constructor'], false)
    ).toBe(0);
  });

  it('ignores counts inherited from the prototype', () => {
    const inherited = Object.create({
      polluted: { new: 5, duplicate: 0, changed: 5, edited: 0 },
    }) as Record<string, PreviewCounts>;
    expect(writableCount(inherited, ['polluted'], false)).toBe(0);
  });

  it('ignores unchecked and unknown types', () => {
    expect(writableCount(counts, ['medication', 'nope'], true)).toBe(4);
    expect(writableCount(counts, [], true)).toBe(0);
  });
});

describe('recordTypeInfo', () => {
  it('maps known keys to a label key and a list route', () => {
    expect(recordTypeInfo('condition')).toEqual({
      labelKey: 'shared:categories.conditions',
      href: '/conditions',
    });
    expect(recordTypeInfo('allergy')).toEqual({
      labelKey: 'shared:categories.allergies',
      href: '/allergies',
    });
    expect(recordTypeInfo('medication')).toEqual({
      labelKey: 'shared:categories.medications',
      href: '/medications',
    });
  });

  it('returns null for an unknown key', () => {
    expect(recordTypeInfo('procedure')).toBeNull();
    expect(recordTypeInfo('toString')).toBeNull();
    expect(recordTypeInfo('__proto__')).toBeNull();
    expect(recordTypeInfo('constructor')).toBeNull();
  });
});

describe('classifyImportError', () => {
  it('aborted: AbortError, in every step', () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    for (const step of ['formats', 'preview', 'execute'] as const) {
      expect(classifyImportError(abort, step)).toEqual({ kind: 'aborted' });
    }
  });

  it('unauthorized: 401', () => {
    expect(classifyImportError(httpError(401), 'execute')).toEqual({
      kind: 'unauthorized',
    });
    expect(classifyImportError(httpError(401), 'formats')).toEqual({
      kind: 'unauthorized',
    });
  });

  it('network: no status in formats and preview steps', () => {
    expect(
      classifyImportError(new TypeError('Failed to fetch'), 'preview')
    ).toEqual({ kind: 'network' });
    expect(
      classifyImportError(new TypeError('Failed to fetch'), 'formats')
    ).toEqual({ kind: 'network' });
  });

  it('maybeCompleted: execute with no status, 502, 503 or 504', () => {
    expect(
      classifyImportError(new TypeError('Failed to fetch'), 'execute')
    ).toEqual({ kind: 'maybeCompleted' });
    for (const status of [502, 503, 504]) {
      expect(classifyImportError(httpError(status), 'execute')).toEqual({
        kind: 'maybeCompleted',
      });
    }
  });

  it('a 503 in the preview step is server', () => {
    expect(classifyImportError(httpError(503), 'preview')).toEqual({
      kind: 'server',
    });
  });

  it('serverMessage: 400 and 422 carry data.message, not error.message', () => {
    const err = Object.assign(new Error('[{"loc":["body"]}]'), {
      status: 422,
      data: { message: 'File exceeds 50 MB limit', detail: [{ loc: ['x'] }] },
    });
    expect(classifyImportError(err, 'preview')).toEqual({
      kind: 'serverMessage',
      message: 'File exceeds 50 MB limit',
    });
    expect(
      classifyImportError(
        httpError(400, { message: 'Unsupported format' }),
        'execute'
      )
    ).toEqual({ kind: 'serverMessage', message: 'Unsupported format' });
  });

  it('serverMessage carries no text when data is a string or has no string message', () => {
    expect(
      classifyImportError(httpError(400, '<html>Bad</html>'), 'preview')
    ).toEqual({ kind: 'serverMessage' });
    expect(
      classifyImportError(httpError(422, { message: 5 }), 'preview')
    ).toEqual({ kind: 'serverMessage' });
    expect(classifyImportError(httpError(422), 'preview')).toEqual({
      kind: 'serverMessage',
    });
  });

  it('serverMessage carries no text for a null data, an empty message or a blank one', () => {
    expect(classifyImportError(httpError(422, null), 'preview')).toEqual({
      kind: 'serverMessage',
    });
    expect(
      classifyImportError(httpError(422, { message: '' }), 'preview')
    ).toEqual({ kind: 'serverMessage' });
    expect(
      classifyImportError(httpError(400, { message: '  \n ' }), 'execute')
    ).toEqual({ kind: 'serverMessage' });
  });

  it('treats a non-number status as no status', () => {
    const stringStatus = Object.assign(new Error('x'), { status: '500' });
    expect(classifyImportError(stringStatus, 'preview')).toEqual({
      kind: 'network',
    });
    expect(classifyImportError(stringStatus, 'execute')).toEqual({
      kind: 'maybeCompleted',
    });
  });

  it('maps 413, 403, 404 and 409', () => {
    expect(classifyImportError(httpError(413), 'preview')).toEqual({
      kind: 'tooLarge',
    });
    expect(classifyImportError(httpError(403), 'preview')).toEqual({
      kind: 'forbidden',
    });
    expect(classifyImportError(httpError(404), 'execute')).toEqual({
      kind: 'notFound',
    });
    expect(classifyImportError(httpError(409), 'execute')).toEqual({
      kind: 'conflict',
    });
  });

  it('server: other 5xx and any other 4xx', () => {
    expect(classifyImportError(httpError(500), 'execute')).toEqual({
      kind: 'server',
    });
    expect(classifyImportError(httpError(418), 'preview')).toEqual({
      kind: 'server',
    });
  });

  it('invalidSections: the service section guard is never a network loss or a possible import', () => {
    // Shaped like the service's InvalidImportSectionsError (name and code).
    const guard = Object.assign(
      new Error('executeImport requires at least one section'),
      { name: 'InvalidImportSectionsError', code: 'IMPORT_SECTIONS_INVALID' }
    );
    expect(classifyImportError(guard, 'execute')).toEqual({
      kind: 'invalidSections',
    });
    expect(classifyImportError(guard, 'preview')).toEqual({
      kind: 'invalidSections',
    });
  });

  it('invalidSections: the real service error, at preview and execute', () => {
    const real = new InvalidImportSectionsError('x');
    expect(classifyImportError(real, 'preview')).toEqual({
      kind: 'invalidSections',
    });
    expect(classifyImportError(real, 'execute')).toEqual({
      kind: 'invalidSections',
    });
  });

  it('invalidSections: matches on code alone or on name alone', () => {
    const codeOnly = Object.assign(new Error('x'), {
      code: IMPORT_SECTIONS_INVALID,
    });
    const nameOnly = Object.assign(new Error('x'), {
      name: 'InvalidImportSectionsError',
    });
    for (const error of [codeOnly, nameOnly]) {
      expect(classifyImportError(error, 'execute')).toEqual({
        kind: 'invalidSections',
      });
      expect(classifyImportError(error, 'preview')).toEqual({
        kind: 'invalidSections',
      });
    }
  });

  it('the service skipEdited guard is a pre-request failure, never "may have finished"', () => {
    const guard = Object.assign(new TypeError('skipEdited must be a boolean'), {
      code: 'IMPORT_OPTIONS_INVALID',
    });
    expect(classifyImportError(guard, 'execute')).toEqual({ kind: 'server' });
    expect(classifyImportError(guard, 'preview')).toEqual({ kind: 'server' });
  });

  it('copes with non-Error values', () => {
    expect(classifyImportError(null, 'preview')).toEqual({ kind: 'network' });
    expect(classifyImportError('boom', 'execute')).toEqual({
      kind: 'maybeCompleted',
    });
  });
});
