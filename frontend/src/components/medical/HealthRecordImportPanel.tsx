/**
 * HealthRecordImportPanel - the Import tab of the Export page.
 *
 * Flow: choose a file, preview what an import would do, choose what to
 * import, import, see the result. The server is the authority on every check;
 * the browser only saves a round trip. File contents, file names and server
 * messages are medical data: they are rendered as React text and never logged.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Center,
  Checkbox,
  FileInput,
  Group,
  List,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconCheck,
  IconInfoCircle,
  IconUpload,
} from '@tabler/icons-react';
import {
  executeImport,
  getImportFormats,
  previewImport,
  type ImportExecuteResponse,
  type ImportFormatsResponse,
  type ImportPreviewResponse,
} from '../../services/healthRecordImportService';
import {
  acceptAttribute,
  checkFile,
  classifyImportError,
  hasCcda,
  recordTypeInfo,
  writableCount,
  type ImportErrorInfo,
  type ImportStep,
} from '../../utils/healthRecordImport';
import { useCurrentPatient } from '../../hooks/useGlobalData';
import { usePatientPermissions } from '../../hooks/usePatientPermissions';
import { useDateFormat } from '../../hooks/useDateFormat';
import logger from '../../services/logger';

const COMPONENT = 'HealthRecordImportPanel';
const WIKI_URL =
  'https://github.com/afairgiant/MediKeep/wiki/Health-Record-Import';
const LIST_LIMIT = 10;
const BYTES_PER_MB = 1024 * 1024;

export interface HealthRecordImportPanelProps {
  /** Called with true when an import starts and false when it ends. */
  onBusyChange?: (_busy: boolean) => void;
}

interface PanelPatient {
  id: number;
  first_name?: string | null;
  last_name?: string | null;
  birth_date?: string | null;
}

type AlertKind =
  | Exclude<ImportErrorInfo['kind'], 'aborted' | 'unauthorized'>
  | 'wrongType'
  | 'fileTooLarge'
  | 'unreadable';

interface PanelAlert {
  kind: AlertKind;
  step: 'preview' | 'execute';
  message?: string;
}

type FormatsState =
  | { status: 'loading' }
  | { status: 'ready'; data: ImportFormatsResponse }
  | { status: 'error' }
  | { status: 'silent' };

interface PreviewSession {
  patientId: number;
  copy: File;
  data: ImportPreviewResponse;
}

// Defaults for the shared record-type labels, so t() always has English text.
const TYPE_LABEL_DEFAULTS = {
  'shared:categories.conditions': 'Conditions',
  'shared:categories.allergies': 'Allergies',
  'shared:categories.medications': 'Medications',
} as const;

function hasCounts(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const { counts } = data as { counts?: unknown };
  return (
    typeof counts === 'object' && counts !== null && !Array.isArray(counts)
  );
}

// Replies are not schema-checked beyond `counts`. These helpers keep a list
// or map field of the wrong type, or a non-string list item, from throwing
// while rendering: such values are dropped or shown as empty.
function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

// A count cell that is not a finite number is shown as 0.
function shownCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function failureFields(error: unknown): {
  status: number | undefined;
  errorCode: string | undefined;
} {
  if (typeof error !== 'object' || error === null) {
    return { status: undefined, errorCode: undefined };
  }
  const { status, data } = error as { status?: unknown; data?: unknown };
  let errorCode: string | undefined;
  if (typeof data === 'object' && data !== null && 'error_code' in data) {
    const code = (data as { error_code: unknown }).error_code;
    errorCode = typeof code === 'string' ? code : undefined;
  }
  return {
    status: typeof status === 'number' ? status : undefined,
    errorCode,
  };
}

export default function HealthRecordImportPanel({
  onBusyChange,
}: HealthRecordImportPanelProps) {
  const { t } = useTranslation(['reports', 'shared', 'common']);
  const navigate = useNavigate();
  const { formatDate } = useDateFormat() as {
    formatDate: (_value: string) => string;
  };
  const {
    patient: currentPatient,
    loading: patientLoading,
    error: patientError,
    refresh: refreshPatient,
  } = useCurrentPatient() as {
    patient: PanelPatient | null;
    loading: boolean;
    error: unknown;
    refresh: () => void;
  };
  const { isViewOnly } = usePatientPermissions();

  const [sawLoading, setSawLoading] = useState(false);
  const [formats, setFormats] = useState<FormatsState>({ status: 'loading' });
  const [formatsAttempt, setFormatsAttempt] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [alert, setAlert] = useState<PanelAlert | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [skipEdited, setSkipEdited] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [previousNotice, setPreviousNotice] = useState<
    'finished' | 'unknown' | null
  >(null);
  const [focusTick, setFocusTick] = useState(0);
  const [result, setResult] = useState<ImportExecuteResponse | null>(null);
  const [showAllWarnings, setShowAllWarnings] = useState(false);
  const [showAllUnsupported, setShowAllUnsupported] = useState(false);

  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const previewingRef = useRef(false);
  const executingRef = useRef(false);
  const patientIdRef = useRef<number | undefined>(currentPatient?.id);
  // Bumped on every real reset (a patient change after one was known). A
  // request compares it with the value it started with: ids alone cannot tell
  // 7 to 8 to 7 from no change.
  const resetGenRef = useRef(0);
  const resetFileRef = useRef<() => void>(null);
  const onBusyChangeRef = useRef(onBusyChange);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  onBusyChangeRef.current = onBusyChange;

  // One abort controller for the life of the panel: it aborts the preview
  // request on unmount. An execute never uses it, and the formats request
  // has its own controller (below).
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controller.abort();
      if (executingRef.current) {
        onBusyChangeRef.current?.(false);
      }
    };
  }, []);

  useEffect(() => {
    if (patientLoading) {
      setSawLoading(true);
    }
  }, [patientLoading]);

  const patientState: 'ready' | 'loading' | 'error' | 'none' = currentPatient
    ? 'ready'
    : patientLoading
      ? 'loading'
      : patientError
        ? 'error'
        : sawLoading
          ? 'none'
          : 'loading';

  const logFailure = useCallback((step: ImportStep, error: unknown) => {
    const { status, errorCode } = failureFields(error);
    logger.error('Health record import request failed', {
      component: COMPONENT,
      step,
      status,
      errorCode,
    });
  }, []);

  // Formats: requested on mount and on Retry.
  useEffect(() => {
    const controller = new AbortController();
    setFormats({ status: 'loading' });
    getImportFormats(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) {
          setFormats({ status: 'ready', data });
        }
      })
      .catch((error: unknown) => {
        const info = classifyImportError(error, 'formats');
        if (info.kind !== 'aborted') {
          logFailure('formats', error);
        }
        if (controller.signal.aborted) {
          return;
        }
        setFormats(
          info.kind === 'aborted' || info.kind === 'unauthorized'
            ? { status: 'silent' }
            : { status: 'error' }
        );
      });
    return () => controller.abort();
  }, [formatsAttempt, logFailure]);

  // A different patient invalidates the file step: start again.
  const patientId = currentPatient?.id;
  useEffect(() => {
    const previous = patientIdRef.current;
    if (previous === patientId) {
      return;
    }
    patientIdRef.current = patientId;
    // The first patient arriving after mount is not a reset: nothing to
    // clear, and no focus to move.
    if (previous === undefined) {
      return;
    }
    resetGenRef.current += 1;
    setSession(null);
    setResult(null);
    setAlert(null);
    setFile(null);
    setPreviousNotice(null);
    // Move focus to the heading only when it is inside the panel or nowhere
    // (body): never pull it from a control elsewhere on the page.
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      rootRef.current?.contains(active)
    ) {
      setFocusTick(tick => tick + 1);
    }
  }, [patientId]);

  useEffect(() => {
    if (!executing) {
      return undefined;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [executing]);

  // Focus: the step heading after a step change, the alert after a failure.
  useEffect(() => {
    if (session || result) {
      headingRef.current?.focus();
    }
  }, [session, result]);
  useEffect(() => {
    if (focusTick > 0) {
      headingRef.current?.focus();
    }
  }, [focusTick]);
  useEffect(() => {
    if (alert) {
      alertRef.current?.focus();
    }
  }, [alert]);

  const formatsData = formats.status === 'ready' ? formats.data : null;
  const canUseFile =
    patientState === 'ready' && !isViewOnly && formatsData !== null;

  const typeLabel = (key: string): string => {
    const info = recordTypeInfo(key);
    return info ? t(info.labelKey, TYPE_LABEL_DEFAULTS[info.labelKey]) : key;
  };

  const handleFileChange = (next: File | null) => {
    setSession(null);
    setAlert(null);
    setPreviousNotice(null);
    if (!next || !formatsData) {
      setFile(null);
      return;
    }
    const check = checkFile(
      next,
      formatsData.formats,
      formatsData.max_file_size_bytes
    );
    if (check !== 'ok') {
      // The value stays null, so Mantine does not clear the input itself: the
      // rejected file would stay selected and choosing it again fire no change.
      setFile(null);
      resetFileRef.current?.();
      setAlert({
        kind: check === 'wrongType' ? 'wrongType' : 'fileTooLarge',
        step: 'preview',
      });
      return;
    }
    setFile(next);
  };

  const handlePreview = async () => {
    if (
      !file ||
      !currentPatient ||
      !formatsData ||
      isViewOnly ||
      previewingRef.current ||
      executingRef.current
    ) {
      return;
    }
    const requestedFor = currentPatient.id;
    const generation = resetGenRef.current;
    previewingRef.current = true;
    setPreviewing(true);
    setAlert(null);
    if (session) {
      // The control that was clicked (Run preview again) goes away with the
      // session: keep focus on the page rather than dropping it to body.
      setFocusTick(tick => tick + 1);
    }
    setSession(null);
    try {
      let copy: File;
      try {
        const buffer = await file.arrayBuffer();
        if (!mountedRef.current || resetGenRef.current !== generation) {
          return;
        }
        copy = new File([buffer], file.name, { type: file.type });
      } catch (readError) {
        logFailure('preview', readError);
        if (mountedRef.current && resetGenRef.current === generation) {
          // Dropping the file clears the input (Mantine resets it when the
          // value becomes null), so choosing it again fires a change event.
          setFile(null);
          setAlert({ kind: 'unreadable', step: 'preview' });
        }
        return;
      }
      const data = await previewImport(
        requestedFor,
        copy,
        controllerRef.current?.signal
      );
      if (!mountedRef.current || resetGenRef.current !== generation) {
        return;
      }
      if (!hasCounts(data)) {
        // A 200 without the documented shape is a server fault, not a lost
        // connection: nothing to show but the generic preview failure.
        logFailure('preview', undefined);
        setAlert({ kind: 'server', step: 'preview' });
        return;
      }
      setSession({ patientId: requestedFor, copy, data });
      setSelected(Object.keys(data.counts));
      setSkipEdited(true);
      setShowAllWarnings(false);
      setShowAllUnsupported(false);
    } catch (error) {
      const info = classifyImportError(error, 'preview');
      if (info.kind !== 'aborted') {
        logFailure('preview', error);
      }
      if (!mountedRef.current || resetGenRef.current !== generation) {
        return;
      }
      if (info.kind !== 'aborted' && info.kind !== 'unauthorized') {
        setAlert({ ...info, step: 'preview' });
      }
    } finally {
      previewingRef.current = false;
      if (mountedRef.current) {
        setPreviewing(false);
      }
    }
  };

  const handleImport = async () => {
    if (
      !session ||
      !currentPatient ||
      // Deliberate defensive guard on the only destructive call: never post
      // to a patient other than the one the preview was made for.
      session.patientId !== currentPatient.id ||
      executingRef.current ||
      previewingRef.current
    ) {
      return;
    }
    const sections = Object.keys(session.data.counts).filter(key =>
      selected.includes(key)
    );
    const generation = resetGenRef.current;
    executingRef.current = true;
    setExecuting(true);
    setAlert(null);
    onBusyChangeRef.current?.(true);
    try {
      const data = await executeImport(session.patientId, session.copy, {
        sections,
        skipEdited,
      });
      if (!mountedRef.current) {
        return;
      }
      if (resetGenRef.current !== generation) {
        if (hasCounts(data)) {
          setPreviousNotice('finished');
        } else {
          logFailure('execute', undefined);
          setPreviousNotice('unknown');
        }
        return;
      }
      if (!hasCounts(data)) {
        // A 200 without the documented shape: the import has committed but
        // there is nothing to show. Say so rather than crash or go quiet.
        logFailure('execute', undefined);
        setSession(null);
        setAlert({ kind: 'maybeCompleted', step: 'execute' });
        return;
      }
      setResult(data);
      setShowAllWarnings(false);
      setSession(null);
      setFile(null);
    } catch (error) {
      const info = classifyImportError(error, 'execute');
      if (info.kind !== 'aborted') {
        logFailure('execute', error);
      }
      if (!mountedRef.current) {
        return;
      }
      if (resetGenRef.current !== generation) {
        if (info.kind !== 'aborted' && info.kind !== 'unauthorized') {
          setPreviousNotice('unknown');
        }
        return;
      }
      if (info.kind === 'maybeCompleted') {
        setSession(null);
      }
      if (info.kind !== 'aborted' && info.kind !== 'unauthorized') {
        setAlert({ ...info, step: 'execute' });
      }
    } finally {
      executingRef.current = false;
      if (mountedRef.current) {
        setExecuting(false);
        onBusyChangeRef.current?.(false);
      }
    }
  };

  const handleImportAnother = () => {
    setResult(null);
    setSession(null);
    setFile(null);
    setAlert(null);
    setFocusTick(tick => tick + 1);
  };

  const toggleSection = (key: string, checked: boolean) => {
    setSelected(current =>
      checked
        ? [...current.filter(entry => entry !== key), key]
        : current.filter(entry => entry !== key)
    );
  };

  // ---- derived values ----------------------------------------------------

  const extensionsText = formatsData
    ? acceptAttribute(formatsData.formats).split(',').join(', ')
    : '';
  const limitMb = formatsData
    ? Math.round(formatsData.max_file_size_bytes / BYTES_PER_MB)
    : 0;

  const countKeys = session ? Object.keys(session.data.counts) : [];
  const writableAll = session
    ? writableCount(session.data.counts, countKeys, skipEdited)
    : 0;
  const writableSelected = session
    ? writableCount(session.data.counts, selected, skipEdited)
    : 0;
  const nothingImportable = session !== null && countKeys.length === 0;
  const nothingNew =
    session !== null && countKeys.length > 0 && writableAll === 0;
  const nothingNewSelected =
    session !== null &&
    countKeys.length > 0 &&
    !nothingNew &&
    selected.length > 0 &&
    writableSelected === 0;
  const noneSelected =
    session !== null && countKeys.length > 0 && selected.length === 0;
  const importDisabled =
    isViewOnly ||
    executing ||
    previewing ||
    selected.length === 0 ||
    writableSelected === 0 ||
    alert?.kind === 'conflict';

  const statusText = (() => {
    if (executing)
      return t(
        'reports:import.status.importing',
        'Importing records. Please wait.'
      );
    if (result)
      return t('reports:import.status.finished', 'The import has finished.');
    if (alert) {
      return t(
        'reports:import.status.attention',
        'Something needs your attention.'
      );
    }
    if (session) {
      if (noneSelected) {
        return t(
          'reports:import.status.noneSelected',
          'No record type is selected.'
        );
      }
      return nothingImportable || nothingNew || nothingNewSelected
        ? t(
            'reports:import.status.previewEmpty',
            'Preview ready. There is nothing to import.'
          )
        : t(
            'reports:import.status.previewReady',
            'Preview ready. Review it and choose what to import.'
          );
    }
    if (previewing) {
      return t(
        'reports:import.status.previewing',
        'Reading the file and preparing the preview.'
      );
    }
    if (patientState === 'loading') {
      return t(
        'reports:import.status.loading',
        'Please wait while the page loads.'
      );
    }
    if (patientState === 'none') {
      return t('reports:import.status.noPatient', 'No patient is selected.');
    }
    if (previousNotice) {
      return t(
        'reports:import.status.previousRecord',
        'An import for the previous record ended while you were away. Check that record.'
      );
    }
    if (patientState === 'error' || formats.status === 'error') {
      return t(
        'reports:import.status.attention',
        'Something needs your attention.'
      );
    }
    if (isViewOnly) {
      return t(
        'reports:import.status.viewOnly',
        'Import is not available with view-only access.'
      );
    }
    if (formats.status === 'silent') {
      return t(
        'reports:import.status.formatsUnavailable',
        'The import options could not be loaded.'
      );
    }
    if (formats.status === 'loading') {
      return t(
        'reports:import.status.loadingFormats',
        'Please wait while the import options load.'
      );
    }
    return t('reports:import.status.ready', 'Ready for a file.');
  })();

  // ---- render helpers ----------------------------------------------------

  const describeAlert = (
    current: PanelAlert
  ): {
    title: string;
    body?: string;
    serverText?: string;
    action?: 'retry' | 'preview';
  } => {
    switch (current.kind) {
      case 'wrongType':
        return {
          title: t(
            'reports:import.errors.wrongType.title',
            'This file type is not supported'
          ),
          body: t(
            'reports:import.errors.wrongType.body',
            'Choose a file with one of these extensions: {{extensions}}.',
            { extensions: extensionsText }
          ),
        };
      case 'fileTooLarge':
        return {
          title: t(
            'reports:import.errors.fileTooLarge.title',
            'This file is too large'
          ),
          body: t(
            'reports:import.errors.fileTooLarge.body',
            'The size limit is {{size}} MB.',
            {
              size: limitMb,
            }
          ),
        };
      case 'unreadable':
        return {
          title: t(
            'reports:import.errors.unreadable.title',
            'The file could not be read'
          ),
          body: t(
            'reports:import.errors.unreadable.body',
            'Choose the file again.'
          ),
        };
      case 'network':
        return {
          title: t(
            'reports:import.errors.network.title',
            'Could not reach the server'
          ),
          body: t('reports:import.errors.network.body', 'Nothing was changed.'),
          action: 'retry',
        };
      case 'maybeCompleted':
        return {
          title: t(
            'reports:import.errors.maybeCompleted.title',
            'The import may have finished'
          ),
          body: t(
            'reports:import.errors.maybeCompleted.body',
            'The connection was lost. The import may have finished. Run the preview again: records already imported show as duplicates.'
          ),
        };
      case 'serverMessage':
        return {
          title: t(
            'reports:import.errors.serverMessage.title',
            'The file could not be imported'
          ),
          serverText: current.message,
        };
      case 'tooLarge':
        return {
          title: t(
            'reports:import.errors.tooLarge.title',
            'This file is too large for the server'
          ),
          body: t(
            'reports:import.errors.tooLarge.body',
            'Choose a smaller file.'
          ),
        };
      case 'forbidden':
        return {
          title: t(
            'reports:import.errors.forbidden.title',
            'You do not have edit access to this patient'
          ),
          body: t(
            'reports:import.errors.forbidden.body',
            'Ask the owner of this patient record for edit access.'
          ),
        };
      case 'notFound':
        return {
          title: t(
            'reports:import.errors.notFound.title',
            'This patient no longer exists'
          ),
          body: t(
            'reports:import.errors.notFound.body',
            'This patient record could not be found. Reload the page and try again.'
          ),
        };
      case 'conflict':
        return {
          title: t(
            'reports:import.errors.conflict.title',
            'These records are already being imported'
          ),
          body: t(
            'reports:import.errors.conflict.body',
            'Wait a moment, then run the preview again.'
          ),
          action: 'preview',
        };
      case 'invalidSections':
        return {
          title: t(
            'reports:import.errors.invalidSections.title',
            'No record type selected'
          ),
          body: t(
            'reports:import.errors.invalidSections.body',
            'Choose at least one record type to import.'
          ),
        };
      case 'server':
      default:
        return current.step === 'execute'
          ? {
              title: t(
                'reports:import.errors.serverExecute.title',
                'The import did not complete'
              ),
              body: t(
                'reports:import.errors.serverExecute.body',
                'Something went wrong. Run the preview again to see what was imported.'
              ),
              action: 'preview',
            }
          : {
              title: t(
                'reports:import.errors.serverPreview.title',
                'The preview failed'
              ),
              body: t(
                'reports:import.errors.serverPreview.body',
                'Something went wrong. Try again.'
              ),
            };
    }
  };

  const renderAlert = () => {
    if (!alert) {
      return null;
    }
    const info = describeAlert(alert);
    return (
      <Alert
        ref={alertRef}
        tabIndex={-1}
        color="red"
        icon={<IconAlertTriangle size={18} />}
        title={info.title}
      >
        <Stack gap="xs">
          {info.body && <Text size="sm">{info.body}</Text>}
          {info.serverText && <Text size="sm">{info.serverText}</Text>}
          {info.action && (
            <Group>
              <Button
                size="xs"
                variant="light"
                onClick={handlePreview}
                disabled={!file || !canUseFile || previewing || executing}
              >
                {info.action === 'retry'
                  ? t('shared:labels.retry', 'Retry')
                  : t(
                      'reports:import.actions.runPreviewAgain',
                      'Run preview again'
                    )}
              </Button>
            </Group>
          )}
        </Stack>
      </Alert>
    );
  };

  const renderNote = (title: string, body?: string, action?: ReactNode) => (
    <Paper withBorder p="md" radius="md">
      <Group align="flex-start" wrap="nowrap">
        <IconInfoCircle size={20} aria-hidden="true" />
        <Stack gap="xs">
          <Text fw={600}>{title}</Text>
          {body && <Text size="sm">{body}</Text>}
          {action}
        </Stack>
      </Group>
    </Paper>
  );

  const renderLimited = (
    items: string[],
    expanded: boolean,
    onExpand: () => void
  ) => {
    const shown = expanded ? items : items.slice(0, LIST_LIMIT);
    return (
      <Stack gap="xs">
        <List size="sm" spacing={4}>
          {shown.map((text, index) => (
            <List.Item key={index} style={{ overflowWrap: 'anywhere' }}>
              {text}
            </List.Item>
          ))}
        </List>
        {!expanded && items.length > LIST_LIMIT && (
          <Group>
            <Button size="xs" variant="subtle" onClick={onExpand}>
              {t('reports:import.showAll', 'Show all ({{total}})', {
                total: items.length,
              })}
            </Button>
          </Group>
        )}
      </Stack>
    );
  };

  const renderWarnings = (warnings: string[]) =>
    warnings.length === 0 ? null : (
      <Alert
        color="yellow"
        icon={<IconAlertTriangle size={18} />}
        title={t('shared:labels.warnings', 'Warnings')}
      >
        {renderLimited(warnings, showAllWarnings, () =>
          setShowAllWarnings(true)
        )}
      </Alert>
    );

  const renderPatientIntro = () => {
    if (!currentPatient) {
      return null;
    }
    const name =
      `${currentPatient.first_name ?? ''} ${currentPatient.last_name ?? ''}`.trim();
    return (
      <Text>
        {currentPatient.birth_date
          ? t(
              'reports:import.patientIntro',
              'Records will be added to {{name}}, born {{date}}',
              {
                name,
                date: formatDate(currentPatient.birth_date),
              }
            )
          : t(
              'reports:import.patientIntroNoDate',
              'Records will be added to {{name}}',
              {
                name,
              }
            )}
      </Text>
    );
  };

  const renderFormatsInfo = () =>
    formatsData && (
      <Stack gap={4}>
        <Text size="sm" fw={600}>
          {t('reports:import.acceptedFormats', 'Accepted formats')}
        </Text>
        <List size="sm" spacing={2}>
          {formatsData.formats.map(format => (
            <List.Item key={format.key}>
              {t('reports:import.formatLine', '{{name}} ({{extensions}})', {
                name: format.name,
                extensions: format.extensions.map(ext => `.${ext}`).join(', '),
              })}
            </List.Item>
          ))}
        </List>
        <Text size="sm" c="dimmed">
          {t('reports:import.maxSize', 'Maximum file size: {{size}} MB', {
            size: limitMb,
          })}
        </Text>
      </Stack>
    );

  const renderPreview = (current: PreviewSession) => {
    const { data } = current;
    const unsupportedLines = Object.entries(asRecord(data.unsupported)).map(
      ([name, count]) =>
        t('reports:import.unsupportedLine', '{{name}}: {{number}}', {
          name,
          number: count,
        })
    );
    const filePatient = data.patient;
    return (
      <Stack gap="md">
        <Title order={2} ref={headingRef} tabIndex={-1}>
          {t('reports:import.headings.preview', 'Review before importing')}
        </Title>

        {nothingImportable &&
          renderNote(
            t(
              'reports:import.notes.nothingImportable',
              'Nothing in this file can be imported.'
            )
          )}
        {nothingNew &&
          renderNote(
            t(
              'reports:import.notes.nothingNew',
              'There is nothing new to import from this file.'
            )
          )}

        {nothingNewSelected &&
          renderNote(
            t(
              'reports:import.notes.nothingNewSelected',
              'The selected record types have nothing new to import.'
            )
          )}

        {noneSelected &&
          renderNote(
            t(
              'reports:import.errors.invalidSections.title',
              'No record type selected'
            ),
            t(
              'reports:import.errors.invalidSections.body',
              'Choose at least one record type to import.'
            )
          )}

        {countKeys.length > 0 && (
          <Table.ScrollContainer minWidth={420}>
            <Table withTableBorder>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">
                    {t('reports:import.table.type', 'Record type')}
                  </Table.Th>
                  <Table.Th scope="col">
                    {t('reports:import.table.new', 'New')}
                  </Table.Th>
                  <Table.Th scope="col">
                    {t('reports:import.table.duplicate', 'Duplicate')}
                  </Table.Th>
                  <Table.Th scope="col">
                    {t('reports:import.table.changed', 'Changed')}
                  </Table.Th>
                  <Table.Th scope="col">
                    {t('reports:import.table.edited', 'Edited in MediKeep')}
                  </Table.Th>
                  <Table.Th scope="col">
                    {t('reports:import.table.include', 'Include')}
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {countKeys.map(key => {
                  const row = data.counts[key];
                  const label = typeLabel(key);
                  return (
                    <Table.Tr key={key}>
                      <Table.Th scope="row">{label}</Table.Th>
                      <Table.Td>{shownCount(row?.new)}</Table.Td>
                      <Table.Td>{shownCount(row?.duplicate)}</Table.Td>
                      <Table.Td>{shownCount(row?.changed)}</Table.Td>
                      <Table.Td>{shownCount(row?.edited)}</Table.Td>
                      <Table.Td>
                        <Checkbox
                          aria-label={t(
                            'reports:import.table.importType',
                            'Import {{type}}',
                            {
                              type: label,
                            }
                          )}
                          checked={selected.includes(key)}
                          disabled={executing}
                          onChange={event =>
                            toggleSection(key, event.currentTarget.checked)
                          }
                        />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}

        {unsupportedLines.length > 0 && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>
              {t(
                'reports:import.unsupportedTitle',
                'Not imported (unsupported types)'
              )}
            </Text>
            {renderLimited(unsupportedLines, showAllUnsupported, () =>
              setShowAllUnsupported(true)
            )}
          </Stack>
        )}

        <Stack gap={4}>
          <Text size="sm" fw={600}>
            {t('reports:import.patientInFile', 'Patient in file')}
          </Text>
          {filePatient ? (
            <>
              {filePatient.full_name && (
                <Text size="sm">
                  {t('reports:import.fileName', 'Name: {{value}}', {
                    value: filePatient.full_name,
                  })}
                </Text>
              )}
              {filePatient.birth_date && (
                <Text size="sm">
                  {t('reports:import.fileBorn', 'Born: {{value}}', {
                    value: formatDate(filePatient.birth_date),
                  })}
                </Text>
              )}
              {filePatient.gender && (
                <Text size="sm">
                  {t('reports:import.fileGender', 'Gender: {{value}}', {
                    value: filePatient.gender,
                  })}
                </Text>
              )}
            </>
          ) : (
            renderNote(
              t(
                'reports:import.notes.noPatientInFile',
                'The file gives no full name or birth date to show here.'
              )
            )
          )}
        </Stack>

        <Checkbox
          label={t(
            'reports:import.skipEdited',
            'Skip records I edited in MediKeep'
          )}
          checked={skipEdited}
          disabled={executing}
          onChange={event => setSkipEdited(event.currentTarget.checked)}
        />
        {!skipEdited && (
          <Alert
            color="yellow"
            icon={<IconAlertTriangle size={18} />}
            title={t(
              'reports:import.skipEditedOff.title',
              'Edited records will change'
            )}
          >
            {t(
              'reports:import.skipEditedOff.body',
              'Records you edited in MediKeep will be updated from the file. Your notes and tags are kept.'
            )}
          </Alert>
        )}

        {renderWarnings(asStringList(data.warnings))}
        {renderAlert()}

        <Group>
          <Button
            leftSection={<IconUpload size={16} />}
            onClick={handleImport}
            loading={executing}
            disabled={importDisabled}
          >
            {t('reports:import.actions.import', 'Import')}
          </Button>
        </Group>
      </Stack>
    );
  };

  const renderResult = (data: ImportExecuteResponse) => {
    const keys = Object.keys(data.counts);
    return (
      <Stack gap="md">
        <Title order={2} ref={headingRef} tabIndex={-1}>
          {t('reports:import.headings.result', 'Import results')}
        </Title>
        <Group gap="xs">
          <IconCheck size={18} aria-hidden="true" />
          <Text>
            {t('reports:import.result.batchId', 'Batch ID: {{id}}', {
              id: data.import_batch_id,
            })}
          </Text>
        </Group>
        <Table.ScrollContainer minWidth={420}>
          <Table withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th scope="col">
                  {t('reports:import.table.type', 'Record type')}
                </Table.Th>
                <Table.Th scope="col">
                  {t('reports:import.result.created', 'Created')}
                </Table.Th>
                <Table.Th scope="col">
                  {t('reports:import.result.updated', 'Updated')}
                </Table.Th>
                <Table.Th scope="col">
                  {t(
                    'reports:import.result.skippedDuplicate',
                    'Skipped (duplicate)'
                  )}
                </Table.Th>
                <Table.Th scope="col">
                  {t('reports:import.result.skippedEdited', 'Skipped (edited)')}
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {keys.map(key => {
                const row = data.counts[key];
                return (
                  <Table.Tr key={key}>
                    <Table.Th scope="row">{typeLabel(key)}</Table.Th>
                    <Table.Td>{shownCount(row?.created)}</Table.Td>
                    <Table.Td>{shownCount(row?.updated)}</Table.Td>
                    <Table.Td>{shownCount(row?.skipped_duplicate)}</Table.Td>
                    <Table.Td>{shownCount(row?.skipped_edited)}</Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {renderWarnings(asStringList(data.warnings))}
        <Group>
          {keys.map(key => {
            const info = recordTypeInfo(key);
            return info ? (
              <Button
                key={key}
                component={Link}
                to={info.href}
                variant="light"
                size="xs"
              >
                {t('reports:import.result.viewRecords', 'View {{type}}', {
                  type: typeLabel(key),
                })}
              </Button>
            ) : null;
          })}
          <Button variant="default" size="xs" onClick={handleImportAnother}>
            {t('reports:import.actions.importAnother', 'Import another file')}
          </Button>
        </Group>
      </Stack>
    );
  };

  const renderLoader = () => (
    <Center py="xl">
      <Stack align="center" gap="xs">
        <Loader />
        <Text>{t('common:labels.loading', 'Loading...')}</Text>
      </Stack>
    </Center>
  );

  const renderBody = () => {
    if (patientState === 'loading') {
      return renderLoader();
    }
    if (patientState === 'error') {
      return (
        <Alert
          color="red"
          icon={<IconAlertTriangle size={18} />}
          title={t(
            'reports:import.errors.patientLoad.title',
            'Could not load the patient'
          )}
        >
          <Button size="xs" variant="light" onClick={() => refreshPatient()}>
            {t('shared:labels.retry', 'Retry')}
          </Button>
        </Alert>
      );
    }
    if (patientState === 'none') {
      return renderNote(
        t('reports:import.notes.noPatient.title', 'No patient selected'),
        t(
          'reports:import.notes.noPatient.body',
          'Select a patient on the Dashboard before importing records.'
        ),
        <Group>
          <Button
            size="xs"
            variant="light"
            onClick={() => navigate('/dashboard')}
          >
            {t('reports:import.actions.goToDashboard', 'Go to Dashboard')}
          </Button>
        </Group>
      );
    }
    if (result) {
      return renderResult(result);
    }
    return (
      <Stack gap="md">
        {!session && (
          <Title order={2} ref={headingRef} tabIndex={-1}>
            {t('reports:import.headings.file', 'Choose a file')}
          </Title>
        )}
        {renderPatientIntro()}
        {isViewOnly && (
          <Text size="sm" c="dimmed">
            {t('shared:permissions.viewOnly', 'View-only access')}
          </Text>
        )}
        {formats.status === 'loading' && renderLoader()}
        {formats.status === 'error' && (
          <Alert
            color="red"
            icon={<IconAlertTriangle size={18} />}
            title={t(
              'reports:import.errors.formats.title',
              'Could not load the import options'
            )}
          >
            <Button
              size="xs"
              variant="light"
              onClick={() => setFormatsAttempt(attempt => attempt + 1)}
            >
              {t('shared:labels.retry', 'Retry')}
            </Button>
          </Alert>
        )}
        {formatsData &&
          !hasCcda(formatsData.formats) &&
          renderNote(
            t(
              'reports:import.ccdaMissing.title',
              'C-CDA is not available on this server'
            ),
            t(
              'reports:import.ccdaMissing.body',
              'This server accepts FHIR JSON only. C-CDA and MyChart zip files need the optional import package.'
            ),
            <Group>
              <Button
                size="xs"
                variant="light"
                onClick={() =>
                  window.open(WIKI_URL, '_blank', 'noopener,noreferrer')
                }
              >
                {t('reports:import.ccdaMissing.button', 'How to enable it')}
              </Button>
            </Group>
          )}
        {renderFormatsInfo()}
        <FileInput
          label={t('reports:import.fileLabel', 'File to import')}
          placeholder={t('reports:import.filePlaceholder', 'Choose a file')}
          leftSection={<IconUpload size={16} />}
          accept={
            formatsData ? acceptAttribute(formatsData.formats) : undefined
          }
          value={file}
          onChange={handleFileChange}
          resetRef={resetFileRef}
          disabled={!canUseFile || previewing || executing}
          fileInputProps={{ disabled: !canUseFile || previewing || executing }}
        />
        {!session && renderAlert()}
        {previousNotice &&
          renderNote(
            previousNotice === 'finished'
              ? t(
                  'reports:import.notes.previousFinished.title',
                  'An import for the previous record has finished'
                )
              : t(
                  'reports:import.notes.previousUnknown.title',
                  'An import for the previous record did not report a result'
                ),
            previousNotice === 'finished'
              ? t(
                  'reports:import.notes.previousFinished.body',
                  'It was started before you switched records. Check that record to see what was imported.'
                )
              : t(
                  'reports:import.notes.previousUnknown.body',
                  'It was started before you switched records. Check that record to see whether anything was imported.'
                )
          )}
        {!session && (
          <Group>
            <Button
              onClick={handlePreview}
              loading={previewing}
              disabled={!file || !canUseFile || previewing || executing}
            >
              {t('reports:import.actions.preview', 'Preview')}
            </Button>
          </Group>
        )}
        {session && renderPreview(session)}
      </Stack>
    );
  };

  return (
    <Stack gap="md" ref={rootRef} data-testid="health-record-import-panel">
      <VisuallyHidden role="status">{statusText}</VisuallyHidden>
      {renderBody()}
    </Stack>
  );
}
