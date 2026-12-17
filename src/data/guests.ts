// Arena Guests of Honor: voted on before the shop phases of rounds 2 and 8, each changes the
// rules for the whole lobby. Riot doesn't publish this as data, so it's kept by hand.
// Source: lolarena.pro Arena guide (verified on patch 26.14), checked Dec 2026.
// `champ` is the Data Dragon id for the portrait (null for non-champions like Atakhan).

export interface Guest {
  name: string;
  champ: string | null;
  title: string;
  effect: string;
  augments?: number[]; // augment ids this guest adds to the game
  note?: string;
}

export const GUESTS: Guest[] = [
  { name: 'Annie', champ: 'Annie', title: 'Wall of Fire', effect: 'The ring of fire is replaced by a wall of fire.' },
  {
    name: 'Atakhan', champ: null, title: 'Absolute Carnage',
    effect: 'Rewards every 3 kills: a Silver Stat Anvil, then a Prismatic Stat Anvil, an Augment Level, 1,500 gold, and at 15 kills a damage boost (or penalty). Killing someone on a killstreak counts double.',
  },
  { name: 'Evelynn', champ: 'Evelynn', title: 'Just a Fling', effect: 'Augment rounds give one extra augment, and every team’s health is set to 75.' },
  {
    name: 'Fiddlesticks', champ: 'Fiddlesticks', title: 'A Harmless Scarecrow',
    effect: 'Augment cards can carry hidden bonuses or curses, and rerolls on the next offer can go up or down.',
    note: 'The reroll counter on each card is the only reliable count.',
  },
  { name: 'Garen', champ: 'Garen', title: 'Perseverance', effect: 'Teams below 50 health gain 20 health.' },
  {
    name: 'Hwei', champ: 'Hwei', title: 'Blank Canvas',
    effect: 'Augments come color-marked, and picking one also grants stats: red gives Adaptive Force, blue gives Move Speed, green gives Health.',
  },
  {
    name: 'Jarvan IV', champ: 'JarvanIV', title: 'Heavy is the Crown',
    effect: 'The lowest-health team gets a crown, and its carrier becomes King: 15% damage reduction and 15% more damage. Kill the King to take the crown.',
  },
  { name: 'Katarina', champ: 'Katarina', title: 'Dance of Voracity', effect: 'Augment tier-ups are offered alongside new augments.' },
  {
    name: 'Kayle', champ: 'Kayle', title: 'Divine Ascent',
    effect: 'Each team gets a shield against its next health loss. The longer it survives before breaking, the bigger the payout: 2 rounds gives 1,000 gold, 6 rounds a Gold Anvil, 10 rounds two random Augment Levels.',
  },
  {
    name: 'Kindred', champ: 'Kindred', title: 'Death and Rebirth',
    effect: 'Choose Wolf’s Frenzy (lose a revive, +15% health, execute enemies below 10%) or Lamb’s Respite (an extra revive, and revives take half as long).',
    augments: [358, 359],
  },
  {
    name: 'Locke', champ: 'Locke', title: 'Fractured',
    effect: 'One augment in each offer is a tier higher but Fractured: it breaks into a Stat Anvil after 2 lost rounds, and winning 3 rounds with it makes it permanent.',
  },
  { name: 'Lux', champ: 'Lux', title: 'Light of Demacia', effect: 'A combat shield that refreshes after 5 seconds out of combat. It scales with level and with rounds lost.' },
  { name: 'Morgana', champ: 'Morgana', title: 'Tormented Shadow', effect: 'When you die you leave a shadow that deals magic damage to enemies standing in it.' },
  { name: 'Nilah', champ: 'Nilah', title: 'Joyful Delight', effect: 'Legendary Item Anvils cost 500 less, and you get bonus rerolls while on a hot streak.' },
  { name: 'Nocturne', champ: 'Nocturne', title: 'Darkness', effect: 'Three zones of darkness block vision from outside them. Since patch 26.13 you can also walk through walls inside them.' },
  {
    name: 'Ornn', champ: 'Ornn', title: 'The Forge God',
    effect: 'A rotating Prismatic item shop opens every two rounds, with Prismatic items from 2,750 gold. Each one bought raises the price by 500 for the rest of the game.',
    note: 'The only Guest that lets you buy Prismatic items directly.',
  },
  { name: 'Poppy', champ: 'Poppy', title: 'Rightful Wielder', effect: 'Everyone gets a Prismatic Item Anvil, but Prismatic Item Anvils can no longer be bought.' },
  { name: 'Shaco', champ: 'Shaco', title: 'Absolute Chaos', effect: 'Offered augments can be any rarity.' },
  { name: 'Swain', champ: 'Swain', title: 'Demonic Ascension', effect: 'Once half the lobby is eliminated, the remaining teams each gain a Prismatic Stat Anvil.' },
  {
    name: 'Tahm Kench', champ: 'TahmKench', title: 'Dark Bargain',
    effect: 'Every few rounds, everyone is offered the same deal for Wealth, Power or Risk, paid in max health: Abstain (refund 10% of health already paid), Craving (pay 10%) or Compulsion (pay 15%). Wealth pays gold (500 / 1,500 / 2,500), Power pays a Silver / Gold / Prismatic Stat Anvil, and Risk pays a Silver / Gold / Prismatic augment.',
    augments: [365, 368, 371, 366, 369, 372, 367, 370, 373],
  },
  { name: 'Taric', champ: 'Taric', title: 'Dauntless Vanguard', effect: 'Stars fall now and then. Stand where one lands for 2.5 seconds of invulnerability.' },
  {
    name: 'Vayne', champ: 'Vayne', title: 'Tools of the Hunt',
    effect: 'Adds a set of “tool” augments to the offers, each based on an item effect.',
    augments: [348, 347, 349, 350, 351, 354, 392],
  },
  {
    name: 'Yone', champ: 'Yone', title: 'Inner Demon',
    effect: 'The lobby votes to ally with the Demons or the Demon Hunters. Allied with Demons, you gain an Augment Level when a Hunter team is eliminated. Allied with Demon Hunters, you gain 500 gold when you beat a Demon team.',
    augments: [361, 362],
  },
];
