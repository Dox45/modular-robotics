import { z } from 'zod';
import type { ActionName, PrimitiveType, VoiceCommand } from '../shared/types';

export const NAMED_COLORS: Record<string, string> = {
  red: '#ef4444',
  crimson: '#dc2626',
  ruby: '#e11d48',
  scarlet: '#f43f5e',
  orange: '#f97316',
  amber: '#f59e0b',
  gold: '#eab308',
  golden: '#eab308',
  yellow: '#facc15',
  lime: '#84cc16',
  green: '#22c55e',
  emerald: '#10b981',
  teal: '#14b8a6',
  cyan: '#06b6d4',
  aqua: '#22d3ee',
  sky: '#38bdf8',
  blue: '#3b82f6',
  cobalt: '#2563eb',
  navy: '#1d4ed8',
  indigo: '#6366f1',
  purple: '#a855f7',
  violet: '#8b5cf6',
  magenta: '#d946ef',
  pink: '#ec4899',
  rose: '#f43f5e',
  white: '#f8fafc',
  silver: '#cbd5e1',
  gray: '#64748b',
  grey: '#64748b',
  charcoal: '#334155',
  black: '#111827',
  brown: '#92400e',
  wood: '#a16207',
  wooden: '#a16207',
  copper: '#c2410c',
  bronze: '#b45309',
  coral: '#fb7185',
  turquoise: '#2dd4bf',
};

export function resolveColor(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(cleaned)) return cleaned;
  if (/^#[0-9a-f]{3}$/i.test(cleaned)) {
    const [, r, g, b] = cleaned;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (NAMED_COLORS[cleaned]) return NAMED_COLORS[cleaned];
  for (const [name, hex] of Object.entries(NAMED_COLORS)) {
    if (cleaned.includes(name)) return hex;
  }
  return undefined;
}

const Vec3Schema = z.object({
  x: z.number().min(-10).max(10),
  y: z.number().min(-5).max(10),
  z: z.number().min(-10).max(10),
});

const PartScaleSchema = z.object({
  x: z.number().min(0.03).max(8),
  y: z.number().min(0.03).max(8),
  z: z.number().min(0.03).max(8),
});

const ColorStringSchema = z
  .string()
  .max(32)
  .transform((val) => resolveColor(val) ?? '#38bdf8');

const PartShapeSchema = z
  .string()
  .transform((s) => (s === 'box' ? 'cube' : s))
  .pipe(
    z.enum([
      'cube',
      'sphere',
      'cylinder',
      'cone',
      'plane',
      'prism',
      'pyramid',
      'torus',
      'octahedron',
      'dodecahedron',
      'capsule',
      'arch',
    ]),
  );

const PrimitiveSchema = z
  .string()
  .transform((s) => (s === 'box' ? 'cube' : s))
  .pipe(
    z.enum([
      'cube',
      'sphere',
      'cylinder',
      'cone',
      'plane',
      'prism',
      'pyramid',
      'torus',
      'octahedron',
      'dodecahedron',
      'capsule',
      'arch',
      'custom',
    ]),
  );

const BlueprintPartSchema = z.object({
  name: z.string().max(48).optional(),
  shape: PartShapeSchema.default('cube'),
  position: z
    .object({
      x: z.number().min(-10).max(10).default(0),
      y: z.number().min(-5).max(12).default(0),
      z: z.number().min(-10).max(10).default(0),
    })
    .default({ x: 0, y: 0, z: 0 }),
  rotation: z
    .object({
      x: z.number().min(-6.3).max(6.3).default(0),
      y: z.number().min(-6.3).max(6.3).default(0),
      z: z.number().min(-6.3).max(6.3).default(0),
    })
    .optional(),
  scale: PartScaleSchema.default({ x: 1, y: 1, z: 1 }),
  color: ColorStringSchema.default('#f4f4f5'),
  metalness: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  emissive: z
    .string()
    .max(32)
    .optional()
    .transform((val) => (val ? resolveColor(val) : undefined)),
  emissiveIntensity: z.number().min(0).max(4).optional(),
  opacity: z.number().min(0.08).max(1).optional(),
});

export const ActionArgumentSchemas: Record<ActionName, z.ZodTypeAny> = {
  create_object: z.object({
    type: PrimitiveSchema.default('cube'),
    name: z.string().max(64).optional(),
    color: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    position: Vec3Schema.optional(),
    scale: z.union([z.number().min(0.15).max(5), PartScaleSchema]).optional(),
    metalness: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
    emissive: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    emissiveIntensity: z.number().min(0).max(3).optional(),
    opacity: z.number().min(0.1).max(1).optional(),
    parts: z.array(BlueprintPartSchema).max(36).optional(),
    from_drawing: z.boolean().optional(),
  }),
  modify_object: z.object({
    target: z.string().max(64).optional(),
    part_target: z.string().max(64).optional(),
    color: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    name: z.string().max(64).optional(),
    type: PrimitiveSchema.optional(),
    metalness: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
    emissive: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    emissiveIntensity: z.number().min(0).max(4).optional(),
    opacity: z.number().min(0.08).max(1).optional(),
    add_parts: z.array(BlueprintPartSchema).max(20).optional(),
    remove_part: z.string().max(64).optional(),
  }),
  animate_object: z.object({
    target: z.string().max(64).optional(),
    preset: z
      .enum(['fly_and_land', 'hover', 'spin', 'orbit', 'bounce', 'pulse', 'keyframes', 'none'])
      .default('fly_and_land'),
    durationSec: z.number().min(0.5).max(30).default(5.0),
    height: z.number().min(0.3).max(12).optional(),
    radius: z.number().min(0.3).max(10).optional(),
    speed: z.number().min(0.1).max(6).optional(),
    axis: z.enum(['x', 'y', 'z']).default('y'),
    loop: z.boolean().default(false),
    keyframes: z
      .array(
        z.object({
          t: z.number().min(0).max(30),
          position: Vec3Schema.optional(),
          rotation: z
            .object({
              x: z.number().min(-12.6).max(12.6),
              y: z.number().min(-12.6).max(12.6),
              z: z.number().min(-12.6).max(12.6),
            })
            .optional(),
          scale: PartScaleSchema.optional(),
        }),
      )
      .max(20)
      .optional(),
  }),
  create_world: z.object({
    name: z.string().max(64).default('Custom World'),
    timeOfDay: z.enum(['void', 'day', 'sunset', 'night', 'cyberpunk']).optional(),
    backgroundColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    fogColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    fogDensity: z.number().min(0).max(0.15).optional(),
    groundColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    gridColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    ambientIntensity: z.number().min(0.05).max(3).optional(),
    sunColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    sunIntensity: z.number().min(0).max(4).optional(),
    stars: z.boolean().optional(),
    skyEnabled: z.boolean().optional(),
    skyTopColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    skyBottomColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    cloudsEnabled: z.boolean().optional(),
    clear_existing: z.boolean().default(true),
    objects: z
      .array(
        z.object({
          type: PrimitiveSchema.default('cube'),
          name: z.string().max(64).default('Structure'),
          color: ColorStringSchema.default('#f4f4f5'),
          position: Vec3Schema.default({ x: 0, y: 0, z: 0 }),
          rotation: z
            .object({
              x: z.number().min(-6.3).max(6.3).default(0),
              y: z.number().min(-6.3).max(6.3).default(0),
              z: z.number().min(-6.3).max(6.3).default(0),
            })
            .optional(),
          scale: z.union([z.number().min(0.15).max(8), PartScaleSchema]).optional(),
          metalness: z.number().min(0).max(1).optional(),
          roughness: z.number().min(0).max(1).optional(),
          emissive: z
            .string()
            .max(32)
            .optional()
            .transform((val) => (val ? resolveColor(val) : undefined)),
          emissiveIntensity: z.number().min(0).max(4).optional(),
          opacity: z.number().min(0.08).max(1).optional(),
          parts: z.array(BlueprintPartSchema).max(28).optional(),
        }),
      )
      .max(24)
      .default([]),
  }),
  modify_world: z.object({
    timeOfDay: z.enum(['void', 'day', 'sunset', 'night', 'cyberpunk']).optional(),
    name: z.string().max(64).optional(),
    backgroundColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    fogColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    fogDensity: z.number().min(0).max(0.15).optional(),
    groundColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    gridColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    ambientIntensity: z.number().min(0.05).max(3).optional(),
    sunColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    sunIntensity: z.number().min(0).max(4).optional(),
    stars: z.boolean().optional(),
    skyEnabled: z.boolean().optional(),
    skyTopColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    skyBottomColor: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    cloudsEnabled: z.boolean().optional(),
  }),
  delete_object: z.object({
    target: z.string().max(64).optional(),
  }),
  select_object: z.object({
    target: z.string().max(64),
  }),
  move_object: z.object({
    target: z.string().max(64).optional(),
    position: Vec3Schema.optional(),
    delta: Vec3Schema.optional(),
    relation: z.enum(['left', 'right', 'up', 'down', 'forward', 'back', 'beside_robot', 'center']).optional(),
  }),
  rotate_object: z.object({
    target: z.string().max(64).optional(),
    axis: z.enum(['x', 'y', 'z']).default('y'),
    degrees: z.number().min(-360).max(360).default(45),
  }),
  scale_object: z.object({
    target: z.string().max(64).optional(),
    factor: z.number().min(0.15).max(5).default(1.5),
    axis: z.enum(['all', 'x', 'y', 'z']).default('all'),
  }),
  duplicate_object: z.object({
    target: z.string().max(64).optional(),
    count: z.number().int().min(1).max(8).default(1),
  }),
  draw_shape: z.object({
    shape: PrimitiveSchema.optional(),
    color: z
      .string()
      .max(32)
      .optional()
      .transform((val) => (val ? resolveColor(val) : undefined)),
    from_air_writing: z.boolean().optional(),
  }),
  create_robot: z.object({
    side: z.enum(['left', 'right', 'center']).default('center'),
  }),
  move_robot: z.object({
    position: Vec3Schema.optional(),
    direction: z.enum(['left', 'right', 'up', 'down', 'forward', 'back', 'home']).optional(),
  }),
  grasp_object: z.object({
    target: z.string().max(64).optional(),
    place_position: Vec3Schema.optional(),
  }),
  release_object: z.object({
    position: Vec3Schema.optional(),
  }),
  switch_environment: z.object({
    environment: z.enum(['paper', 'spatial', 'gaze', 'settings']),
  }),
  change_workspace: z.object({
    mode: z.enum(['gaze', 'gesture', 'fusion']).optional(),
    air_writing: z.boolean().optional(),
    reset: z.boolean().optional(),
  }),
};

export const ALLOWED_ACTIONS = Object.keys(ActionArgumentSchemas) as ActionName[];

export const DESTRUCTIVE_ACTIONS = new Set<ActionName>(['delete_object']);

export function validateVoiceCommand(raw: {
  intent: string;
  arguments?: Record<string, unknown>;
  targetReference?: string | null;
  confidence?: number;
  transcript: string;
  explanation?: string;
  source: VoiceCommand['source'];
}): { valid: true; command: VoiceCommand } | { valid: false; error: string } {
  if (!ALLOWED_ACTIONS.includes(raw.intent as ActionName)) {
    return { valid: false, error: `Unsupported action intent: "${raw.intent}"` };
  }

  const intent = raw.intent as ActionName;
  const schema = ActionArgumentSchemas[intent];
  const parsed = schema.safeParse(raw.arguments ?? {});

  if (!parsed.success) {
    return {
      valid: false,
      error: `Invalid arguments for ${intent}: ${parsed.error.issues.map((i) => i.message).join(', ')}`,
    };
  }

  return {
    valid: true,
    command: {
      intent,
      arguments: parsed.data as Record<string, unknown>,
      targetReference: raw.targetReference ?? null,
      confidence: Math.max(0, Math.min(1, raw.confidence ?? 0.85)),
      transcript: raw.transcript,
      explanation: raw.explanation,
      source: raw.source,
      timestamp: Date.now(),
    },
  };
}

/**
 * Deterministic local natural-language command parser used ONLY when Gemini API key
 * is not configured on the backend or backend is unreachable.
 */
export function parseLocalFallbackCommand(transcript: string): VoiceCommand | null {
  const text = transcript.trim().toLowerCase();
  if (!text) return null;

  const make = (
    intent: ActionName,
    args: Record<string, unknown>,
    targetReference?: string | null,
  ): VoiceCommand | null => {
    const res = validateVoiceCommand({
      intent,
      arguments: args,
      targetReference: targetReference ?? null,
      confidence: 0.82,
      transcript,
      explanation: 'Parsed via local fallback (start FastAPI backend with GEMINI_API_KEY for full Gemini 3D generation)',
      source: 'local-fallback',
    });
    return res.valid ? res.command : null;
  };

  // Transform drawing into 3D object
  if (
    (text.includes('drawing') || text.includes('sketch') || text.includes('handwriting') || text.includes('written')) &&
    (text.includes('3d') || text.includes('transform') || text.includes('convert') || text.includes('object'))
  ) {
    return make('draw_shape', { from_air_writing: true, color: extractColorFromText(text) });
  }

  // Switch environment
  if (text.includes('spatial') || text.includes('3d workspace') || text.includes('studio')) {
    return make('switch_environment', { environment: 'spatial' });
  }
  if (text.includes('gaze') && (text.includes('open') || text.includes('switch') || text.includes('calibrat'))) {
    return make('switch_environment', { environment: 'gaze' });
  }

  // Robot grasp / pick up
  if ((text.includes('pick up') || text.includes('grasp') || text.includes('grab')) && text.includes('robot')) {
    const shape = extractPrimitive(text);
    return make('grasp_object', { target: shape ?? 'selected' }, shape ?? 'selected');
  }
  if (text.includes('release') && text.includes('robot')) {
    return make('release_object', {});
  }

  // Move object beside robot or direction
  if (text.includes('beside the robot') || text.includes('next to the robot') || text.includes('near the robot')) {
    return make('move_object', { relation: 'beside_robot' }, 'this');
  }
  if (text.startsWith('move ') || text.includes('move it') || text.includes('move this') || text.includes('raise ')) {
    const relation = text.includes('left')
      ? 'left'
      : text.includes('right')
        ? 'right'
        : text.includes('up') || text.includes('raise')
          ? 'up'
          : text.includes('down') || text.includes('lower')
            ? 'down'
            : text.includes('forward')
              ? 'forward'
              : text.includes('back')
                ? 'back'
                : 'center';
    return make('move_object', { relation }, extractPrimitive(text) ?? 'this');
  }

  // Duplicate
  if (text.includes('cop') || text.includes('duplicate')) {
    const numMatch = text.match(/\b(\d+|two|three|four|five)\b/);
    const wordMap: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
    const count = numMatch ? (wordMap[numMatch[1]] ?? parseInt(numMatch[1], 10)) : 1;
    return make('duplicate_object', { count: Math.min(8, Math.max(1, count || 1)) }, 'it');
  }

  // Rotate (avoid matching "turn it into night" or "turn it red")
  if (
    text.includes('rotate') ||
    text.includes('spin') ||
    (text.includes('turn') && !text.includes('turn it into') && !text.includes('night') && !text.includes('sunset') && !extractTargetColorFromText(text))
  ) {
    const degMatch = text.match(/(-?\d+)\s*(?:deg|degree|degrees)?/);
    const degrees = degMatch ? parseInt(degMatch[1], 10) : 45;
    const axis = text.includes(' x') ? 'x' : text.includes(' z') ? 'z' : 'y';
    return make('rotate_object', { degrees, axis }, extractPrimitive(text) ?? 'it');
  }

  // Stretch / Scale / Expand / Shrink
  if (
    text.includes('stretch') ||
    text.includes('expand') ||
    text.includes('twice') ||
    text.includes('double') ||
    text.includes('bigger') ||
    text.includes('larger') ||
    text.includes('scale') ||
    text.includes('smaller') ||
    text.includes('shrink') ||
    text.includes('half')
  ) {
    let factor = 1.5;
    if (text.includes('twice') || text.includes('double')) factor = 2.0;
    else if (text.includes('half') || text.includes('smaller') || text.includes('shrink')) factor = 0.5;
    else {
      const num = text.match(/(\d+(?:\.\d+)?)/);
      if (num) factor = parseFloat(num[1]);
    }
    const axis = text.includes('tall') || text.includes('vertical') || text.includes(' y')
      ? 'y'
      : text.includes('wide') || text.includes('horizontal') || text.includes(' x')
        ? 'x'
        : text.includes('deep') || text.includes(' z')
          ? 'z'
          : 'all';
    return make('scale_object', { factor, axis }, extractPrimitive(text) ?? 'it');
  }

  // Animate object ("make it fly", "fly and land", "hover", "bounce", "orbit", "stop animating")
  if (
    text.includes('fly') ||
    text.includes('take off') ||
    text.includes('takeoff') ||
    text.includes('launch') ||
    text.includes('hover') ||
    text.includes('float') ||
    text.includes('bounce') ||
    text.includes('orbit') ||
    text.includes('pulse') ||
    text.includes('stop animat') ||
    text.includes('freeze')
  ) {
    if (text.includes('stop animat') || text.includes('freeze')) {
      return make('animate_object', { preset: 'none' }, extractPrimitive(text) ?? 'it');
    }
    if (text.includes('fly') || text.includes('take off') || text.includes('takeoff') || text.includes('launch')) {
      return make(
        'animate_object',
        { preset: 'fly_and_land', durationSec: 5.5, height: 4.5, loop: text.includes('loop') || text.includes('keep') },
        extractPrimitive(text) ?? 'it',
      );
    }
    if (text.includes('hover') || text.includes('float')) {
      return make('animate_object', { preset: 'hover', durationSec: 3.0, height: 1.2, loop: true }, extractPrimitive(text) ?? 'it');
    }
    if (text.includes('bounce')) {
      return make('animate_object', { preset: 'bounce', durationSec: 1.4, height: 2.2, loop: true }, extractPrimitive(text) ?? 'it');
    }
    if (text.includes('orbit')) {
      return make('animate_object', { preset: 'orbit', durationSec: 6.0, radius: 2.8, loop: true }, extractPrimitive(text) ?? 'it');
    }
    if (text.includes('pulse')) {
      return make('animate_object', { preset: 'pulse', durationSec: 2.0, loop: true }, extractPrimitive(text) ?? 'it');
    }
  }

  // World atmosphere / sky / time of day ("add sky", "add clouds", "turn it into night", "make it sunset")
  if (
    text.includes('sky') ||
    text.includes('cloud') ||
    text.includes('night') ||
    text.includes('sunset') ||
    text.includes('daylight') ||
    text.includes('sunrise') ||
    text.includes('starry')
  ) {
    const timeOfDay = text.includes('night') || text.includes('starry')
      ? 'night'
      : text.includes('sunset') || text.includes('sunrise')
        ? 'sunset'
        : 'day';
    return make('modify_world', {
      timeOfDay,
      skyEnabled: true,
      cloudsEnabled: text.includes('cloud') || (text.includes('sky') && timeOfDay !== 'night'),
      stars: timeOfDay === 'night' || timeOfDay === 'sunset',
    });
  }

  // Modify existing object's color / material / shape in-place (MUST come BEFORE create_object!)
  const isModifyIntent =
    text.includes('change ') ||
    text.includes('recolor') ||
    text.includes('paint ') ||
    text.includes('color it') ||
    text.includes('turn it') ||
    text.includes('turn the ') ||
    text.includes('make it ') ||
    text.includes('make the ') ||
    text.includes('set color') ||
    text.includes('from ');

  const targetColor = extractTargetColorFromText(text);
  const wantsGlow = text.includes('glow') || text.includes('neon');
  const wantsMetallic = text.includes('metal') || text.includes('chrome') || text.includes('silver') || text.includes('gold');
  const wantsGlass = text.includes('glass') || text.includes('transparent') || text.includes('hologram');

  if (isModifyIntent && (targetColor || wantsGlow || wantsMetallic || wantsGlass)) {
    const shapeRef = extractPrimitive(text);
    return make(
      'modify_object',
      {
        target: shapeRef ?? 'selected',
        color: targetColor,
        metalness: wantsMetallic ? 0.9 : undefined,
        roughness: wantsMetallic ? 0.15 : wantsGlass ? 0.1 : undefined,
        emissive: wantsGlow ? targetColor ?? '#ffffff' : undefined,
        emissiveIntensity: wantsGlow ? 0.85 : undefined,
        opacity: wantsGlass ? 0.45 : undefined,
      },
      shapeRef ?? 'selected',
    );
  }

  // Delete
  if (text.includes('delete') || text.includes('remove')) {
    return make('delete_object', { target: extractPrimitive(text) ?? 'selected' }, extractPrimitive(text) ?? 'selected');
  }

  // Create / conjure primitive (even short phrases like "red cube" or "golden sphere")
  const detectedShape = extractPrimitive(text);
  const detectedColor = extractColorFromText(text);
  if (
    text.includes('create') ||
    text.includes('add') ||
    text.includes('make') ||
    text.includes('spawn') ||
    text.includes('draw') ||
    text.includes('build') ||
    text.includes('generate') ||
    detectedShape !== null
  ) {
    const shape = detectedShape ?? 'cube';
    const colorName = extractColorWord(text);
    const niceName = colorName
      ? `${capitalize(colorName)} ${capitalize(shape)}`
      : capitalize(shape);
    const scale = text.includes('giant') || text.includes('huge')
      ? 2.0
      : text.includes('big') || text.includes('large')
        ? 1.5
        : text.includes('small') || text.includes('tiny')
          ? 0.5
          : 1.0;
    const isGlowing = text.includes('glow') || text.includes('neon');
    const isMetallic = text.includes('metal') || text.includes('gold') || text.includes('silver') || text.includes('chrome');

    return make('create_object', {
      type: shape,
      name: niceName,
      color: detectedColor,
      scale,
      metalness: isMetallic ? 0.85 : 0.25,
      roughness: isMetallic ? 0.18 : 0.35,
      emissive: isGlowing ? detectedColor : undefined,
      emissiveIntensity: isGlowing ? 0.8 : 0,
    });
  }

  // Select
  if (text.includes('select') || text.includes('focus')) {
    const shape = extractPrimitive(text) ?? 'cube';
    return make('select_object', { target: shape }, shape);
  }

  return null;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function extractColorWord(text: string): string | null {
  for (const name of Object.keys(NAMED_COLORS)) {
    const regex = new RegExp(`\\b${name}\\b`, 'i');
    if (regex.test(text)) return name;
  }
  return null;
}

function extractColorFromText(text: string): string | undefined {
  const hexMatch = text.match(/#[0-9a-f]{6}\b/i);
  if (hexMatch) return hexMatch[0];
  const word = extractColorWord(text);
  return word ? NAMED_COLORS[word] : undefined;
}

/**
 * Extracts the DESTINATION color for modification phrases like
 * "change cube color from green to blue" -> prefers color after "to" (or last color mentioned).
 */
function extractTargetColorFromText(text: string): string | undefined {
  const toMatch = text.match(/\bto\s+([a-z]+|#[0-9a-f]{6})\b/i);
  if (toMatch) {
    const resolved = resolveColor(toMatch[1]);
    if (resolved) return resolved;
  }
  // Otherwise pick the LAST color word mentioned in the sentence
  let lastIdx = -1;
  let lastHex: string | undefined;
  for (const [name, hex] of Object.entries(NAMED_COLORS)) {
    const regex = new RegExp(`\\b${name}\\b`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      if (m.index > lastIdx) {
        lastIdx = m.index;
        lastHex = hex;
      }
    }
  }
  return lastHex ?? extractColorFromText(text);
}

function extractPrimitive(text: string): PrimitiveType | null {
  if (text.includes('cube') || text.includes('box') || text.includes('square')) return 'cube';
  if (text.includes('sphere') || text.includes('ball') || text.includes('orb') || text.includes('circle')) return 'sphere';
  if (text.includes('cylinder') || text.includes('pillar') || text.includes('tube')) return 'cylinder';
  if (text.includes('cone')) return 'cone';
  if (text.includes('torus') || text.includes('ring') || text.includes('donut') || text.includes('doughnut')) return 'torus';
  if (text.includes('octahedron') || text.includes('diamond') || text.includes('crystal')) return 'octahedron';
  if (text.includes('capsule') || text.includes('pill')) return 'capsule';
  if (text.includes('plane') || text.includes('floor') || text.includes('flat')) return 'plane';
  if (text.includes('prism') || text.includes('triangle') || text.includes('pyramid')) return 'prism';
  return null;
}
