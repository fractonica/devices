// Temporary glosses shared with the web and mobile clocks. The names come
// from frc_format_helion_name for the full sequence from Adam to YHWH.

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
  'he will add', 'he who is', // Joseph III, YHWH
]);

/** What the name of Helion `number` (1..77) means; null outside the list. */
export function helionMeaning(number: number): string | null {
  return Number.isInteger(number) && number >= 1 && number <= MEANINGS.length ? MEANINGS[number - 1]! : null;
}
