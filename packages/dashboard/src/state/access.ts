// What a person's device lends can be switched off there, or be in its own use (the property `access` of fr.camera,
// fr.audio_in, fr.sensor, fr.led and fr.haptic; design phone-p1 D13, D16). A board's instruments never say one.

/** Why an instrument may not be used now, in words, or null when it may. `access` is the mirror's: its name or its number. */
export function heldBack(access: unknown): string | null {
  return access === 'off' || access === 1 ? 'off on the device' : access === 'taken' || access === 2 ? 'in use on the device' : null;
}
