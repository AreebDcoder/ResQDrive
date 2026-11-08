export const CRASH_RELEVANT_CLASS_NAMES = [
  'Crash',
  'Crunch',
  'Bang',
  'Slam',
  'Thump',
  'Glass',
  'Shatter',
  'Skidding',
  'Tire squeal',
  'Squeal',
  'Clatter',
  'Explosion',
  'Boom',
  'Vehicle',
] as const;

export type CrashRelevantClassName = (typeof CRASH_RELEVANT_CLASS_NAMES)[number];

// Resolved index mapping from YAMNet audioset class map (521 classes):
// Core vehicle crash classes - metal crumple/crunch, collision bangs, slams, tires skidding, glass shatter:
// 463: Smash, crash | 493: Crunch | 460: Bang | 352: Slam | 454: Thump, thud
// 435: Glass | 437: Shatter | 306: Skidding | 307: Tire squeal | 479: Squeal | 483: Clatter
export const CORE_VEHICLE_CRASH_INDICES: number[] = [
  463, // Smash, crash
  493, // Crunch (metal crunching/crumpling)
  460, // Bang (metallic impact bang)
  352, // Slam (vehicle collision body slam)
  454, // Thump, thud (sub-frequency vehicle impact thud)
  435, // Glass (breaking glass)
  437, // Shatter (windshield shattering)
  306, // Skidding (tires skidding on pavement)
  307, // Tire squeal
  479, // Squeal (screeching tires/brakes)
  483, // Clatter (debris/parts clattering)
];

// Vehicle acoustic context (automobile/engine/road presence)
export const VEHICLE_CLASS_INDEX = 294; // Vehicle
export const VEHICLE_CLASS_INDICES: number[] = [
  294, // Vehicle
  300, // Motor vehicle (road)
  301, // Car
  308, // Car passing by
  320, // Motorcycle
  321, // Traffic noise, roadway noise
];

// Secondary burst classes
export const SECONDARY_BURST_INDICES: number[] = [420, 430]; // Explosion, Boom

export const CRASH_CLASS_INDICES: number[] = [
  ...CORE_VEHICLE_CRASH_INDICES,
  ...SECONDARY_BURST_INDICES,
  ...VEHICLE_CLASS_INDICES,
];

// Human speech, vocalizations, breathing, coughing (Audioset classes 0-45)
export const SPEECH_AND_VOCAL_CLASS_INDICES: number[] = [
  0,  // Speech
  1,  // Child speech, kid speaking
  2,  // Conversation
  3,  // Narration, monologue
  4,  // Babbling
  5,  // Speech synthesizer
  6,  // Shout
  7,  // Bellow
  8,  // Whoop
  9,  // Yell
  10, // Children shouting
  11, // Screaming
  12, // Whispering
  13, // Laughter
  14, // Baby laughter
  15, // Giggle
  16, // Snicker
  17, // Belly laugh
  18, // Chuckle, chortle
  19, // Crying, sobbing
  20, // Baby cry
  21, // Whimper
  22, // Wail, moan
  23, // Sigh
  24, // Singing
  31, // Rapping
  32, // Humming
  33, // Groan
  34, // Grunt
  35, // Whistling
  36, // Breathing
  37, // Wheeze
  38, // Snoring
  39, // Gasp
  40, // Pant
  41, // Snort
  42, // Cough
  43, // Throat clearing
  44, // Sneeze
  45, // Sniff
];

export const CLASS_INDEX_TO_NAME: Record<number, CrashRelevantClassName> = {
  463: 'Crash',
  493: 'Crunch',
  460: 'Bang',
  352: 'Slam',
  454: 'Thump',
  435: 'Glass',
  437: 'Shatter',
  306: 'Skidding',
  307: 'Tire squeal',
  479: 'Squeal',
  483: 'Clatter',
  420: 'Explosion',
  430: 'Boom',
  294: 'Vehicle',
  300: 'Vehicle',
  301: 'Vehicle',
  308: 'Vehicle',
  320: 'Vehicle',
  321: 'Vehicle',
};

export const CRASH_CONFIDENCE_THRESHOLD = 0.40;
export const ROLLING_WINDOW_SECONDS = 2;
export const SAMPLE_RATE_HZ = 16000;
