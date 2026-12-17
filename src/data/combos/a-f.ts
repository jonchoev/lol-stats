// Skill combos, A-F. [name, sequence, tip]. Sequence: steps separated by " > ";
// "+" joins inputs pressed together or buffered. Tokens: P Q W E R AA Flash Ignite.
export default {
  Aatrox: [
    ['Sweet-spot chain', 'Q > E > Q > E > Q', 'Use E during each Q cast to adjust the blade so the sweet spot (edge) hits. Save one E charge for the last Q.'],
    ['Q3 knock-up into W', 'Q > Q > W > Q', 'Cast W just before Q3 so the chain pulls them back into the knock-up zone.'],
    ['All-in', 'R > Q > E > Q > E > Q > W', 'R first for movement speed and healing, then chain Qs; E resets your position for every sweet spot.'],
  ],
  Ahri: [
    ['Charm lock', 'E > Q > W', 'Land Charm first; Q is guaranteed to hit on the way out and back.'],
    ['Flash charm', 'E + Flash', 'Cast E and Flash during the cast animation to change Charm\'s starting point by surprise.'],
    ['Full burst', 'E > Q > W > R > R > R', 'Use R dashes to stay in W range and finish with the Q return.'],
  ],
  Akali: [
    ['Short trade', 'Q > AA > W', 'Q then auto with the passive ring proc; W (Twilight Shroud) to restore energy and go invisible.'],
    ['Shuriken engage', 'E > E > Q > AA > R', 'Recast E dashes to the marked target. Q immediately to proc the passive ring.'],
    ['Execute', 'R > E > E > Q > AA > R', 'First R to engage and pass through, second R (execute) when they drop low.'],
  ],
  Akshan: [
    ['Passive proc', 'AA > Q > AA', 'Three hits proc Dirty Fighting; Q in the middle refreshes your movement for the third hit.'],
    ['Swing out', 'E > E > E', 'Hook a wall, swing, then recast to fire and drop off toward the target.'],
    ['Comrade revenge', 'R > E > E > AA', 'Channel R while safe, then swing in and finish with autos.'],
  ],
  Alistar: [
    ['W-Q (headbutt pulverize)', 'W > Q', 'Press Q during the W dash so the knock-up lands as you arrive; they fly into the air instead of away.'],
    ['Flash pulverize', 'Flash > Q', 'Flash on top of them and Q before they react.'],
    ['Insec push', 'Flash > W', 'Flash behind the target and W to push them into your team.'],
  ],
  Ambessa: [
    ['Dash weave', 'Q > AA > Q > AA', 'Every ability gives a short dash and an empowered auto (Drakehound\'s Step); weave autos between casts.'],
    ['Public Execution', 'R > Q > E', 'R blinks to the farthest enemy in the line and slams them; follow with Q and E while they are stuck.'],
  ],
  Amumu: [
    ['Bandage stun', 'Q > W + E > AA', 'Q engage, turn on W and E right away while they are stunned.'],
    ['Flash ult', 'Q > R', 'Land Q, then R while dashing; Flash > R for surprise wombo combos.'],
  ],
  Anivia: [
    ['Double stun', 'Q > Q > E', 'Detonate Q in the target for the stun, then E for double damage on chilled targets.'],
    ['Wall trap', 'Q > W', 'Place W behind the target so they cannot dodge the returning Flash Frost.'],
    ['Zone burst', 'R > Q > Q > E', 'R chills everything inside; E deals double damage to chilled targets.'],
  ],
  Annie: [
    ['Stun burst', 'Q > W > R', 'Get to 4 stacks, Q to stun at range, then W and R.'],
    ['Flash Tibbers', 'Flash + R', 'With stun up, Flash and R in the same moment for a surprise area stun.'],
    ['Stack with E', 'E > E', 'E gives a stack and a shield; stack up before engaging.'],
  ],
  Aphelios: [
    ['Calibrum + Gravitum', 'Q > AA', 'Calibrum Q marks the target; swap to Gravitum and auto/Q to root marked enemies at range.'],
    ['Infernum ult', 'R > AA', 'R with Infernum main hand for big area damage on a team fight.'],
    ['Crescendum turret', 'Q > AA > AA', 'Drop the chakram turret and fight on top of it to build chakrams.'],
  ],
  Ashe: [
    ['Arrow slow', 'W > AA > AA', 'Volley slows; keep slowing with Frost Shot autos.'],
    ['Long stun', 'R > W > Q', 'Land the arrow, then W and Q (Ranger\'s Focus) for burst.'],
  ],
  AurelionSol: [
    ['Breath burn', 'E > Q', 'Pull enemies into the singularity with E, then channel Q (Breath of Light) on them.'],
    ['Flight engage', 'W > Q', 'Fly in with W and breathe at the end of the flight.'],
    ['Stomp and stun', 'R > E > Q', 'R knocks up and stuns; follow with E and Q to burn grouped enemies.'],
  ],
  Aurora: [
    ['Spirit poke', 'Q > Q', 'Recast Q to pull the spirits back through enemies for the passive stacks.'],
    ['Escape hop', 'E > W', 'E blasts and hops backward; W to slip into invisibility if they follow.'],
    ['Trap them', 'R > Q > E > Q', 'R creates the spirit world: enemies inside cannot walk out. Burst them with Q and E.'],
  ],
  Azir: [
    ['Shurima shuffle', 'E > Q > R', 'Dash to your soldier with E, then Q mid-flight to travel further, then R to push enemies toward your team.'],
    ['Flash shuffle', 'E > Q > Flash > R', 'Flash before R for extra range when they are out of shuffle range.'],
    ['Soldier poke', 'W > Q > AA', 'Place soldiers and keep them on the target with Q while you auto from range.'],
  ],
  Bard: [
    ['Wall stun', 'Q', 'Q stuns if it hits a wall or a second target behind the first.'],
    ['Portal escape', 'E', 'Magical Journey through thick walls; the enemy can follow too, so time it.'],
    ['Time freeze', 'R > Q', 'R stops everything in the zone (allies too). Use it to set up a stun or save a teammate.'],
  ],
  Belveth: [
    ['Dash reset', 'Q > AA > Q > AA', 'Each direction of Q has its own cooldown: use all four directions with autos between.'],
    ['Knock-up', 'W > Q > E', 'W knocks up in a line; follow with Q and E for big damage.'],
    ['True form', 'Q > E > R', 'Eat a Void Coral (R) after a kill for her true form with bonus attack speed and range.'],
  ],
  Blitzcrank: [
    ['Hook knock-up', 'Q > E', 'Pull them in and E (Power Fist) right away for a knock-up.'],
    ['Flash hook', 'Flash > Q', 'Flash forward then Q for surprise range.'],
    ['Shield breaker', 'Q > E > R', 'R silences and strips shields after the knock-up.'],
  ],
  Brand: [
    ['Ablaze stun', 'E > Q', 'E sets them ablaze so Q stuns.'],
    ['Full burst', 'E > Q > W > R', 'Stun with E-Q, then W lands for bonus damage on ablaze targets; R bounces between enemies.'],
  ],
  Braum: [
    ['Passive stun', 'Q > AA > AA', 'Q applies a stack; three more hits (from you or your ADC) stun.'],
    ['Wall jump', 'W > E', 'Jump to an ally with W and raise E right away to block their incoming projectiles.'],
    ['Glacial Fissure', 'R > Q', 'R knocks up the first target; Q right after to start passive stacks.'],
  ],
  Briar: [
    ['Frenzy dive', 'W > AA > W', 'W makes her frenzied (she auto-targets the closest enemy); recast W for the heal bite.'],
    ['Wall stun', 'Q > E', 'Q leaps to a target; charge E to knock them into a wall for a stun.'],
    ['Long-range engage', 'R > W', 'R from far away marks and launches her; W on landing to keep chasing.'],
  ],
  Caitlyn: [
    ['Net-trap', 'E > W > Q', 'E slows; drop W under the slowed target, then Q fires a guaranteed hit while they are trapped.'],
    ['Classic E-Q', 'E > Q', 'E slows the target, then Q (Piltover Peacemaker) can\'t miss.'],
    ['Headshot trap', 'W > AA', 'A trapped target gets a long-range headshot that also deals bonus damage.'],
  ],
  Camille: [
    ['Hookshot stun', 'E > E > Q > AA', 'Hook a wall and dash onto the target for the stun, then Q autos.'],
    ['Sweet-spot W', 'E > E > W', 'W outer edge right after landing slows and heals.'],
    ['Hextech Ultimatum', 'E > E > R > Q > Q', 'Lock the target in R; the second Q (charged) deals true damage.'],
  ],
  Cassiopeia: [
    ['Poison spam', 'Q > E > E > E', 'Poisoned targets take bonus E damage and E has almost no cooldown on them.'],
    ['Stun gaze', 'R > Q > E > E', 'Facing targets are stunned by R; others are slowed.'],
    ['Miasma zone', 'W > E > Q', 'W grounds enemies (no dashes, no Flash).'],
  ],
  Chogath: [
    ['Rupture silence', 'Q > W', 'Knock them up with Q, then W silences.'],
    ['Feast', 'Q > W > R', 'Q and W for damage, R to execute (true damage).'],
    ['Flash Feast', 'Flash + R', 'Flash in to R someone who thinks they are safe.'],
  ],
  Corki: [
    ['Poke', 'Q > R', 'Q (Phosphorus Bomb) reveals and shreds, then missiles.'],
    ['Package', 'W > E', 'With the special delivery, W knocks back; E for shred damage.'],
  ],
  Darius: [
    ['Bleed stack', 'AA > W > Q', 'Auto, W (Crippling Strike) resets the auto, then Q edge for healing.'],
    ['Pull and edge', 'E > AA > W > Q', 'Pull with E then fight; outer blade of Q deals more and heals.'],
    ['Noxian Guillotine', 'Q > E > R', 'At 5 stacks R does true damage and resets on kill.'],
  ],
  Diana: [
    ['Moonlight dash', 'Q > E', 'Q marks the target with Moonlight; E (Lunar Rush) on a marked target refunds its cooldown.'],
    ['Gap-close burst', 'Q > E > W > R', 'Q, dash in with E, shield with W, then R (Moonfall) pulls nearby enemies in and explodes.'],
    ['Double dash', 'Q > E > E', 'If Q marks two targets, dash to both with E.'],
  ],
  Draven: [
    ['Axe juggle', 'Q > AA > AA', 'Catch your axes; keep two spinning for big damage.'],
    ['Stand aside', 'E > AA', 'E knocks aside and slows; it can cancel dashes.'],
    ['Whirling death', 'R > R', 'Recast R to make the axes return early through enemies.'],
  ],
  DrMundo: [
    ['Cleaver chase', 'Q > E > AA', 'Q slows and heals; E empowers your next attack.'],
    ['Heart zapper', 'W > Q > W', 'Recast W to convert damage taken into health.'],
  ],
  Ekko: [
    ['Passive proc', 'Q > AA > E', 'Q then auto and E dash to land the third hit for Z-Drive Resonance.'],
    ['Stun zone', 'W > E > Q', 'Cast W ahead, dash into it with E so you stun yourself and enemies.'],
    ['Chronobreak burst', 'E > Q > R', 'Dive, then R to go back in time, heal and explode.'],
  ],
  Elise: [
    ['Human to spider', 'E > Q > W > R > Q > W', 'Human E stun, human Q and W, then spider form Q and W for burst.'],
    ['Rappel dodge', 'R > E', 'Spider E (Rappel) makes you untargetable; drop on the target.'],
  ],
  Evelynn: [
    ['Allure charm', 'W > Q > E', 'W marks the target; damage it after a delay to charm. Q and E for burst.'],
    ['Execute', 'W > Q > E > R', 'R deals bonus damage below 30% health and teleports you back.'],
  ],
  Ezreal: [
    ['Poke', 'W > Q', 'W marks; Q detonates it for bonus damage.'],
    ['Arcane combo', 'E > W > Q', 'Blink in, mark with W, then Q.'],
    ['Long-range finish', 'R', 'Trueshot Barrage from across the map to finish low-health enemies.'],
  ],
  Fiddlesticks: [
    ['Fear lock', 'Q > W', 'Q fears, then channel W to drain them while they cannot move.'],
    ['Crowstorm', 'R > E > Q > W', 'Channel R from fog; E silences; Q fears; W drains.'],
  ],
  Fiora: [
    ['Vital proc', 'Q > AA > E > AA', 'Q onto a vital, then E for crit and slow.'],
    ['Riposte', 'W', 'W parries incoming damage and cc; a parried cc stuns the attacker.'],
    ['Grand Challenge', 'R > Q > AA > E > AA', 'Hit all four vitals to create a healing zone.'],
  ],
  Fizz: [
    ['Escape', 'E > E', 'E makes you untargetable; recast for a second hop.'],
    ['Shark', 'R > Q > W > E', 'Land R, then dash through with Q and empower W.'],
    ['Short trade', 'Q > W > AA > E', 'Dash in, empowered autos, then E away.'],
  ],
} as Record<string, [string, string, string][]>;
