import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  mode: 'smart',
  font: 'Vazirmatn',
  customFont: '',
  fontScale: 100,
  lineHeight: 1.85,
  persianDigits: false,
  rtlInput: true,
  isolateInlineCode: true,
  // What to do when Antigravity starts without the debug port (typically right after an update):
  // 'auto' = relaunch silently once for a freshly started updated build, otherwise ask;
  // 'prompt' = always ask; 'off' = only repair shortcuts.
  recovery: 'auto'
});

const VALID_MODES = new Set(['smart', 'auto', 'force']);
const VALID_RECOVERY = new Set(['auto', 'prompt', 'off']);
const MIN_LINE_HEIGHT = 1.4;
const MAX_LINE_HEIGHT = 2.3;

export function dataDirPath(home = homedir()) {
  return join(home, '.gemini', 'antigravity', 'plugin_data', 'antigravity-persian-rtl');
}

export function sanitizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;

  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (typeof raw.mode === 'string' && VALID_MODES.has(raw.mode)) out.mode = raw.mode;
  if (typeof raw.font === 'string' && raw.font.trim()) out.font = raw.font.trim().slice(0, 80);
  if (typeof raw.customFont === 'string') out.customFont = raw.customFont.slice(0, 80);

  if (typeof raw.fontScale === 'number' && Number.isFinite(raw.fontScale)) {
    out.fontScale = Math.min(135, Math.max(85, Math.round(raw.fontScale)));
  }
  if (
    typeof raw.lineHeight === 'number' &&
    Number.isFinite(raw.lineHeight) &&
    raw.lineHeight >= MIN_LINE_HEIGHT &&
    raw.lineHeight <= MAX_LINE_HEIGHT
  ) {
    out.lineHeight = Math.round(raw.lineHeight * 100) / 100;
  }
  if (typeof raw.persianDigits === 'boolean') out.persianDigits = raw.persianDigits;
  if (typeof raw.rtlInput === 'boolean') out.rtlInput = raw.rtlInput;
  if (typeof raw.isolateInlineCode === 'boolean') out.isolateInlineCode = raw.isolateInlineCode;
  if (typeof raw.recovery === 'string' && VALID_RECOVERY.has(raw.recovery)) out.recovery = raw.recovery;

  return out;
}

function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = join(dirname(filePath), `.agy-rtl-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

export function createSettingsStore(dataDir = dataDirPath()) {
  const filePath = join(dataDir, 'settings.json');
  const get = () => {
    if (!existsSync(filePath)) return { ...DEFAULT_SETTINGS };
    try {
      return sanitizeSettings(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  };
  const set = (patch) => {
    const next = sanitizeSettings({ ...get(), ...(patch && typeof patch === 'object' ? patch : {}) });
    atomicWriteJson(filePath, next);
    return next;
  };
  const reset = () => {
    const next = { ...DEFAULT_SETTINGS };
    atomicWriteJson(filePath, next);
    return next;
  };
  return { filePath, get, set, reset };
}
