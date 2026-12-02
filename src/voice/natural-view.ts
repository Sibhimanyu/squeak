// What the daemon says of the realistic voice (05.12): the view the apps read, the key the prompt caches are filed
// under, and the voice's name as a sentence says it. Pure reads of the settings store and the install folder.
import { availableVoices, naturalInstalled, naturalPaths, NaturalSettingsStore } from "./natural-voice.js";
import { ENGINE_IDS, VOICE_ENGINES, type EngineId } from "./voice-engines.js";
import { readinessVoiceLabel } from "./voice-readiness.js";

/**
 * The realistic voice in `voiceView`: `installed`, `enabled`, `voice` and `voices` are the current engine's (what a
 * client that knows only Kokoro reads), `engines` lists every engine with its own voices and pick.
 */
export function naturalView(naturalSettings: NaturalSettingsStore, supportDir: string) {
  const { enabled, engine, emotion, speed, voice } = naturalSettings.settings;
  const installed = (id: EngineId) => naturalInstalled(naturalPaths(supportDir, id));
  // A cloning engine lists only the voices whose reference clip exists; its pick shows what it speaks now.
  const offered = (id: EngineId) => availableVoices(naturalPaths(supportDir, id), id);
  return {
    installed: installed(engine),
    enabled,
    voice,
    voices: offered(engine),
    engine,
    emotion,
    speed,
    engines: ENGINE_IDS.map((id) => {
      const spec = VOICE_ENGINES[id];
      return {
        id,
        label: spec.label,
        summary: spec.summary,
        size: spec.size,
        installed: installed(id),
        emotion: spec.emotion,
        voices: offered(id),
        voice: naturalSettings.spoken(id),
        licence: spec.licence,
      };
    }),
  };
}

export function naturalVoiceKey(naturalSettings: NaturalSettingsStore): string {
  const { engine, voice, emotion, speed } = naturalSettings.settings;
  // Speed 1 keeps the key it always had, so nothing already recorded is thrown away.
  const pace = speed === 1 ? "" : `:x${speed}`;
  return `${engine}:${voice}:${VOICE_ENGINES[engine].emotion ? emotion : "none"}${pace}`;
}

/** The current voice's name as a sentence says it ("Sohee"). */
export function naturalVoiceLabel(naturalSettings: NaturalSettingsStore): string {
  const { engine, voice } = naturalSettings.settings;
  const found = VOICE_ENGINES[engine].voices.find((item) => item.id === voice);
  return readinessVoiceLabel(found?.label ?? voice);
}
