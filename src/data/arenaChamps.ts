// Champions whose kits work differently in Arena. Riot doesn't publish this as data;
// kept by hand from the League wiki's Arena page (last fully updated late 2024), so exact
// numbers may have been rebalanced since.

export interface ChampPerk { champ: string; name: string; text: string }
export interface PerkGroup { title: string; hint: string; perks: ChampPerk[] }

export const ARENA_PERKS: PerkGroup[] = [
  {
    title: 'Team economy',
    hint: 'Champions that bring extra gold or cheaper anvils to their team',
    perks: [
      { champ: 'Ornn', name: 'Living Forge', text: 'Instead of upgrading items, gives his whole team a permanent Anvil discount: 100 gold off Stat Bonus Anvils and 250 off Prismatic Anvils.' },
      { champ: 'Pyke', name: 'Death from Below', text: 'Executing an enemy champion gives “Your Cut” (350 gold) to the ally who didn’t get the kill.' },
      { champ: 'TwistedFate', name: 'Loaded Dice', text: 'Turns 2% to 8% of his damage to enemy champions into gold (rolled at random, weighted toward 8%).' },
      { champ: 'Akshan', name: 'Going Rogue', text: 'Scoundrel takedown gold (200) is shared with his ally, and when he revives his ally they come back on the battlefield instead of at spawn.' },
      { champ: 'Gangplank', name: 'Parrrley', text: 'Parrrley earns gold and Silver Serpents from damage to champions.' },
    ],
  },
  {
    title: 'Stacks every round',
    hint: 'Champions that normally stack from minions or monsters get stacks each round instead',
    perks: [
      { champ: 'AurelionSol', name: 'Cosmic Creator', text: '+40 Stardust each round.' },
      { champ: 'Belveth', name: 'Death in Lavender', text: '+12 Lavender stacks each round.' },
      { champ: 'Chogath', name: 'Feast', text: '+1 Feast stack each round.' },
      { champ: 'Draven', name: 'League of Draven', text: '+50 Adoration each round.' },
      { champ: 'Garen', name: 'Courage', text: '+18.75 Courage stacks each round.' },
      { champ: 'Kayn', name: 'The Darkin Scythe', text: '+30 transformation orbs each round.' },
      { champ: 'Kindred', name: 'Mark of the Kindred', text: '+1 Mark stack each round.' },
      { champ: 'Nasus', name: 'Siphoning Strike', text: '+50 Siphoning Strike stacks each round.' },
      { champ: 'Senna', name: 'Absolution', text: '+7.5 Mist stacks each round.' },
      { champ: 'Shyvana', name: 'Dragon’s Descent', text: '+5 bonus Armor and Magic Resist each round.' },
      { champ: 'Sion', name: 'Soul Furnace', text: 'Gains 1,200 bonus Health spread over the first 8 rounds.' },
      { champ: 'Sona', name: 'Accelerando', text: '+12.5 Accelerando stacks each round.' },
      { champ: 'Swain', name: 'Ravenous Flock', text: '+5 Soul Fragments each round.' },
      { champ: 'Syndra', name: 'Transcendent', text: '+10 Splinters of Wrath each round.' },
      { champ: 'Thresh', name: 'Damnation', text: '+11.25 Souls each round.' },
    ],
  },
  {
    title: 'Other kit changes',
    hint: 'Abilities tuned for the Arena map',
    perks: [
      { champ: 'Bard', name: 'Traveler’s Call', text: 'Chimes spawn more often during combat. Caretaker’s Shrine charges in 8 seconds and heals twice as much.' },
      { champ: 'Azir', name: 'Bonus Health', text: 'Gets bonus Health by level in Arena.' },
      { champ: 'Gnar', name: 'Bonus Health', text: 'Gets bonus Health by level in Arena.' },
      { champ: 'Karthus', name: 'Bonus Health', text: 'Gets bonus Health by level in Arena.' },
      { champ: 'Neeko', name: 'Bonus Health', text: 'Gets bonus Health by level in Arena.' },
      { champ: 'Shen', name: 'Bonus Health', text: 'Gets bonus Health by level in Arena.' },
    ],
  },
];
