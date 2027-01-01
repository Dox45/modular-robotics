import { describe, expect, it } from 'vitest';
import { parseLocalFallbackCommand, validateVoiceCommand } from './actionSchemas';

describe('IntentOS Action Schemas & Validation', () => {
  it('rejects disallowed or arbitrary code intents', () => {
    const res = validateVoiceCommand({
      intent: 'eval_javascript',
      arguments: { code: 'alert(1)' },
      transcript: 'run javascript',
      source: 'gemini-api',
    });
    expect(res.valid).toBe(false);
  });

  it('rejects out-of-range arguments', () => {
    const res = validateVoiceCommand({
      intent: 'scale_object',
      arguments: { factor: 999 },
      transcript: 'make it 999x larger',
      source: 'gemini-api',
    });
    expect(res.valid).toBe(false);
  });

  it('honors exact colors like "red cube" and validates multi-part Gemini blueprints', () => {
    const redCube = parseLocalFallbackCommand('red cube');
    expect(redCube?.intent).toBe('create_object');
    expect(redCube?.arguments.type).toBe('cube');
    expect(redCube?.arguments.color).toBe('#ef4444');

    const namedColorFromGemini = validateVoiceCommand({
      intent: 'create_object',
      arguments: { type: 'cube', name: 'Red Cube', color: 'red' },
      transcript: 'red cube',
      source: 'gemini-api',
    });
    expect(namedColorFromGemini.valid).toBe(true);
    if (namedColorFromGemini.valid) {
      expect(namedColorFromGemini.command.arguments.color).toBe('#ef4444');
    }

    const blueprint = validateVoiceCommand({
      intent: 'create_object',
      arguments: {
        type: 'custom',
        name: 'Crimson Rocket',
        color: '#ef4444',
        parts: [
          { shape: 'cylinder', position: { x: 0, y: 0, z: 0 }, scale: { x: 0.6, y: 1.4, z: 0.6 }, color: '#f8fafc' },
          { shape: 'cone', position: { x: 0, y: 1.1, z: 0 }, scale: { x: 0.65, y: 0.8, z: 0.65 }, color: 'red' },
        ],
      },
      transcript: 'build a red rocket',
      source: 'gemini-api',
    });
    expect(blueprint.valid).toBe(true);
  });

  it('modifies existing cube color from green to blue without creating a new cube', () => {
    const cmd = parseLocalFallbackCommand('change cube color from green to blue');
    expect(cmd?.intent).toBe('modify_object');
    expect(cmd?.arguments.color).toBe('#3b82f6');
    expect(cmd?.targetReference).toBe('cube');

    const world = validateVoiceCommand({
      intent: 'create_world',
      arguments: {
        name: 'Lunar Base',
        backgroundColor: '#050505',
        objects: [
          { type: 'sphere', name: 'Habitat Dome', color: 'white', position: { x: 0, y: 0.8, z: 0 } },
        ],
      },
      transcript: 'create a lunar base',
      source: 'gemini-api',
    });
    expect(world.valid).toBe(true);

    // Part-level conversational editing ("make the roof gold", "add glowing windows")
    const partEdit = validateVoiceCommand({
      intent: 'modify_object',
      arguments: { part_target: 'roof', color: 'gold', metalness: 0.9, roughness: 0.18 },
      transcript: 'make the roof gold',
      source: 'gemini-api',
    });
    expect(partEdit.valid).toBe(true);

    const addWindows = validateVoiceCommand({
      intent: 'modify_object',
      arguments: {
        add_parts: [
          {
            name: 'window_front',
            shape: 'cube',
            position: { x: 0, y: 1.0, z: 0.52 },
            scale: { x: 0.35, y: 0.45, z: 0.05 },
            color: '#fde047',
            emissive: '#fde047',
            emissiveIntensity: 1.8,
          },
        ],
      },
      transcript: 'add glowing windows',
      source: 'gemini-api',
    });
    expect(addWindows.valid).toBe(true);

    const nightCmd = parseLocalFallbackCommand('turn it into night');
    expect(nightCmd?.intent).toBe('modify_world');
    expect(nightCmd?.arguments.timeOfDay).toBe('night');
    expect(nightCmd?.arguments.stars).toBe(true);

    const flyCmd = parseLocalFallbackCommand('make it fly');
    expect(flyCmd?.intent).toBe('animate_object');
    expect(flyCmd?.arguments.preset).toBe('fly_and_land');

    const skyCmd = parseLocalFallbackCommand('add sky');
    expect(skyCmd?.intent).toBe('modify_world');
    expect(skyCmd?.arguments.skyEnabled).toBe(true);
    expect(skyCmd?.arguments.cloudsEnabled).toBe(true);
  });

  it('parses all core demonstration voice commands cleanly', () => {
    expect(parseLocalFallbackCommand('Create a cube')?.intent).toBe('create_object');
    expect(parseLocalFallbackCommand('Make the cube twice as large')?.arguments.factor).toBe(2);
    expect(parseLocalFallbackCommand('Rotate this object 45 degrees')?.arguments.degrees).toBe(45);
    expect(parseLocalFallbackCommand('Create three copies')?.arguments.count).toBe(3);
    expect(parseLocalFallbackCommand('Transform this drawing into a 3D object')?.intent).toBe('draw_shape');
    expect(parseLocalFallbackCommand('Make the robot pick up the cube')?.intent).toBe('grasp_object');
    expect(parseLocalFallbackCommand('Move this one beside the robot')?.arguments.relation).toBe('beside_robot');
  });
});

