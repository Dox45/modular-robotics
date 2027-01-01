import type { GazeEvent, GestureEvent, VoiceCommand } from './types';

export interface MultimodalEventMap {
  gaze: GazeEvent;
  gesture: GestureEvent;
  voice: VoiceCommand;
  'tracking:face_lost': { timestamp: number };
  'tracking:face_recovered': { timestamp: number };
  'tracking:hand_lost': { timestamp: number };
  'robot:emergency_stop': { active: boolean; timestamp: number };
}

type Listener<T> = (payload: T) => void;

class TypedEventBus<Events extends object> {
  private listeners = new Map<keyof Events, Set<Listener<unknown>>>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<unknown>);
    return () => {
      set?.delete(listener as Listener<unknown>);
    };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      listener(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export const eventBus = new TypedEventBus<MultimodalEventMap>();
