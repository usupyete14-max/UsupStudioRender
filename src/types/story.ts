export type ActorId = 'karso' | 'sari';

export type CameraAngle =
  | 'drone'
  | 'hero_rendah'
  | 'bahu'
  | 'makro'
  | 'miring'
  | 'sejajar'
  | 'atas'
  | 'naik';

export type ActorAction = 'diam' | 'jalan' | 'tanam' | 'tunjuk' | 'lambai';

export type ActorExpression = 'senang' | 'tawa' | 'kaget' | 'mikir';

export interface ActorState {
  pos: [number, number, number];
  ke?: [number, number];
  aksi?: ActorAction;
  ekspresi?: ActorExpression;
  angguk?: number;
  toleh?: number;
}

export interface Shot {
  angle: CameraAngle;
  durasi: number;
  fokus?: ActorId;
  lihat?: ActorId;
  pusat?: [number, number];
  label?: string;
  kartu?: 'intro' | 'outro';
  bicara?: ActorId;
  teks?: string[];
  aktor?: Partial<Record<ActorId, ActorState>>;
}

export interface Story {
  ukuran?: [number, number];
  fps: number;
  part?: number | null;
  judul?: string;
  bersambung?: boolean;
  watermark?: string;
  shots: Shot[];
}

export type FontLoadStatus = 'loading' | 'loaded' | 'fallback' | 'error';

export interface RawCapabilities {
  webgl2: boolean;
  canvas2d: boolean;
  fontApi: boolean;
  webCodecsVideo: boolean;
  webCodecsAudio: boolean;
  isMobileViewport?: boolean;
}

export interface CapabilityItem {
  id: 'webgl2' | 'canvas2d' | 'font' | 'webcodecs';
  label: string;
  status: 'ok' | 'warning' | 'error';
  detail: string;
}

export interface CapabilityReport {
  canRunStage1: boolean;
  blockingErrors: string[];
  warnings: string[];
  items: CapabilityItem[];
}

export interface EngineWindow extends Window {
  init?: (w: number, h: number) => void;
  setStory?: (story: Story) => number;
  renderFrame?: (index: number) => void;
  __unimateEngineLoaded?: boolean;
}

export interface StoryTimeline {
  starts: number[];
  totalSeconds: number;
  totalFrames: number;
  width: number;
  height: number;
  fps: number;
}
