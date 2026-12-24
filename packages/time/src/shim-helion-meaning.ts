// shim-helion-meaning.ts - TEMPORARY SHIM: what the Helions' names mean, and the name their circle closes on.
//
// THIS FILE IS A SHIM. The names are the core's (frc_format_helion_name, SPEC 15.7, Adam .. Jesus). Not yet in the core:
//   what a name means in Hebrew ("gift" for Jesse, 34). Requested: frc_format_helion_meaning(number, buf, size).
//   the name the circle of names closes on, shown in place of the last (77, Jesus): "YHWH", "he who is" (the owner's
//   choice, 2026-12-04). Requested: frc_format_helion_closing(buf, size), frc_format_helion_closing_meaning(buf, size).
// When they exist, delete this file and call them.
//
// The list is copied letter for letter from the web repository's app/model/shim-helion-meaning.js, which has it from the
// iOS app's ShimCoreGaps.helionMeanings (the e-paper clock's fui_shim.c has the same): keep them equal. The usual glosses
// of the names of Luke 3.23-38; a few (Admin, Arphaxad, Menna, Melea, Maath, Esli) are of uncertain origin and carry the
// traditional gloss. No Earth unit in any of them, so pure mode may show them.

/** The meanings, in the order of the core's names (Adam .. Jesus), lower case (shown in engraved caps). */
const MEANINGS: readonly string[] = Object.freeze([
  'man, of the ground', 'appointed', 'mortal man', 'possession', 'praise of God', // Adam .. Mahalaleel
  'descent', 'dedicated', 'man of the spear', 'powerful', 'rest', // Jared .. Noah
  'name, renown', 'healer', 'possession', 'sprout', 'from beyond', // Shem .. Eber
  'division', 'friend', 'branch', 'breathing hard', 'wanderer', // Peleg .. Terah
  'father of many', 'he laughs', 'he holds the heel', 'praise', 'breach', // Abraham .. Perez
  'enclosed', 'exalted', 'red', 'my kinsman is noble', 'enchanter', // Hezron .. Nahshon
  'garment', 'in him is strength', 'servant', 'gift', 'beloved', // Sala .. David
  'he gave', 'gift of YHWH', 'numbered', 'fullness', 'God raises up', // Nathan .. Eliakim
  'YHWH is gracious', 'he will add', 'praise', 'he has heard', 'joined', // Jonam .. Levi I
  'gift', 'YHWH is exalted', 'my God is help', 'YHWH is salvation', 'watchful', // Matthat I .. Er
  'God of measure', 'diviner', 'my witness', 'my king', 'my lamp', // Elmadam .. Neri
  'I asked of God', 'seed of Babylon', 'head, prince', 'YHWH has been gracious', 'praised', // Shealtiel .. Joda
  'he will add', 'heard', 'gift of YHWH', 'small', 'brightness', // Josech .. Naggai
  'reserved by YHWH', 'comfort', 'carried', 'gift of YHWH', 'he will add', // Esli .. Joseph II
  'he answers', 'my king', 'joined', 'gift', 'ascent', // Jannai .. Heli
  'he will add', 'YHWH saves', // Joseph III, Jesus
]);

/** The name shown in place of the last of the core's names, and what it means. */
export const CLOSING_NAME = 'YHWH';
export const CLOSING_MEANING = 'he who is';

/** How many Helions have a name: the names of one Nuclide. */
export const HELION_NAMES = MEANINGS.length;

/** What the name of Helion `number` (1..77) means; null outside the list. */
export function helionMeaning(number: number): string | null {
  return Number.isInteger(number) && number >= 1 && number <= MEANINGS.length ? MEANINGS[number - 1]! : null;
}
