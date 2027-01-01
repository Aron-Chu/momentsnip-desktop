import { fxSpec, TRANSITION_ROWS, type TransitionKind } from './fx/catalog';
import { SOUND_ROWS, type SfxKind } from './fx/sounds';
import type { EditorEffect, EffectType } from './model';

export const EFFECT_LABELS: Record<EffectType, string> = {
  zoom_punch: 'Zoom punch',
  freeze_frame: 'Freeze frame',
  shake: 'Camera shake',
  flash: 'Flash',
  callout: 'Callout',
  fx: 'Effect',
};

/** What to call one effect: its own words if it has any, else its name. */
export const effectName = (eff: Pick<EditorEffect, 'type' | 'fx' | 'label'>): string =>
  (eff.type === 'callout' && eff.label) || (eff.type === 'fx' && fxSpec(eff.fx)?.name) || EFFECT_LABELS[eff.type];

export const SFX_LABELS = Object.fromEntries(SOUND_ROWS.map(([id, label]) => [id, label])) as Record<SfxKind, string>;

export const TRANSITIONS: ReadonlyArray<{ id: TransitionKind; label: string }> = TRANSITION_ROWS.map(([id, label]) => ({ id, label }));
