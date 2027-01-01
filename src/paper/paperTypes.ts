export type PaperControlKind = 'trackpad' | 'button' | 'slider' | 'scroll_pad';

export type PaperActionType =
  | 'mouse_trackpad'
  | 'left_click'
  | 'right_click'
  | 'play_pause'
  | 'vol_up'
  | 'vol_down'
  | 'mute'
  | 'next_track'
  | 'prev_track'
  | 'copy'
  | 'paste'
  | 'undo'
  | 'scroll_up'
  | 'scroll_down'
  | 'space'
  | 'enter'
  | 'escape'
  | 'synth_note'
  | 'volume_slider';

export interface NormalizedBox {
  x: number; // 0..1 left (in mirrored display coordinates)
  y: number; // 0..1 top
  width: number; // 0..1
  height: number; // 0..1
}

export interface PaperControl {
  id: string;
  kind: PaperControlKind;
  label: string;
  action: PaperActionType;
  bounds: NormalizedBox;
  value?: number; // 0..1 for sliders
  noteHz?: number; // optional frequency for synth_note buttons
  active?: boolean;
  lastTriggeredAt?: number;
}

export interface PaperScanResult {
  controls: PaperControl[];
  summary: string;
  source: 'gemini-vision' | 'manual';
  scannedAt: number;
}

export interface OSBridgeStatus {
  available: boolean;
  driver: 'ydotool' | 'xdotool' | 'pyautogui' | 'virtual-only';
  sessionType: string;
  installHint?: string;
}

export type PaperOutputEvent =
  | { type: 'move_rel'; dx: number; dy: number }
  | { type: 'move_abs'; nx: number; ny: number }
  | { type: 'click'; button: 'left' | 'right' }
  | { type: 'scroll'; dy: number }
  | { type: 'slider'; controlId: string; action: PaperActionType; value: number }
  | { type: 'button'; controlId: string; label: string; action: PaperActionType; noteHz?: number };

