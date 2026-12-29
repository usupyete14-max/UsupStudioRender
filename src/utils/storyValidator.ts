import type { ActorId, CameraAngle, Story } from '../types/story';

const VALID_ANGLES: readonly CameraAngle[] = [
  'drone',
  'hero_rendah',
  'bahu',
  'makro',
  'miring',
  'sejajar',
  'atas',
  'naik',
];

const VALID_ACTORS: readonly ActorId[] = ['karso', 'sari'];
const VALID_ACTIONS = ['diam', 'jalan', 'tanam', 'tunjuk', 'lambai'] as const;
const VALID_EXPRESSIONS = ['senang', 'tawa', 'kaget', 'mikir'] as const;
const VALID_CARDS = ['intro', 'outro'] as const;

export interface StoryValidationError {
  message: string;
  location: string;
  line?: number;
  column?: number;
  snippet?: string;
}

export type StoryValidationResult =
  | { ok: true; story: Story }
  | { ok: false; error: StoryValidationError };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let column = 1;

  for (let i = 0; i < safeOffset; i++) {
    if (text[i] === '\n') {
      line++;
      column = 1;
    } else {
      column++;
    }
  }

  return { line, column };
}

function buildSnippet(text: string, line: number, column?: number): string | undefined {
  const lines = text.split(/\r?\n/);
  const target = lines[line - 1];
  if (target === undefined) return undefined;
  const lineText = `Baris ${line}: ${target}`;
  if (column && column > 0) {
    const prefixLen = `Baris ${line}: `.length;
    const caretOffset = Math.max(0, prefixLen + column - 1);
    return `${lineText}\n${' '.repeat(Math.min(caretOffset, lineText.length + 1))}^`;
  }
  return lineText;
}

function findApproximateLineForKey(raw: string, keyName: string): number | undefined {
  const lines = raw.split(/\r?\n/);
  const pattern = new RegExp(`"${keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:`);
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  return undefined;
}

function parseJsonSyntaxError(raw: string, err: unknown): StoryValidationError {
  const rawMessage = err instanceof Error ? err.message : String(err);

  // Firefox / Safari style: "line X column Y"
  const lineColMatch = rawMessage.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  if (lineColMatch) {
    const line = Number(lineColMatch[1]);
    const column = Number(lineColMatch[2]);
    return {
      message: 'Sintaks JSON tidak valid. Periksa tanda koma, kutip ganda, atau kurung.',
      location: `Baris ${line}, kolom ${column}`,
      line,
      column,
      snippet: buildSnippet(raw, line, column),
    };
  }

  // V8 / Chrome style: "at position N"
  const posMatch = rawMessage.match(/position\s+(\d+)/i);
  if (posMatch) {
    const offset = Number(posMatch[1]);
    const { line, column } = offsetToLineColumn(raw, offset);
    return {
      message: 'Sintaks JSON tidak valid. Periksa tanda koma, kutip ganda, atau kurung.',
      location: `Baris ${line}, kolom ${column}`,
      line,
      column,
      snippet: buildSnippet(raw, line, column),
    };
  }

  return {
    message: `Sintaks JSON tidak valid (${rawMessage}).`,
    location: 'Format JSON',
  };
}

function failAt(
  raw: string,
  location: string,
  message: string,
  keyHint?: string,
): StoryValidationResult {
  const line = keyHint ? findApproximateLineForKey(raw, keyHint) : undefined;
  return {
    ok: false,
    error: {
      message,
      location: line ? `${location} (sekitar baris ${line})` : location,
      line,
      snippet: line ? buildSnippet(raw, line) : undefined,
    },
  };
}

export function didResolutionChange(
  prev: [number, number],
  next: [number, number],
): boolean {
  return prev[0] !== next[0] || prev[1] !== next[1];
}

export function parseAndValidateStory(rawJson: string): StoryValidationResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        message: 'Isi editor masih kosong. Masukkan objek JSON cerita atau unggah file cerita.json.',
        location: 'Baris 1, kolom 1',
        line: 1,
        column: 1,
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      error: parseJsonSyntaxError(rawJson, err),
    };
  }

  if (!isPlainObject(parsed)) {
    return failAt(rawJson, 'Akar JSON', 'Akar JSON harus berupa objek ({ ... }).');
  }

  // ukuran
  if (parsed.ukuran !== undefined) {
    if (
      !Array.isArray(parsed.ukuran) ||
      parsed.ukuran.length !== 2 ||
      !isFiniteNumber(parsed.ukuran[0]) ||
      !isFiniteNumber(parsed.ukuran[1]) ||
      parsed.ukuran[0] < 120 ||
      parsed.ukuran[1] < 120
    ) {
      return failAt(
        rawJson,
        'ukuran',
        '"ukuran" harus berupa array [lebar, tinggi] berupa angka minimal 120.',
        'ukuran',
      );
    }
  }

  // fps
  if (!isFiniteNumber(parsed.fps) || parsed.fps <= 0 || parsed.fps > 120) {
    return failAt(
      rawJson,
      'fps',
      '"fps" wajib diisi angka positif antara 1 hingga 120.',
      'fps',
    );
  }

  // optional scalar metadata
  if (
    parsed.part !== undefined &&
    parsed.part !== null &&
    typeof parsed.part !== 'number' &&
    typeof parsed.part !== 'string'
  ) {
    return failAt(rawJson, 'part', '"part" harus berupa angka, teks, atau null.', 'part');
  }

  if (parsed.judul !== undefined && typeof parsed.judul !== 'string') {
    return failAt(rawJson, 'judul', '"judul" harus berupa teks.', 'judul');
  }

  if (parsed.bersambung !== undefined && typeof parsed.bersambung !== 'boolean') {
    return failAt(rawJson, 'bersambung', '"bersambung" harus berupa true atau false.', 'bersambung');
  }

  if (parsed.watermark !== undefined && typeof parsed.watermark !== 'string') {
    return failAt(rawJson, 'watermark', '"watermark" harus berupa teks.', 'watermark');
  }

  // shots
  if (!Array.isArray(parsed.shots) || parsed.shots.length === 0) {
    return failAt(
      rawJson,
      'shots',
      '"shots" wajib berupa array berisi minimal 1 adegan.',
      'shots',
    );
  }

  for (let i = 0; i < parsed.shots.length; i++) {
    const shot: unknown = parsed.shots[i];
    const loc = `shots[${i}]`;

    if (!isPlainObject(shot)) {
      return failAt(rawJson, loc, `Adegan ke-${i + 1} harus berupa objek.`, 'shots');
    }

    if (typeof shot.angle !== 'string' || !VALID_ANGLES.includes(shot.angle as CameraAngle)) {
      return failAt(
        rawJson,
        `${loc}.angle`,
        `Angle tidak dikenal pada adegan ke-${i + 1}. Pilihan: ${VALID_ANGLES.join(', ')}.`,
        'angle',
      );
    }

    if (!isFiniteNumber(shot.durasi) || shot.durasi <= 0) {
      return failAt(
        rawJson,
        `${loc}.durasi`,
        `Durasi pada adegan ke-${i + 1} wajib angka lebih dari 0 detik.`,
        'durasi',
      );
    }

    if (shot.kartu !== undefined && !VALID_CARDS.includes(shot.kartu as (typeof VALID_CARDS)[number])) {
      return failAt(
        rawJson,
        `${loc}.kartu`,
        `"kartu" pada adegan ke-${i + 1} hanya boleh "intro" atau "outro".`,
        'kartu',
      );
    }

    if (shot.label !== undefined && typeof shot.label !== 'string') {
      return failAt(rawJson, `${loc}.label`, `"label" pada adegan ke-${i + 1} harus berupa teks.`, 'label');
    }

    if (shot.fokus !== undefined && !VALID_ACTORS.includes(shot.fokus as ActorId)) {
      return failAt(
        rawJson,
        `${loc}.fokus`,
        `"fokus" pada adegan ke-${i + 1} harus "karso" atau "sari".`,
        'fokus',
      );
    }

    if (shot.bicara !== undefined && !VALID_ACTORS.includes(shot.bicara as ActorId)) {
      return failAt(
        rawJson,
        `${loc}.bicara`,
        `"bicara" pada adegan ke-${i + 1} harus "karso" atau "sari".`,
        'bicara',
      );
    }

    if (shot.pusat !== undefined) {
      if (
        !Array.isArray(shot.pusat) ||
        shot.pusat.length !== 2 ||
        !isFiniteNumber(shot.pusat[0]) ||
        !isFiniteNumber(shot.pusat[1])
      ) {
        return failAt(
          rawJson,
          `${loc}.pusat`,
          `"pusat" pada adegan ke-${i + 1} harus berupa [x, z].`,
          'pusat',
        );
      }
    }

    if (shot.teks !== undefined) {
      if (!Array.isArray(shot.teks) || shot.teks.some((t) => typeof t !== 'string')) {
        return failAt(
          rawJson,
          `${loc}.teks`,
          `"teks" pada adegan ke-${i + 1} harus berupa array teks.`,
          'teks',
        );
      }
    }

    if (shot.aktor !== undefined) {
      if (!isPlainObject(shot.aktor)) {
        return failAt(rawJson, `${loc}.aktor`, `"aktor" pada adegan ke-${i + 1} harus berupa objek.`, 'aktor');
      }

      for (const [actorId, actorVal] of Object.entries(shot.aktor)) {
        if (!VALID_ACTORS.includes(actorId as ActorId)) {
          return failAt(
            rawJson,
            `${loc}.aktor.${actorId}`,
            `Karakter "${actorId}" tidak dikenal pada adegan ke-${i + 1}. Gunakan "karso" atau "sari".`,
            actorId,
          );
        }
        if (!isPlainObject(actorVal)) {
          return failAt(
            rawJson,
            `${loc}.aktor.${actorId}`,
            `Data aktor "${actorId}" pada adegan ke-${i + 1} harus berupa objek.`,
            actorId,
          );
        }
        if (
          !Array.isArray(actorVal.pos) ||
          actorVal.pos.length !== 3 ||
          !actorVal.pos.every(isFiniteNumber)
        ) {
          return failAt(
            rawJson,
            `${loc}.aktor.${actorId}.pos`,
            `"pos" untuk "${actorId}" pada adegan ke-${i + 1} harus berupa [x, z, rotasi].`,
            'pos',
          );
        }
        if (actorVal.ke !== undefined) {
          if (
            !Array.isArray(actorVal.ke) ||
            actorVal.ke.length !== 2 ||
            !actorVal.ke.every(isFiniteNumber)
          ) {
            return failAt(
              rawJson,
              `${loc}.aktor.${actorId}.ke`,
              `"ke" untuk "${actorId}" pada adegan ke-${i + 1} harus berupa [x, z].`,
              'ke',
            );
          }
        }
        if (
          actorVal.aksi !== undefined &&
          !VALID_ACTIONS.includes(actorVal.aksi as (typeof VALID_ACTIONS)[number])
        ) {
          return failAt(
            rawJson,
            `${loc}.aktor.${actorId}.aksi`,
            `"aksi" untuk "${actorId}" tidak dikenal. Pilihan: ${VALID_ACTIONS.join(', ')}.`,
            'aksi',
          );
        }
        if (
          actorVal.ekspresi !== undefined &&
          !VALID_EXPRESSIONS.includes(actorVal.ekspresi as (typeof VALID_EXPRESSIONS)[number])
        ) {
          return failAt(
            rawJson,
            `${loc}.aktor.${actorId}.ekspresi`,
            `"ekspresi" untuk "${actorId}" tidak dikenal. Pilihan: ${VALID_EXPRESSIONS.join(', ')}.`,
            'ekspresi',
          );
        }
      }
    }

    // engine.js camera('bahu') reads a[sh.lihat].pos directly
    if (shot.angle === 'bahu') {
      const actors = isPlainObject(shot.aktor) ? shot.aktor : {};
      const lihat = shot.lihat;
      if (typeof lihat !== 'string' || !VALID_ACTORS.includes(lihat as ActorId) || !actors[lihat]) {
        return failAt(
          rawJson,
          `${loc}.lihat`,
          `Angle "bahu" pada adegan ke-${i + 1} wajib mengisi "lihat" yang ada di "aktor" (karso/sari).`,
          'lihat',
        );
      }
    }
  }

  return { ok: true, story: parsed as unknown as Story };
}
